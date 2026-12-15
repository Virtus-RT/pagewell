import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";

/**
 * Secrets the GitHub workflows read at run time instead of GitHub secrets.
 * An operator creates each one (infra/README.md, "CI secrets"); the stack only
 * grants the read.
 */
export const CI_SECRETS = {
  notifyWebhookUrl: "pagewell/ci/notify-webhook-url",
  expoToken: "pagewell/ci/expo-token",
  jogToken: "pagewell/ci/jog-token",
  /** JSON of the cdk context the infra deploy passes (alertEmail and the optional fallback keys). */
  cdkContext: "pagewell/ci/cdk-context",
} as const;

/** Secrets Manager appends six random characters to every secret's ARN. */
function secretArn(scope: Construct, name: string): string {
  return cdk.Stack.of(scope).formatArn({
    service: "secretsmanager",
    resource: "secret",
    resourceName: `${name}-??????`,
    arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
  });
}

export function grantSecretRead(role: iam.IRole, name: string): void {
  role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      actions: ["secretsmanager:GetSecretValue"],
      resources: [secretArn(role, name)],
    }),
  );
}

export interface GithubWorkflowRoleProps {
  readonly roleName: string;
  readonly description: string;
  readonly oidcProviderArn: string;
  /** The `sub` claim, e.g. repo:owner@id/repo@id:environment:production. */
  readonly subject: string;
  /** The only workflow file and ref allowed, e.g. owner/repo/.github/workflows/x.yml@refs/heads/main. */
  readonly jobWorkflowRef: string;
  readonly repositoryId: string;
  readonly repositoryOwnerId: string;
}

/** A role one GitHub workflow on one ref can assume through OIDC, with no permissions yet. */
export function githubWorkflowRole(
  scope: Construct,
  id: string,
  props: GithubWorkflowRoleProps,
): iam.Role {
  return new iam.Role(scope, id, {
    roleName: props.roleName,
    description: props.description,
    maxSessionDuration: cdk.Duration.hours(1),
    assumedBy: new iam.FederatedPrincipal(
      props.oidcProviderArn,
      {
        StringEquals: {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": props.subject,
          "token.actions.githubusercontent.com:job_workflow_ref": props.jobWorkflowRef,
          "token.actions.githubusercontent.com:repository_id": props.repositoryId,
          "token.actions.githubusercontent.com:repository_owner_id": props.repositoryOwnerId,
        },
      },
      "sts:AssumeRoleWithWebIdentity",
    ),
  });
}
