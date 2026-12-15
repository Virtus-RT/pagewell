import { join } from "node:path";
import * as cdk from "aws-cdk-lib";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cwActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as dlm from "aws-cdk-lib/aws-dlm";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as events from "aws-cdk-lib/aws-events";
import * as eventsTargets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as kms from "aws-cdk-lib/aws-kms";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3Assets from "aws-cdk-lib/aws-s3-assets";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subscriptions from "aws-cdk-lib/aws-sns-subscriptions";
import * as ssm from "aws-cdk-lib/aws-ssm";
import type { Construct } from "constructs";
import { CI_SECRETS, githubWorkflowRole, grantSecretRead } from "./ci-access";
import { WORKLOAD_BOUNDARY_NAME } from "./deploy-access-stack";
import { Monitoring } from "./monitoring";

const GITHUB_OWNER = "Virtus-RT";
const GITHUB_REPO_NAME = "pagewell";
const GITHUB_REPO = `${GITHUB_OWNER}/${GITHUB_REPO_NAME}`;
const GITHUB_OIDC_URL = "https://token.actions.githubusercontent.com";
/** The only workflow (and branch) allowed to assume the deploy role. */
const GITHUB_DEPLOY_WORKFLOW = `${GITHUB_REPO}/.github/workflows/production-update.yml@refs/heads/main`;
/** ECR repository, fixed so the deploy document can pin its image pattern. */
const REPOSITORY_NAME = "pagewell";
/** SSM Parameter Store path holding the app's .env (SecureString per key). */
const PARAMETER_PATH = "/pagewell/prod";
// Outside PARAMETER_PATH on purpose: deploy.sh renders every parameter under that
// path into the app's environment.
const HOST_BUNDLE_PARAMETER = "/pagewell/host/bundle-url";
/** Customer managed key for the parameters; put-env.sh encrypts with it. */
const PARAMETER_KEY_ALIAS = "alias/pagewell-prod";
/** Instance tag the daily EBS snapshot policy selects. */
const BACKUP_TAG = { key: "pagewell:snapshot", value: "daily" };

export interface PagewellStackProps extends cdk.StackProps {
  /** Create the account's GitHub OIDC provider. An account can only have one. */
  readonly createGithubOidcProvider: boolean;
  /** Existing provider ARN, used when createGithubOidcProvider is false. */
  readonly githubOidcProviderArn?: string;
  /** Numeric GitHub id of Virtus-RT/pagewell; survives renames, unlike the name. */
  readonly githubRepositoryId: string;
  /** Numeric GitHub id of the repository owner. */
  readonly githubRepositoryOwnerId: string;
  /** Receives every alarm, the image scan findings and the monthly cost budget. */
  readonly alertEmail: string;
  /** AZ for the single subnet; t4g is not offered in every us-east-1 AZ. */
  readonly availabilityZone: string;
  /** SES identity (a domain or an address) the page fallback email is sent from. Unset: no email grant. */
  readonly fallbackEmailIdentity?: string;
  /**
   * ARNs of the End User Messaging phone numbers, pools or sender IDs that send
   * fallback SMS and calls. Unset: no SMS or voice grant.
   */
  readonly fallbackSmsOriginationArns?: string[];
}

export class PagewellStack extends cdk.Stack {
  private readonly availabilityZone: string;

