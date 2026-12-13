import * as cdk from "aws-cdk-lib";
import type { Construct } from "constructs";
import { CI_SECRETS, githubWorkflowRole, grantSecretRead } from "./ci-access";

const GITHUB_OWNER = "Virtus-RT";
const GITHUB_REPO_NAME = "pagewell";

export interface JogBillingStackProps extends cdk.StackProps {
  readonly oidcProviderArn: string;
  readonly githubRepositoryId: string;
  readonly githubRepositoryOwnerId: string;
}

/**
 * The role for .github/workflows/jog-billing.yml. A separate stack so it can ship
 * without the rest of the Pagewell stack. The workflow runs on main only and reads
 * two secrets (create them first, infra/README.md).
 */
export class JogBillingStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: JogBillingStackProps) {
    super(scope, id, props);

    const role = githubWorkflowRole(this, "GithubJogBillingRole", {
      roleName: "pagewell-github-jog-billing",
      description: "GitHub Actions Jog billing poll: reads the Jog token and the notify webhook",
      oidcProviderArn: props.oidcProviderArn,
      subject: `repo:${GITHUB_OWNER}@${props.githubRepositoryOwnerId}/${GITHUB_REPO_NAME}@${props.githubRepositoryId}:ref:refs/heads/main`,
      jobWorkflowRef: `${GITHUB_OWNER}/${GITHUB_REPO_NAME}/.github/workflows/jog-billing.yml@refs/heads/main`,
      repositoryId: props.githubRepositoryId,
      repositoryOwnerId: props.githubRepositoryOwnerId,
    });
    grantSecretRead(role, CI_SECRETS.jogToken);
    grantSecretRead(role, CI_SECRETS.notifyWebhookUrl);

    new cdk.CfnOutput(this, "GithubJogBillingRoleArn", { value: role.roleArn });
  }
}
