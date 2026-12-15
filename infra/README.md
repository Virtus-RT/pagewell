# Pagewell on AWS

Production runs on one `t4g.small` in us-east-1, defined by the CDK stack in
`lib/pagewell-stack.ts`. There are no inbound ports: a Cloudflare Tunnel connector
on the host carries `pagewell.xyz` to the app, and operators get a shell
through SSM Session Manager.

```
Cloudflare edge ── tunnel (outbound) ──> cloudflared ──> pagewell:8787 ──> /data/pagewell.sqlite
                                                                  └── litestream ──> S3 (backups)
GitHub Actions (nightly) ── OIDC ──> ECR push, SSM Run Command (PagewellDeploy) ──> /opt/pagewell/deploy.sh <image>
cdk deploy ──> host bundle asset ── PagewellUpdateHost (operator) ──> /opt/pagewell/*
```

| Piece | What it is |
| --- | --- |
| `lib/pagewell-stack.ts` | VPC (one public subnet, no NAT, flow logs, S3 gateway endpoint), egress-only security group, the instance, ECR `pagewell`, backups bucket, ask attachments bucket and its `pagewell-attachments` IAM user, `alias/pagewell-prod` key, the `PagewellDeploy`/`PagewellUpdateHost` Run Command documents, Session Manager logging, daily EBS snapshots, IAM roles, recover alarm, optional alerts and budget |
| `host/` | The host bundle. The stack uploads it as an asset; first boot and `PagewellUpdateHost` install it into `/opt/pagewell` |
| `host/bootstrap.sh` | Host setup, safe to re-run: Docker, pinned compose plugin, `dnf-automatic`, kernel live patching, log rotation, the IMDS block for containers, the bundle into `/opt/pagewell` |
| `host/compose.yaml` | `pagewell`, `cloudflared` and `litestream` containers, all read-only with no capabilities; only `litestream` (host network) can reach the instance role |
| `host/deploy.sh` | Renders `.env` from SSM, pulls, restores a missing DB, starts, waits for healthy, rolls back on failure |
| `host/restore.sh` | Restores the DB from the Litestream replica; `--drill` restores into a scratch file and checks it |
| `host/monitor.sh` | Every 5 minutes (`pagewell-monitor.timer`): publishes `DiskUsedPercent` and `ReplicaAgeSeconds` to CloudWatch |
| `lib/monitoring.ts` | Route 53 health check on `/api/health/deep`, the alarms on the alert topic, the daily `PagewellRestoreDrill` |
| `lib/ci-access.ts` | The CI secrets in Secrets Manager and the GitHub OIDC role for the mobile release |
| `scripts/put-env.sh` | Uploads a local env file to SSM as SecureString parameters (key `alias/pagewell-prod`) |

## Cost

About **$23 per month**, on demand:

| Item | Monthly |
| --- | --- |
| `t4g.small` on demand | ~$12.30 |
| 20 GiB gp3 root volume | ~$1.60 |
| Public IPv4 address | ~$3.60 |
| KMS key `alias/pagewell-prod` | $1 |
| 7 daily EBS snapshots (incremental) | ~$0.50 |
| S3, ECR, SSM Parameter Store, CloudWatch alarm and logs | cents |
| Route 53 HTTPS health check (non-AWS endpoint: $0.75 + $2.00 for HTTPS) | $2.75 |
| 4 more CloudWatch alarms, 3 custom metrics | ~$1.30 |
| 2 Secrets Manager secrets | $0.80 |
| Page fallback email (SES, about $0.10 per 1,000 messages), SMS and calls (per message or minute, plus a monthly number fee; see "Page fallback") | cents for email; SMS and calls stay off until you set a sending number |
| Ask attachments (S3 Standard, at most 2 GiB per account, kept 30 days after an ask closes) | cents at today's scale (about $0.023 per GiB-month; transfer goes through the instance and the tunnel) |

A 1-year no-upfront reserved instance (or Savings Plan) roughly halves the
compute line. NAT gateways, load balancers and Elastic IPs are deliberately absent.

## Configuration

Everything the app reads lives in SSM Parameter Store as SecureString
parameters under `/pagewell/prod/<NAME>`, encrypted with the stack's KMS key
`alias/pagewell-prod`. Its key policy lets the account administer it and encrypt
with it, but only the instance role (through SSM) can decrypt, and the instance
role is denied every parameter outside `/pagewell/prod`. `deploy.sh` renders them to
`/opt/pagewell/.env` (mode 600) on every deploy. `CLOUDFLARE_TUNNEL_TOKEN` goes only
to `/opt/pagewell/cloudflared.env` (as `TUNNEL_TOKEN`), so the app never sees it.