  constructor(scope: Construct, id: string, props: PagewellStackProps) {
    super(scope, id, { ...props, terminationProtection: true });
    this.availabilityZone = props.availabilityZone;
    // Every role and user here, the custom resource role too. The execution role
    // creates or widens them only with this boundary (deploy-access-stack.ts).
    iam.PermissionsBoundary.of(this).apply(
      iam.ManagedPolicy.fromManagedPolicyName(this, "WorkloadBoundary", WORKLOAD_BOUNDARY_NAME),
    );

    // One public subnet in one AZ and no NAT: the instance needs only outbound
    // traffic (Cloudflare Tunnel, ECR, S3, SSM), which its public IPv4 provides.
    const vpc = new ec2.Vpc(this, "Vpc", {
      ipAddresses: ec2.IpAddresses.cidr("10.80.0.0/24"),
      availabilityZones: [props.availabilityZone],
      natGateways: 0,
      subnetConfiguration: [{ name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 26 }],
      // Nothing uses the default SG; a CDK custom resource (one Lambda) removes its
      // AWS-made rules, so nothing that lands in it by mistake can talk.
      restrictDefaultSecurityGroup: true,
    });
    vpc.addFlowLog("FlowLog", {
      destination: ec2.FlowLogDestination.toCloudWatchLogs(
        new logs.LogGroup(this, "FlowLogGroup", {
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: cdk.RemovalPolicy.RETAIN,
        }),
      ),
      trafficType: ec2.FlowLogTrafficType.ALL,
    });

    // No ingress at all: the only way in is the outbound Cloudflare Tunnel.
    // Egress is locked to Cloudflare Tunnel's fixed edge CIDRs (7844 TCP/UDP),
    // HTTPS (443) for AWS APIs/SSM/ECR/S3/APNs/SSO/webhooks, VPC DNS (53), and
    // Amazon Time Sync (123).
    const securityGroup = new ec2.SecurityGroup(this, "InstanceSecurityGroup", {
      vpc,
      description: "Pagewell host: egress only, ingress arrives through Cloudflare Tunnel",
      allowAllOutbound: false,
    });
    for (const cidr of ["198.41.192.0/24", "198.41.200.0/24"]) {
      securityGroup.addEgressRule(
        ec2.Peer.ipv4(cidr),
        ec2.Port.udp(7844),
        "Cloudflare Tunnel QUIC",
      );
      securityGroup.addEgressRule(
        ec2.Peer.ipv4(cidr),
        ec2.Port.tcp(7844),
        "Cloudflare Tunnel HTTP/2 fallback",
      );
    }
    securityGroup.addEgressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(443),
      "HTTPS (AWS SSM/ECR/S3, APNs, Expo, SSO, webhooks)",
    );
    securityGroup.addEgressRule(ec2.Peer.ipv4("10.80.0.2/32"), ec2.Port.udp(53), "VPC DNS UDP");
    securityGroup.addEgressRule(ec2.Peer.ipv4("10.80.0.2/32"), ec2.Port.tcp(53), "VPC DNS TCP");
    securityGroup.addEgressRule(
      ec2.Peer.ipv4("169.254.169.123/32"),
      ec2.Port.udp(123),
      "Amazon Time Sync",
    );