Required, or the deploy fails:

| Name | Value |
| --- | --- |
| `APP_URL` | `https://pagewell.xyz` |
| `BETTER_AUTH_SECRET` | the current root secret; change it only with [Rotate the root secret](#rotate-the-root-secret) |
| `CLOUDFLARE_TUNNEL_TOKEN` | the tunnel's connector token |

Required for correct production behaviour:

| Name | Value |
| --- | --- |
| `TRUSTED_CLIENT_IP_HEADER` | `cf-connecting-ip` (safe because the tunnel is the only way in) |
| `APNS_ENVIRONMENT` | `production` |
| `APP_PASS_ISSUER` | `https://pagewell.xyz` (web apps pin the pass issuer; never change it) |

Optional, as in the root `compose.yaml`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`APPLE_SIGN_IN_SERVICE_ID`, `APPLE_SIGN_IN_BUNDLE_ID`, `APPLE_SIGN_IN_KEY_ID`,
`APPLE_SIGN_IN_PRIVATE_KEY`, `EXPO_ACCESS_TOKEN`, `APNS_KEY_ID`, `APPLE_TEAM_ID`,
`APNS_PRIVATE_KEY`, `APNS_BUNDLE_ID`, `SERVICE_RATE_LIMIT_PER_MINUTE`,
`ACCOUNT_RATE_LIMIT_PER_MINUTE`, `BETTER_AUTH_SECRET_FALLBACKS` and
`APP_PASS_KEY_ROTATE_BEFORE` (both below), and the page fallback settings below. Unset
ones take the app defaults. `NODE_ENV`, `PORT` and `DATABASE_URL` are set by
`host/compose.yaml`; `put-env.sh` skips them.

Values are single-line: write PEM keys with literal `\n` (the app converts
them), or base64. Values may not contain a single quote.

## Page fallback

When a high urgency page's push goes unanswered, the app emails the on-call person, then texts
and calls a phone they verified (`docs/paging.md`, "Fallback channels"). Each channel stays off until
its setting exists, so none of this runs until you do the steps below.

The app container can't use the instance role (IMDSv2 hop limit 1 plus the DOCKER-USER drop rule),
so, like attachments, it uses a dedicated IAM user, `pagewell-fallback` (output
`FallbackUserName`). Opening the metadata service to the app container instead would hand it the
role's SSM, ECR and backup access, which the design avoids. The user's statements, each only added
once its context value is set:

| Sid | Actions | Resource |
| --- | --- | --- |
| `SendFallbackEmail` | `ses:SendEmail` | `arn:aws:ses:us-east-1:<account>:identity/<fallbackEmailIdentity>` |
| `SendFallbackSmsAndVoice` | `sms-voice:SendTextMessage`, `sms-voice:SendVoiceMessage` | each ARN in `fallbackSmsOriginationArns` (`arn:aws:sms-voice:us-east-1:<account>:phone-number/<id>`, `pool/<id>` or `sender-id/<id>`) |
| `OnlyFromTheInstance` | Deny `*` | everything, unless `aws:SourceIp` is the instance's Elastic IP |

Action names and resource types were checked against the Service Authorization Reference for
`ses` and `sms-voice` (AWS End User Messaging SMS and Voice V2). Not verified against a real send.

Setup, in order:

1. Verify the sender in SES (us-east-1): a domain (add the DKIM CNAME records) or one address.
   `aws sesv2 create-email-identity --email-identity <domain-or-address>`, then wait for
   `VerifiedForSendingStatus` true (`aws sesv2 get-email-identity`).
2. A new SES account is in the sandbox (verified recipients only). Request production access in the
   SES console (Account dashboard, Request production access).
3. Deploy the stack with the identity:
   `pnpm --filter @pagewell/infra run deploy -- -c fallbackEmailIdentity=<domain-or-address>`.
   Carry forward every `-c` you used before (`alertEmail`, `createGithubOidcProvider`).
4. Create the user's key by hand and store it, never in CloudFormation:
   `aws iam create-access-key --user-name pagewell-fallback`, then put
   `FALLBACK_AWS_ACCESS_KEY_ID` and `FALLBACK_AWS_SECRET_ACCESS_KEY` with `put-env.sh` (the key
   is shown once; do not paste it anywhere else).
5. Put `FALLBACK_EMAIL_FROM` (for example `Pagewell <pages@example.com>`; must be on the verified
   identity) with `put-env.sh`, then run **Production Update**. Email is live.

SMS and calls, when you want them (they cost money per message and per minute, so each person and
team is capped per day: `FALLBACK_DAILY_CAP_PER_USER` 10, `FALLBACK_DAILY_CAP_PER_TEAM` 50):

6. In the AWS End User Messaging SMS console (us-east-1), request an origination number: a
   toll-free number or a 10DLC number for US destinations, voice capable if you want calls. Start
   its registration (toll-free verification, or a 10DLC brand and campaign); it can take days to
   weeks. Note the number's ARN.
7. A new account is in the SMS sandbox (verified destination numbers only). Open an AWS Support case
   to move the account to production, and raise the monthly spend limits if needed.
8. Redeploy with the ARN:
   `-c fallbackSmsOriginationArns=arn:aws:sms-voice:us-east-1:<account>:phone-number/<id>`
   (comma-separate several; a pool or sender ID ARN works too).
9. Put `FALLBACK_SMS_ORIGINATION_IDENTITY` (the number, pool or sender ID id or ARN) and, for
   calls, `FALLBACK_VOICE_ORIGINATION_IDENTITY`, then run Production Update.
10. Check with your own account: add your phone in the app, enter the code, set the rule's email to
    1 minute, raise a high urgency page to yourself with the app's push off, and read the page
    timeline.

Rotate the key like the attachments key: create a second one, put it, run Production Update, delete
the old one (`aws iam delete-access-key --user-name pagewell-fallback --access-key-id <old>`).

## Ask attachments

Files agents attach to asks live in the private bucket
`pagewell-attachments-<account>-us-east-1` (output `AttachmentsBucketName`). Pagewell streams
them in and out itself; nothing is public and there are no presigned URLs. The
app container can't use the instance role, so it uses the IAM user
`pagewell-attachments` (output `AttachmentsUserName`): Put/Get/Delete on `asks/*`
(no List, so it can't enumerate keys), and a bucket policy denies that user everything
outside the VPC's S3 gateway endpoint, so its key is useless off the instance.
The endpoint carries all of the subnet's S3 traffic (backups, ECR layers, the
host bundle) on AWS's network; nothing else changes and the instance doesn't
restart. Objects expire after 50 days as a backstop; the server deletes them
earlier (unattached after a day, the rest 30 days after their last ask closed).

Until it is configured, uploads stay off (`ATTACHMENTS_DRIVER` defaults to `off`
in production; agents get 503 `uploads_unavailable` and asks without files work).
A wrong or incomplete setting never stops the server: it logs an `[env]` error
and keeps attachments off.

**Before turning them on** (security review, "before enabling uploads"):

- Already in the server, nothing to set:
  - slots for uploads (3 per account, 3 per IP, 8 per server) and downloads
    (12 / 24 / 256); a full download pool ends the newest download of the
    account holding the most, so a few accounts can't take it all;
  - idle, minimum-rate and deadline cut-offs in both directions;
  - an 8 GiB daily download budget per account;
  - S3 client timeouts and a 512-socket pool;
  - event-stream caps (12 per grant, 16 per account, 400 per server) with fair
    eviction;
  - 50 undelivered asks a day per account.
- **Client IP:** the per-IP caps (and every per-IP rate limit) count only
  `TRUSTED_CLIENT_IP_HEADER=cf-connecting-ip`, which Cloudflare overwrites on
  every request and which is safe because the tunnel is the only way in. Never
  point it at `X-Forwarded-For` or another list header: its first element is
  whatever the client sent. A request without the header holds no IP's slots.
- **The `[limits]` lines page nobody.** Each limit, when hit, writes at most one
  line a minute, to journald only:
  `journalctl CONTAINER_NAME=pagewell-pagewell-1 | grep '\[limits\]'`. To be told, ship
  journald to CloudWatch Logs with a metric filter and alarm on it (not done).
- **Counters reset on deploy:** these are in memory and start at zero after
  every deploy or restart:
  - slot counts (harmless: open downloads end with the old process);
  - the 8 GiB daily download budget (an account that used its day gets
    another 8 GiB);
  - the close-push window and the `[limits]` throttle.

  The upload quotas (2 GiB stored, 1 GiB and 200 files a day) and the 50
  undelivered asks a day are counted from the database and survive. When
  reading the alarms, remember that a restart during an attack forgives the
  attacker's day.
- Kill switch: `ATTACHMENTS_DRIVER=off` (put-env, then Production Update) stops
  uploads and downloads at once (503 `uploads_unavailable`); asks keep working.
- Set up in AWS:
  - **Disk alarm.** Done: `host/monitor.sh` publishes `Pagewell` `DiskUsedPercent`
    and the stack alarms at 80% (see "Monitoring and alerts").
  - **Network alarm:** a CloudWatch alarm on the instance's `NetworkOut`, well
    below the t4g.small baseline. For example, more than 5 GB in an hour.
  - **Bucket metrics:** S3 metrics on the attachments bucket: `BucketSizeBytes`,
    plus request metrics (enable a metrics configuration).
  - **Budget:** an AWS Budget line for data transfer, for example $20 a month.
  - **Audit trail:** CloudTrail data events (read and write) on the attachments
    bucket.
- Set up in Cloudflare: rate-limiting rules per IP on `/api/asks/*/attachments/*`
  (for example 120 requests a minute) and `/api/agent/uploads/*` (for example 60 a
  minute), as a backstop in front of the server's own limits.

To turn them on, after `cdk deploy` and the list above:

1. `aws iam create-access-key --user-name pagewell-attachments` (the key is never in
   CloudFormation).
2. Add to the production env file and upload it with `infra/scripts/put-env.sh`:

   | Name | Value |
   | --- | --- |
   | `ATTACHMENTS_DRIVER` | `s3` |
   | `ATTACHMENTS_BUCKET` | the `AttachmentsBucketName` output |
   | `ATTACHMENTS_REGION` | `us-east-1` |
   | `ATTACHMENTS_ACCESS_KEY_ID` | from step 1 |
   | `ATTACHMENTS_SECRET_ACCESS_KEY` | from step 1 |

3. Run **Production Update**, and check the log for `[env]` errors.
4. First real upload (`pagewell ask upload` of a 10–50 MB file): it should succeed
   and play on the phone. If pagewell gets 411 `length_required`, the edge dropped
   `Content-Length` on the way in: set `ATTACHMENTS_ALLOW_CHUNKED=1` (bytes are still
   streamed and capped at the declared size) and update again. Also check that a
   deploy still pulls from ECR and Litestream still replicates (both now go
   through the endpoint). Without List, S3 answers 403 for a missing object and
   Pagewell serves it as 404; if every attachment answers 404 and the log says "storage
   refused to read … object(s)", the key or the endpoint policy is wrong.

**Rotate the key:** create a second key for `pagewell-attachments`, put it into SSM
with `put-env.sh`, run Production Update, then delete the old key
(`aws iam delete-access-key --user-name pagewell-attachments --access-key-id <old>`).
A user has at most two keys.

## One-time setup

1. Sign in to the personal account:
   `export AWS_PROFILE=inbound && aws sso login` (or however the profile
   authenticates), then check `aws sts get-caller-identity`.
2. From the repo root: `pnpm install`, then
   `pnpm --filter @pagewell/infra exec cdk bootstrap aws://<account-id>/us-east-1`.
3. Deploy the stack: `pnpm --filter @pagewell/infra run deploy -- -c alertEmail=you@example.com`.
   The alert email is required: every alarm and the $30 budget mail it. Add
   `-c createGithubOidcProvider=false` if the account already has the GitHub OIDC
   provider. Note the outputs: `InstanceId`, `RepositoryUri`, `BackupsBucketName`,
   `DeployDocumentName`, `GithubDeployRoleArn`, `AttachmentsBucketName`,
   `AttachmentsUserName` (attachments: see "Ask attachments" above). The deploy role trusts only the
   `production` environment of `production-update.yml` on `main`, pinned to the
   numeric repository and owner ids in `cdk.json` (`githubRepositoryId`,
   `githubRepositoryOwnerId`; from `gh api repos/Virtus-RT/pagewell --jq '.id, .owner.id'`).
   The stack has termination protection and the instance has API termination
   protection; turn both off deliberately before replacing or destroying them.
4. Create the tunnel in Cloudflare Zero Trust (Networks → Tunnels → Create, type
   cloudflared). Copy its token. Do not add the public hostname yet (it would
   collide with the current DNS record); that is the cutover step below.
5. Upload the configuration: `AWS_PROFILE=inbound infra/scripts/put-env.sh <env-file>`,
   where the file holds the production values plus `CLOUDFLARE_TUNNEL_TOKEN=...`,
   `TRUSTED_CLIENT_IP_HEADER=cf-connecting-ip` and `APNS_ENVIRONMENT=production`.
6. In GitHub → Settings → Environments → `production` → Variables, add
   `AWS_DEPLOY_ROLE_ARN` (the `GithubDeployRoleArn` output) and `PAGEWELL_INSTANCE_ID`
   (the `InstanceId` output). The old `EXE_DEV_SSH_PRIVATE_KEY` and
   `EXE_DEV_KNOWN_HOSTS` secrets can be deleted after the cutover.
7. Migrate the database (next section), then run the **Production Update**
   workflow. Its last step checks `https://pagewell.xyz`, so it only passes
   after the cutover.

The instance takes a few minutes after `cdk deploy` to finish `bootstrap.sh`;
check with `sudo cat /var/log/cloud-init-output.log` in a session.

## After a stack update

1. **Parameters moved to the key:** parameters written before `alias/pagewell-prod`
   existed are still encrypted with `aws/ssm`. Re-upload them once with
   `infra/scripts/put-env.sh <env-file>` (the full production file); check with
   `aws ssm get-parameters-by-path --path /pagewell/prod --query 'Parameters[].Name'`
   and `aws ssm describe-parameters --parameter-filters Key=Path,Values=/pagewell/prod --query 'Parameters[].[Name,KeyId]'`.
2. **Host files changed** (anything in `host/`): run `PagewellUpdateHost` (below).
   The instance keeps running: user data reads the bundle's location from the
   parameter `/pagewell/host/bundle-url`, so its text does not change with the
   bundle. Only a change to the setup commands in `lib/pagewell-stack.ts` changes
   user data, and CloudFormation applies that by stopping and starting the
   instance (under a minute of downtime; the containers come back on their own).
3. Run the **Production Update** workflow so the containers pick up the new
   compose file.

## Stack deploys

The **Infra Deploy** workflow (`.github/workflows/infra-deploy.yml`) ships the
`Pagewell` stack from `main` with no human step. Every push to `main` runs
`cdk diff Pagewell`; a push that changes `infra/` or the workflow, and a manual
run, then deploy. It refuses a diff that replaces or removes a resource, unless a
manual run sets `allow_replacement` (the stack holds the one instance and its
volume). After the deploy it checks `/api/health`, `/api/health/deep` and that
`/mcp` answers 401. Host files still need `PagewellUpdateHost` (Operations).

- The workflow signs in as `pagewell-infra-deploy` (GitHub OIDC; it trusts only
  this workflow on `main`). It uploads the assets to the CDK assets bucket with its
  own rights (`CliCredentialsStackSynthesizer`, no bootstrap role) and passes
  `pagewell-infra-cfn-exec`, the CloudFormation role of the stack. That role has the
  registry handler permissions of the stack's resource types, on the stack's names.
  It cannot create an access key or a login profile, disable or delete a KMS key,
  or change the two roles or their boundary `pagewell-infra-boundary`.
- Every role and user of the `Pagewell` stack has the boundary
  `pagewell-workload-boundary` (stack `PagewellDeployAccess`). The execution role
  can create a role or user, or add a policy to it, only with that boundary on,
  and it cannot remove a boundary. A merge to `main` can therefore give a role no
  more than that boundary. When a role needs a new action, add it to the boundary
  and deploy `PagewellDeployAccess` (root) before the merge that uses it.
- The cdk context comes from the secret `pagewell/ci/cdk-context`, a JSON object
  with `alertEmail` and, when set, `fallbackEmailIdentity` and
  `fallbackSmsOriginationArns`. When you add a `-c` value, add it to the secret:
  `aws secretsmanager put-secret-value --region us-east-1 --secret-id pagewell/ci/cdk-context --secret-string file:///dev/stdin`.
- The roles live in the stack `PagewellDeployAccess`. The workflow cannot change
  it. Deploy it signed in with `aws login` as root (it changes IAM):
  `pnpm --filter @pagewell/infra exec cdk deploy PagewellDeployAccess -c alertEmail=<any address>`,
  then `gh variable set AWS_INFRA_DEPLOY_ROLE_ARN --repo Virtus-RT/pagewell --body <InfraDeployRoleArn output>`.
- `PagewellJogBilling` still deploys by hand as root (below).

## Migrating from exe.dev

Done on 2026-10-22. The database was copied into the volume before the first
deploy through the (since removed) deploy bucket; see this file's history for
the steps.

## Releases

- **Check** (`.github/workflows/check.yml`) runs typecheck, lint, tests and the
  build on every pull request and push to `main`. The tests include
  `migrations-additive.test.ts`: a new migration may not drop or rename a table
  or column, because `deploy.sh` rolls back to the previous image on the
  migrated schema. Expand first; contract in a later release, in a migration
  with a `-- contract: <why no deployed image needs it>` line.
- **Server, nightly.** `production-update.yml` runs at 04:17 UTC (and by hand).
  It calls Check, then builds and deploys `main` through the same deploy role
  and `PagewellDeploy` document. A night with no new commit finds the image
  already in ECR and deploys nothing. It finishes by requiring
  `https://pagewell.xyz/api/health/deep` to answer 200.
- **CLI.** Bump `version` in `packages/pagewellctl/package.json`. When that
  commit reaches `main`, `release-pagewellctl.yml` runs Check and publishes the
  version unless npm already has it. The bump is the one human step.
- **Mobile.** `production-deployment.yml` stays manual (Actions → Production
  Deployment): each run spends EAS builds and submits to the stores. Two human
  steps remain after it: App Store review and release, and promoting the
  Android build, which lands on Play's `internal` track as a draft
  (`apps/expo/eas.json`, `submit.production.android`).
- **Runners.** Linux jobs read the repository variable `CI_RUNNER` through the
  org's Jog allow-list (`jog-16vcpu`, `jog-8vcpu`, `jog-max-8vcpu`); unset, they
  stay on `ubuntu-latest`. Jog cannot serve this repository yet: the org runner
  group does not allow public repositories. The server image job stays on
  `ubuntu-24.04-arm`, because the Jog labels are x86_64 and the host is arm64.

## Monitoring and alerts

Every alarm mails the alert topic (`alertEmail`), which does not depend on
Pagewell delivering a push or on GitHub. Each alarm also mails when it clears.

| Alarm | Fires when |
| --- | --- |
| `SystemStatusCheckAlarm` | EC2 system status check fails (also recovers the instance) |
| `Monitoring/DeepHealthAlarm` | Route 53's HTTPS check of `https://pagewell.xyz/api/health/deep` fails for 3 minutes |
| `Monitoring/ReplicaAgeAlarm` | No new Litestream level-0 file in S3 for 30 minutes, or `monitor.sh` stops reporting |
| `Monitoring/DiskUsedAlarm` | `/` is over 80% full for 10 minutes |
| `Monitoring/RestoreDrillAlarm` | No restore drill has passed in 30 hours |

- **`/api/health/deep`** answers 503 when a background worker (on-call
  escalations, alarms, interaction callbacks, ask expiry) has not ticked within
  3 intervals (at least a minute), or when the server has not written its
  `health_heartbeat` row for 3 minutes (it writes it every minute). A worker
  tick that hangs inside its own in-flight guard is not detected: the beat is
  taken when the timer fires. `/api/health` stays constant: it is the container
  healthcheck, so a stale worker alerts instead of failing deploys.
- **Restore drill.** The State Manager association `pagewell-restore-drill`
  runs `PagewellRestoreDrill` at 06:30 UTC, which runs
  `/opt/pagewell/restore.sh --drill`: it restores the latest replica into
  `/var/tmp/pagewell-drill.*` without stopping anything, runs a full integrity
  check, requires the `health_heartbeat` row to be at most 15 minutes old,
  deletes the copy, and publishes `RestoreDrillSuccess`. Run it by hand with
  `aws ssm send-command --document-name PagewellRestoreDrill --instance-ids <InstanceId>`.
  It needs free disk for one more copy of the database.

## Change: CI, alerts and restore drill (one-time operator steps)

Run in this order, from the repo root, after the change is on `main`:

1. Let one nightly (or a manual **Production Update**) deploy the server, so
   `/api/health/deep` and the `health_heartbeat` table exist before the alarms do.
2. Store the notify webhook (paste the value, then Ctrl-D; it never reaches the
   shell history):
   `aws secretsmanager create-secret --region us-east-1 --name pagewell/ci/notify-webhook-url --secret-string file:///dev/stdin`
3. Store the Expo access token the same way:
   `aws secretsmanager create-secret --region us-east-1 --name pagewell/ci/expo-token --secret-string file:///dev/stdin`
4. Deploy the stack: run the **Infra Deploy** workflow ("Stack deploys").
5. Confirm the SNS subscription in the email AWS sends to that address.
6. Install the new host files (`monitor.sh`, the timer, `restore.sh --drill`):
   `aws ssm send-command --region us-east-1 --document-name PagewellUpdateHost --document-version '$LATEST' --instance-ids <InstanceId>`
7. Give the mobile release its role:
   `gh variable set AWS_MOBILE_RELEASE_ROLE_ARN --repo Virtus-RT/pagewell --env production --body <GithubMobileReleaseRoleArn output>`

The Jog billing poll (`.github/workflows/jog-billing.yml`) has its own stack, so it deploys
without the rest: create `pagewell/ci/jog-token` and `pagewell/ci/notify-webhook-url` as above, then
`pnpm --filter @pagewell/infra exec cdk deploy PagewellJogBilling -c alertEmail=<any address>`
(the app needs the context to synthesize; this stack does not use it), signed in as root, and
`gh variable set AWS_JOG_BILLING_ROLE_ARN --repo Virtus-RT/pagewell --body <GithubJogBillingRoleArn output>`.

The org secret `PAGEWELL_WEBHOOK_URL` is shared with other repositories; leave
it. To move CI to Jog later: allow public repositories in the org runner group
(or make this repository private), then
`gh variable set CI_RUNNER --repo Virtus-RT/pagewell --body jog-8vcpu`.

## Operations

- **Shell:** `aws ssm start-session --target <InstanceId>`; then
  `cd /opt/pagewell && sudo docker compose --env-file compose.env ps` (or `logs -f pagewell`).
- **Deploy:** automatic every night (see "Releases"), or run the **Production Update** workflow by hand. It builds the arm64 image,
  pushes `:<sha>` and `:latest` (`:<sha>` tags are immutable; a re-run for a pushed
  sha reuses the image) and runs the `PagewellDeploy` document, which accepts only
  `<account>.dkr.ecr.us-east-1.amazonaws.com/pagewell:<40-hex sha>` and runs
  `/opt/pagewell/deploy.sh <image>`. The workflow prints only the command status; read
  the output with `aws ssm get-command-invocation --command-id <id> --instance-id <InstanceId>`.
- **Update host files:** CI cannot change `/opt/pagewell`. After a `cdk deploy` that
  changed `host/`, run
  `aws ssm send-command --document-name PagewellUpdateHost --document-version '$LATEST' --instance-ids <InstanceId>`.
  It downloads the bundle this stack version uploaded and re-runs `bootstrap.sh`
  (idempotent), which installs it into `/opt/pagewell`. Then deploy again.
- **Roll back:** if the new image does not become healthy within 60 seconds,
  `deploy.sh` starts the previous image again and fails; the failed container's
  log tail is in `/opt/pagewell/last-failed-deploy.log`. To go back to an older build
  deliberately, in a session: `sudo /opt/pagewell/deploy.sh <RepositoryUri>:<older sha>`
  (images older than the last 30 are expired). Database migrations are not rolled
  back, so an older image must tolerate the newer schema.
- **Rotate a secret:** `infra/scripts/put-env.sh <file>` (a file with just the
  changed keys is fine), then re-run the workflow. To remove a key:
  `aws ssm delete-parameter --name /pagewell/prod/<NAME>`.
- **Backups:** Litestream streams every change to
  `s3://<BackupsBucketName>/pagewell.sqlite`, with a daily snapshot. It never deletes
  (retention is disabled and the instance role has no `s3:DeleteObject`); the
  bucket expires files after 35 days and noncurrent versions 7 days after that.
  Separately, Data Lifecycle Manager snapshots the instance's volume daily at
  05:00 UTC (instances tagged `pagewell:snapshot=daily`) and keeps 7. To use one, create
  a volume from the snapshot (EC2 → Snapshots), attach it to the instance or a
  helper instance, and copy `/var/lib/docker/volumes/pagewell_pagewell-data/_data/pagewell.sqlite`.
- **Restore:** in a session, `sudo /opt/pagewell/restore.sh --force` restores the
  latest state (the current files are moved aside, not deleted). Add
  `-timestamp 2026-10-22T10:00:00Z` for a point in time. The restore is
  integrity-checked (`-integrity-check quick`); if it fails, the moved-aside files
  are put back and pagewell stays stopped. The daily drill (see "Monitoring and
  alerts") proves the replica restores. On a replaced or new instance, just deploy:
  `deploy.sh` restores automatically when the DB is missing, and refuses to start
  an empty database while the replica has data (override in a session with
  `sudo PAGEWELL_ALLOW_EMPTY_DB=1 /opt/pagewell/deploy.sh <image>`).
- **Audit logs:** VPC flow logs and Session Manager transcripts go to CloudWatch
  Logs (the stack's `FlowLogGroup` and `SessionLogGroup`). The session preferences
  document `SSM-SessionManagerRunShell` is region-wide: it applies to every
  Session Manager session in us-east-1.
- **Updates:** `dnf-automatic` applies security updates daily, including kernel
  live patches (Kernel Live Patching is enabled by `bootstrap.sh`); a new kernel
  itself still needs a reboot (`sudo reboot` in a session). Amazon Linux 2023
  pins its repository release, so newer AL2023 releases arrive only with a new
  AMI; to move to one, `dnf upgrade --releasever=latest` in a session, or replace
  the instance (a new instance resolves the latest AMI at launch and restores
  from Litestream on its first deploy).
- **Bump compose, cloudflared or Litestream:** `COMPOSE_VERSION`/`COMPOSE_SHA256`
  in `host/bootstrap.sh`, and the image tag and its linux/arm64 digest in
  `host/compose.yaml` (`docker buildx imagetools inspect <image:tag>`); then
  `cdk deploy`, `PagewellUpdateHost`, deploy.

## Rotate the root secret

`BETTER_AUTH_SECRET` signs sessions and Lock Screen, Live Activity and unsubscribe
tokens, derives every key Pagewell encrypts stored secrets with (webhook tokens,
Live Activity and callback tokens, Apple refresh tokens, the pass signing key),
and is the key Better Auth encrypts Google and Apple account tokens and
confidential OAuth client secrets with. `BETTER_AUTH_SECRET_FALLBACKS` lists
earlier secrets (comma separated) that still decrypt and verify but never write.
Both live with the other app parameters under `/pagewell/prod` (see
[Configuration](#configuration)).

What a rotation does:

- **Everyone is signed out.** Better Auth signs session cookies with the current
  secret only and has no fallback, so every web dashboard, iOS and Android
  session ends and people sign in again. Sign-ins and OAuth consent pages open at
  that moment (signed for up to 10 minutes) must be restarted.
- **Agents keep working.** API tokens, MCP OAuth access and refresh tokens and
  webhook URLs are stored as hashes that no secret touches.
- **Nothing stored is lost.** Values written under a fallback still decrypt, and
  tokens signed with one still verify. On every start with a fallback set, the
  app rewrites each stored ciphertext under the current secret, row by row and
  only if the row still holds what it read, so an interrupted run just continues
  on the next start. Until that run reaches them, Better Auth cannot
  read the account tokens and client secrets it encrypted, so a confidential
  OAuth client may fail to authenticate once.
- **Web apps see no change.** The pass subject key is recorded on the first start
  of a version with rotation support and re-encrypted like the rest, so every
  pairwise `sub` stays the same; the pass signing key is re-encrypted, not replaced.

Steps:

1. Check that the running version has started once with no fallback set. Its log
   has `[keys] Recorded the Pagewell pass subject key` from that start. Without
   it, passes fail closed after the rotation instead of changing every `sub`.
2. In a shell with `umask 077`, write an env file whose `BETTER_AUTH_SECRET` is a
   new value from `openssl rand -base64 32` and whose
   `BETTER_AUTH_SECRET_FALLBACKS` is the current secret (plus any fallback still
   needed). Never print either value.
3. Upload it with `infra/scripts/put-env.sh <file>` and delete the file.
4. Run the **Production Update** workflow.
5. Read the app log for
   `[keys] Re-encrypted <n> values under the current root secret; 0 unreadable`.
   An unreadable entry names a value no configured secret wrote; it stays as it
   is and fails closed.
6. Keep the fallback for at least 30 days, so one-click unsubscribe links in
   emails already sent keep working.
7. Remove it with `aws ssm delete-parameter --name /pagewell/prod/BETTER_AUTH_SECRET_FALLBACKS`
   and run the **Production Update** workflow. Anything signed or encrypted only
   under the old secret now fails closed.

To undo before step 7, swap the two values and deploy again; nothing is lost in
either direction.

### Rotate the Pagewell pass signing key

1. Upload `APP_PASS_KEY_ROTATE_BEFORE` set to the current time as an ISO timestamp
   with an offset (for example `2026-12-13T10:00:00Z`) with `put-env.sh`.
2. Run the **Production Update** workflow. On start, a signing key created
   before that time is retired (`retired_at`) and a new one becomes current; the
   log says `[keys] Rotated the Pagewell pass signing key`.
3. The retired key stays in the JWKS for the pass lifetime (two minutes), so
   passes it signed verify until they expire. The parameter can stay: later
   starts find a newer key and do nothing.

## Checks

`pnpm --filter @pagewell/infra synth` works offline for the production account (the
AMI id is cached in `cdk.context.json`):
`CDK_DEFAULT_ACCOUNT=<account-id> pnpm --filter @pagewell/infra synth`.
If `us-east-1a` cannot launch `t4g.small` for this account, pass
`-c availabilityZone=us-east-1b` (this replaces the VPC subnet and the instance).