    const repository = new ecr.Repository(this, "Repository", {
      repositoryName: REPOSITORY_NAME,
      imageScanOnPush: true,
      encryption: ecr.RepositoryEncryption.AES_256,
      // Deploys pin :<sha>, so a pushed sha can never be swapped; only :latest moves.
      imageTagMutability: ecr.TagMutability.IMMUTABLE_WITH_EXCLUSION,
      imageTagMutabilityExclusionFilters: [
        ecr.ImageTagMutabilityExclusionFilter.wildcard("latest"),
      ],
      lifecycleRules: [{ description: "Keep the last 30 images", maxImageCount: 30 }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const backupsBucket = new s3.Bucket(this, "BackupsBucket", {
      bucketName: `pagewell-backups-${this.account}-${this.region}`,
      versioned: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      // Litestream never deletes (retention is disabled in litestream.yml and the
      // instance role has no s3:DeleteObject); the bucket ages files out instead.
      // Daily snapshots keep the newest restore point well inside 35 days.
      lifecycleRules: [
        {
          expiration: cdk.Duration.days(35),
          noncurrentVersionExpiration: cdk.Duration.days(7),
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(7),
        },
      ],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // infra/host, shipped by the stack: first boot and PagewellUpdateHost extract it
    // into /opt/pagewell. CI cannot change what runs as root on the host.
    const hostBundle = new s3Assets.Asset(this, "HostBundle", {
      path: join(__dirname, "../host"),
    });
    // The bundle's S3 URL changes with every host file. The host reads it from this
    // parameter, so user data stays the same text and CloudFormation has no reason
    // to stop and start the instance.
    const hostBundleUrl = new ssm.StringParameter(this, "HostBundleUrl", {
      parameterName: HOST_BUNDLE_PARAMETER,
      description: "S3 URL of the host bundle this stack version uploaded",
      stringValue: hostBundle.s3ObjectUrl,
    });

    const parameterArn = (suffix: string) =>
      cdk.Stack.of(this).formatArn({
        service: "ssm",
        resource: "parameter",
        resourceName: `${PARAMETER_PATH.slice(1)}${suffix}`,
      });

    const instanceRole = new iam.Role(this, "InstanceRole", {
      assumedBy: new iam.ServicePrincipal("ec2.amazonaws.com"),
      description: "Pagewell host: SSM access, ECR pull, its parameters and its buckets",
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName("AmazonSSMManagedInstanceCore")],
    });
    // AmazonSSMManagedInstanceCore allows reading every parameter in the account;
    // this host may read only its own, and where its host bundle is.
    instanceRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.DENY,
        actions: [
          "ssm:GetParameter",
          "ssm:GetParameters",
          "ssm:GetParametersByPath",
          "ssm:GetParameterHistory",
        ],
        notResources: [parameterArn(""), parameterArn("/*"), hostBundleUrl.parameterArn],
      }),
    );

    // Only this host can decrypt the parameters. The account can administer the
    // key and encrypt with it (put-env.sh), but the key policy grants Decrypt to
    // no one else, so IAM policies elsewhere in the account cannot add it.
    new kms.Key(this, "ParameterKey", {
      alias: PARAMETER_KEY_ALIAS,
      description: "Pagewell production parameters (/pagewell/prod)",
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      policy: new iam.PolicyDocument({
        statements: [
          new iam.PolicyStatement({
            sid: "AccountAdministersAndEncrypts",
            principals: [new iam.AccountRootPrincipal()],
            actions: [
              "kms:Create*",
              "kms:Describe*",
              "kms:Enable*",
              "kms:List*",
              "kms:Put*",
              "kms:Update*",
              "kms:Revoke*",
              "kms:Disable*",
              "kms:Get*",
              "kms:Delete*",
              "kms:TagResource",
              "kms:UntagResource",
              "kms:ScheduleKeyDeletion",
              "kms:CancelKeyDeletion",
              "kms:RotateKeyOnDemand",
              "kms:Encrypt",
              "kms:GenerateDataKey*",
            ],
            resources: ["*"],
          }),
          new iam.PolicyStatement({
            sid: "HostDecryptsThroughSsm",
            principals: [instanceRole],
            actions: ["kms:Decrypt", "kms:DescribeKey"],
            resources: ["*"],
            conditions: { StringEquals: { "kms:ViaService": `ssm.${this.region}.amazonaws.com` } },
          }),
        ],
      }),
    });
    instanceRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ecr:GetAuthorizationToken"],
        resources: ["*"],
      }),
    );
    instanceRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          "ecr:BatchCheckLayerAvailability",
          "ecr:BatchGetImage",
          "ecr:GetDownloadUrlForLayer",
        ],
        resources: [repository.repositoryArn],
      }),
    );
    instanceRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParametersByPath", "ssm:GetParameter", "ssm:GetParameters"],
        // GetParametersByPath is authorized against the path itself.
        resources: [parameterArn(""), parameterArn("/*")],
      }),
    );
    instanceRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter"],
        resources: [hostBundleUrl.parameterArn],
      }),
    );
    instanceRole.addToPolicy(
      new iam.PolicyStatement({
        // Only this bundle, not the whole CDK assets bucket (Asset.grantRead).
        actions: ["s3:GetObject"],
        resources: [
          `arn:${this.partition}:s3:::${hostBundle.s3BucketName}/${hostBundle.s3ObjectKey}`,
        ],
      }),
    );
    instanceRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:ListBucket", "s3:GetBucketLocation"],
        resources: [backupsBucket.bucketArn],
      }),
    );
    instanceRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject"],
        resources: [backupsBucket.arnForObjects("*")],
      }),
    );

    // Session Manager transcripts (see SessionPreferences below).
    const sessionLogGroup = new logs.LogGroup(this, "SessionLogGroup", {
      retention: logs.RetentionDays.ONE_YEAR,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    sessionLogGroup.grantWrite(instanceRole);
    instanceRole.addToPolicy(
      new iam.PolicyStatement({
        // The agent checks the log group exists before streaming; neither is resource-scoped.
        actions: ["logs:DescribeLogGroups", "logs:DescribeLogStreams"],
        resources: ["*"],
      }),
    );

    // Download the host bundle and run its bootstrap.sh, which installs the
    // runtime and the bundle into /opt/pagewell. First boot and PagewellUpdateHost run
    // the same commands; bootstrap.sh is safe to re-run.
    const hostSetupCommands = [
      "set -euo pipefail",
      `export LITESTREAM_BUCKET=${backupsBucket.bucketName}`,
      `export AWS_REGION=${this.region}`,
      "staging=$(mktemp -d)",
      `bundle=$(aws ssm get-parameter --region ${this.region} --name ${HOST_BUNDLE_PARAMETER} --query Parameter.Value --output text)`,
      `aws s3 cp --region ${this.region} --only-show-errors "$bundle" "$staging/host.zip"`,
      'python3 -m zipfile -e "$staging/host.zip" "$staging/host"',
      'bash "$staging/host/bootstrap.sh" "$staging/host"',
      'rm -rf "$staging"',
    ];
    const userData = ec2.UserData.forLinux();
    userData.addCommands(...hostSetupCommands);

    const instance = new ec2.Instance(this, "Instance", {
      instanceName: "pagewell",
      vpc,
      availabilityZone: props.availabilityZone,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      associatePublicIpAddress: true,
      securityGroup,
      role: instanceRole,
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.SMALL),
      // Latest AL2023 arm64 at the time of the lookup, cached as a concrete AMI id in
      // cdk.context.json. Without the cache the AMI would re-resolve on every deploy
      // and replace the instance (and its data volume) whenever AWS publishes a new
      // image. Refresh deliberately with `cdk context --reset`.
      machineImage: ec2.MachineImage.latestAmazonLinux2023({
        cpuType: ec2.AmazonLinuxCpuType.ARM_64,
        cachedInContext: true,
      }),
      blockDevices: [
        {
          deviceName: "/dev/xvda",
          volume: ec2.BlockDeviceVolume.ebs(20, {
            volumeType: ec2.EbsDeviceVolumeType.GP3,
            encrypted: true,
            deleteOnTermination: true,
          }),
        },
      ],
      httpEndpoint: true,
      httpTokens: ec2.HttpTokens.REQUIRED,
      // 1 hop: containers on a Docker bridge cannot get an IMDSv2 token. Only the
      // Litestream container needs the role, and it runs on the host network.
      httpPutResponseHopLimit: 1,
      detailedMonitoring: false,
      disableApiTermination: true,
      userData,
    });
    cdk.Tags.of(instance).add(BACKUP_TAG.key, BACKUP_TAG.value);

    // Static outbound IPv4 so Pagewell's egress IP never changes across stop/start.
    const eip = new ec2.CfnEIP(this, "InstanceEip", {
      domain: "vpc",
      instanceId: instance.instanceId,
      tags: [{ key: "Name", value: "pagewell-prod" }],
    });

    // Daily crash-consistent snapshots of the instance's volume, a second backup
    // mechanism that does not depend on Litestream or the instance's credentials.
    const snapshotRole = new iam.Role(this, "SnapshotPolicyRole", {
      assumedBy: new iam.ServicePrincipal("dlm.amazonaws.com"),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName(
          "service-role/AWSDataLifecycleManagerServiceRole",
        ),
      ],
    });
    new dlm.CfnLifecyclePolicy(this, "SnapshotPolicy", {
      description: "Pagewell host daily EBS snapshots keep 7",
      state: "ENABLED",
      executionRoleArn: snapshotRole.roleArn,
      policyDetails: {
        policyType: "EBS_SNAPSHOT_MANAGEMENT",
        resourceTypes: ["INSTANCE"],
        targetTags: [BACKUP_TAG],
        schedules: [
          {
            name: "daily",
            createRule: { interval: 24, intervalUnit: "HOURS", times: ["05:00"] },
            retainRule: { count: 7 },
            copyTags: true,
          },
        ],
      },
    });

    // Run Command documents. CI may run only PagewellDeploy, whose single parameter
    // must be an image of this repository pinned to a commit sha; the command
    // itself is fixed. PagewellUpdateHost (operator only) installs the host bundle
    // this stack version shipped.
    const deployDocumentName = "PagewellDeploy";
    const imagePattern = `^${this.account}\\.dkr\\.ecr\\.${this.region}\\.amazonaws\\.com/${REPOSITORY_NAME}:[0-9a-f]{40}$`;
    new ssm.CfnDocument(this, "DeployDocument", {
      name: deployDocumentName,
      documentType: "Command",
      updateMethod: "NewVersion",
      content: {
        schemaVersion: "2.2",
        description: "Deploy one Pagewell image with /opt/pagewell/deploy.sh",
        parameters: {
          image: {
            type: "String",
            description: "ECR image URI pinned to a commit sha",
            allowedPattern: imagePattern,
          },
        },
        mainSteps: [
          {
            action: "aws:runShellScript",
            name: "deploy",
            inputs: { timeoutSeconds: "900", runCommand: ["/opt/pagewell/deploy.sh {{ image }}"] },
          },
        ],
      },
    });
    new ssm.CfnDocument(this, "UpdateHostDocument", {
      name: "PagewellUpdateHost",
      documentType: "Command",
      updateMethod: "NewVersion",
      content: {
        schemaVersion: "2.2",
        description:
          "Install this stack version's host bundle into /opt/pagewell (re-runs bootstrap.sh)",
        mainSteps: [
          {
            action: "aws:runShellScript",
            name: "updateHost",
            inputs: { timeoutSeconds: "900", runCommand: hostSetupCommands },
          },
        ],
      },
    });

    // Session Manager preferences for the region: every session's transcript goes
    // to CloudWatch Logs.
    new ssm.CfnDocument(this, "SessionPreferences", {
      name: "SSM-SessionManagerRunShell",
      documentType: "Session",
      updateMethod: "NewVersion",
      content: {
        schemaVersion: "1.0",
        description: "Session Manager preferences: log sessions to CloudWatch Logs",
        sessionType: "Standard_Stream",
        inputs: {
          cloudWatchLogGroupName: sessionLogGroup.logGroupName,
          cloudWatchEncryptionEnabled: false,
          cloudWatchStreamingEnabled: true,
          s3BucketName: "",
          s3KeyPrefix: "",
          s3EncryptionEnabled: false,
          kmsKeyId: "",
          runAsEnabled: false,
          runAsDefaultUser: "",
          idleSessionTimeout: "20",
          shellProfile: { linux: "", windows: "" },
        },
      },
    });

    const githubProvider = props.createGithubOidcProvider
      ? new iam.OidcProviderNative(this, "GithubOidcProvider", {
          url: GITHUB_OIDC_URL,
          clientIds: ["sts.amazonaws.com"],
        })
      : iam.OidcProviderNative.fromOidcProviderArn(
          this,
          "GithubOidcProvider",
          props.githubOidcProviderArn ??
            cdk.Stack.of(this).formatArn({
              service: "iam",
              region: "",
              resource: "oidc-provider",
              resourceName: "token.actions.githubusercontent.com",
            }),
        );

    const deployRole = new iam.Role(this, "GithubDeployRole", {
      roleName: "pagewell-github-deploy",
      description: "GitHub Actions production deploy for Pagewell",
      maxSessionDuration: cdk.Duration.hours(1),
      assumedBy: new iam.FederatedPrincipal(
        githubProvider.oidcProviderArn,
        {
          StringEquals: {
            "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
            // The repo uses GitHub's immutable subject format (owner@id/repo@id),
            // so a rename or a re-created repo with the same name cannot match.
            "token.actions.githubusercontent.com:sub": `repo:${GITHUB_OWNER}@${props.githubRepositoryOwnerId}/${GITHUB_REPO_NAME}@${props.githubRepositoryId}:environment:production`,
            "token.actions.githubusercontent.com:job_workflow_ref": GITHUB_DEPLOY_WORKFLOW,
            "token.actions.githubusercontent.com:repository_id": props.githubRepositoryId,
            "token.actions.githubusercontent.com:repository_owner_id":
              props.githubRepositoryOwnerId,
          },
        },
        "sts:AssumeRoleWithWebIdentity",
      ),
    });
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ecr:GetAuthorizationToken"],
        resources: ["*"],
      }),
    );
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          "ecr:BatchCheckLayerAvailability",
          "ecr:BatchGetImage",
          "ecr:CompleteLayerUpload",
          // Tags are immutable: a re-run for a pushed sha skips the build.
          "ecr:DescribeImages",
          "ecr:GetDownloadUrlForLayer",
          "ecr:InitiateLayerUpload",
          "ecr:PutImage",
          "ecr:UploadLayerPart",
        ],
        resources: [repository.repositoryArn],
      }),
    );
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:SendCommand"],
        resources: [
          cdk.Stack.of(this).formatArn({
            service: "ec2",
            resource: "instance",
            resourceName: instance.instanceId,
          }),
          cdk.Stack.of(this).formatArn({
            service: "ssm",
            resource: "document",
            resourceName: deployDocumentName,
          }),
        ],
      }),
    );
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        // None of these support resource-level permissions.
        actions: [
          "ssm:GetCommandInvocation",
          "ssm:ListCommandInvocations",
          "ec2:DescribeInstances",
        ],
        resources: ["*"],
      }),
    );
    grantSecretRead(deployRole, CI_SECRETS.notifyWebhookUrl);

    const mobileReleaseRole = githubWorkflowRole(this, "GithubMobileReleaseRole", {
      roleName: "pagewell-github-mobile-release",
      description: "GitHub Actions mobile release for Pagewell: reads the Expo token",
      oidcProviderArn: githubProvider.oidcProviderArn,
      subject: `repo:${GITHUB_OWNER}@${props.githubRepositoryOwnerId}/${GITHUB_REPO_NAME}@${props.githubRepositoryId}:environment:production`,
      jobWorkflowRef: `${GITHUB_REPO}/.github/workflows/production-deployment.yml@refs/heads/main`,
      repositoryId: props.githubRepositoryId,
      repositoryOwnerId: props.githubRepositoryOwnerId,
    });
    grantSecretRead(mobileReleaseRole, CI_SECRETS.expoToken);

    // EC2 auto-recovery when the underlying host fails its status check.
    const systemCheckAlarm = new cloudwatch.Alarm(this, "SystemStatusCheckAlarm", {
      alarmDescription: "Pagewell host failed the EC2 system status check; recovering",
      metric: new cloudwatch.Metric({
        namespace: "AWS/EC2",
        metricName: "StatusCheckFailed_System",
        dimensionsMap: { InstanceId: instance.instanceId },
        statistic: "Maximum",
        period: cdk.Duration.minutes(1),
      }),
      threshold: 1,
      evaluationPeriods: 2,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.MISSING,
    });
    systemCheckAlarm.addAlarmAction(new cwActions.Ec2Action(cwActions.Ec2InstanceAction.RECOVER));

    if (props.alertEmail) {
      const topic = new sns.Topic(this, "AlertTopic", { displayName: "Pagewell alerts" });
      topic.addSubscription(new subscriptions.EmailSubscription(props.alertEmail));
      systemCheckAlarm.addAlarmAction(new cwActions.SnsAction(topic));
      new Monitoring(this, "Monitoring", { instance, instanceRole, alertTopic: topic });

      // Basic scan-on-push results with any HIGH or CRITICAL finding.
      new events.Rule(this, "ImageScanFindingsRule", {
        description: "Pagewell image scan found HIGH or CRITICAL vulnerabilities",
        eventPattern: {
          source: ["aws.ecr"],
          detailType: ["ECR Image Scan"],
          detail: {
            "repository-name": [REPOSITORY_NAME],
            "scan-status": ["COMPLETE"],
            $or: [
              { "finding-severity-counts": { CRITICAL: [{ numeric: [">", 0] }] } },
              { "finding-severity-counts": { HIGH: [{ numeric: [">", 0] }] } },
            ],
          },
        },
        targets: [new eventsTargets.SnsTopic(topic)],
      });

      new budgets.CfnBudget(this, "MonthlyBudget", {
        budget: {
          budgetName: "pagewell-monthly",
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: { amount: 30, unit: "USD" },
        },
        notificationsWithSubscribers: [
          {
            notification: {
              notificationType: "ACTUAL",
              comparisonOperator: "GREATER_THAN",
              threshold: 80,
              thresholdType: "PERCENTAGE",
            },
            subscribers: [{ subscriptionType: "EMAIL", address: props.alertEmail }],
          },
        ],
      });
    }

    // Ask attachments: files agents upload for the person to see. Private,
    // served only through Pagewell's authenticated API. The app container can't
    // use the instance role (no IMDS), so it gets a dedicated IAM user whose
    // key works only through this VPC's S3 gateway endpoint (Pagewell's security
    // call, SPEC 9.1). The key is created by hand, never in CloudFormation.
    const s3Endpoint = vpc.addGatewayEndpoint("S3Endpoint", {
      service: ec2.GatewayVpcEndpointAwsService.S3,
    });
    const attachmentsBucket = new s3.Bucket(this, "AttachmentsBucket", {
      bucketName: `pagewell-attachments-${this.account}-${this.region}`,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: false,
      // Backstop for anything the server's sweeps miss. Invariant: no object
      // can still be needed after 50 days. An ask may attach only uploads
      // younger than 7 days (ASK_RETENTION.attachMaxAgeMs), an ask lives at
      // most 7 days, and its files are kept 30 days after it closes:
      // 7 + 7 + 30 = 44 < 50. apps/website/src/server/lib/asks.ts checks the
      // same sum against ATTACHMENTS_LIFECYCLE_DAYS (50) when it loads; change
      // both together.
      lifecycleRules: [
        {
          expiration: cdk.Duration.days(50),
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const attachmentsUser = new iam.User(this, "AttachmentsUser", {
      userName: "pagewell-attachments",
    });
    attachmentsUser.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:PutObject", "s3:GetObject", "s3:DeleteObject", "s3:AbortMultipartUpload"],
        resources: [attachmentsBucket.arnForObjects("asks/*")],
      }),
    );
    // No s3:ListBucket: without it S3 answers 403 for a missing key, and the
    // server, which knows from its database that the object should exist,
    // serves that as 404 (code review P2-6). The user can't list key names.
    attachmentsBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: "AttachmentsUserOnlyThroughTheVpcEndpoint",
        effect: iam.Effect.DENY,
        principals: [attachmentsUser],
        actions: ["s3:*"],
        resources: [attachmentsBucket.bucketArn, attachmentsBucket.arnForObjects("*")],
        conditions: { StringNotEquals: { "aws:SourceVpce": s3Endpoint.vpcEndpointId } },
      }),
    );

    // Page fallback: email, SMS and calls to an on-call person whose push went
    // unanswered. Like attachments, the app container can't use the instance role
    // (no IMDS), so it gets a dedicated IAM user. Each grant exists only once its
    // identity is named in context, so the user can do nothing until then. The key
    // is created by hand, never in CloudFormation, and works only from the
    // instance's Elastic IP.
    const fallbackUser = new iam.User(this, "FallbackUser", { userName: "pagewell-fallback" });
    if (props.fallbackEmailIdentity) {
      fallbackUser.addToPolicy(
        new iam.PolicyStatement({
          sid: "SendFallbackEmail",
          // SES v2 SendEmail is authorized by ses:SendEmail on the sending identity.
          actions: ["ses:SendEmail"],
          resources: [
            this.formatArn({
              service: "ses",
              resource: "identity",
              resourceName: props.fallbackEmailIdentity,
            }),
          ],
        }),
      );
    }
    if (props.fallbackSmsOriginationArns && props.fallbackSmsOriginationArns.length > 0) {
      fallbackUser.addToPolicy(
        new iam.PolicyStatement({
          sid: "SendFallbackSmsAndVoice",
          actions: ["sms-voice:SendTextMessage", "sms-voice:SendVoiceMessage"],
          resources: props.fallbackSmsOriginationArns,
        }),
      );
    }
    fallbackUser.addToPolicy(
      new iam.PolicyStatement({
        sid: "OnlyFromTheInstance",
        effect: iam.Effect.DENY,
        actions: ["*"],
        resources: ["*"],
        conditions: { NotIpAddress: { "aws:SourceIp": eip.ref } },
      }),
    );
    new cdk.CfnOutput(this, "FallbackUserName", { value: fallbackUser.userName });

    new cdk.CfnOutput(this, "InstanceId", { value: instance.instanceId });
    new cdk.CfnOutput(this, "StaticOutboundIp", { value: eip.ref });
    new cdk.CfnOutput(this, "RepositoryUri", { value: repository.repositoryUri });
    new cdk.CfnOutput(this, "BackupsBucketName", { value: backupsBucket.bucketName });
    new cdk.CfnOutput(this, "DeployDocumentName", { value: deployDocumentName });
    new cdk.CfnOutput(this, "GithubDeployRoleArn", { value: deployRole.roleArn });
    new cdk.CfnOutput(this, "GithubMobileReleaseRoleArn", { value: mobileReleaseRole.roleArn });
    new cdk.CfnOutput(this, "AttachmentsBucketName", { value: attachmentsBucket.bucketName });
    new cdk.CfnOutput(this, "AttachmentsUserName", { value: attachmentsUser.userName });
  }

  /** The one AZ in use. Overriding this keeps synth free of an AZ lookup. */
  override get availabilityZones(): string[] {
    return [this.availabilityZone];
  }
}
