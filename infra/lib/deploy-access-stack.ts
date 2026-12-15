import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";
import { CI_SECRETS, githubWorkflowRole, grantSecretRead } from "./ci-access";

const GITHUB_OWNER = "Virtus-RT";
const GITHUB_REPO_NAME = "pagewell";
/** The stack the workflow deploys. */
export const DEPLOYED_STACK = "Pagewell";
export const INFRA_DEPLOY_ROLE = "pagewell-infra-deploy";
export const INFRA_CFN_EXEC_ROLE = "pagewell-infra-cfn-exec";
const BOUNDARY_NAME = "pagewell-infra-boundary";
/** The boundary of every role and user of the Pagewell stack (pagewell-stack.ts applies it). */
export const WORKLOAD_BOUNDARY_NAME = "pagewell-workload-boundary";
/** The CDK bootstrap qualifier; the Pagewell stack uploads its assets to that bucket. */
const QUALIFIER = "hnb659fds";

/** ec2:CreateVpc -> ec2:Create*: one verb of one service, never a whole service. */
function verbOf(action: string): string {
  const [service, name] = action.split(":");
  const verb = /^[A-Z][a-z]+/.exec(name ?? "")?.[0];
  if (!service || !verb) throw new Error(`Not an IAM action: ${action}`);
  return `${service}:${verb}*`;
}

export interface DeployAccessStackProps extends cdk.StackProps {
  readonly oidcProviderArn: string;
  readonly githubRepositoryId: string;
  readonly githubRepositoryOwnerId: string;
}

/**
 * The roles of .github/workflows/infra-deploy.yml, which runs `cdk diff` and
 * `cdk deploy Pagewell` from main. The root sign-in deploys this stack once
 * (infra/README.md, "Stack deploys"); the workflow cannot change it.
 *
 * - pagewell-infra-deploy: the workflow's OIDC role. It uploads the assets,
 *   makes and runs change sets of the Pagewell stack, and passes the execution role.
 * - pagewell-infra-cfn-exec: the role CloudFormation uses for the Pagewell stack.
 *   Its actions are the registry handler permissions of the resource types in
 *   that stack, on the names and ARNs of that stack. It cannot delete or disable
 *   the parameter key, create an access key or a login profile, or change the
 *   two roles of this stack or their boundary.
 */
export class DeployAccessStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: DeployAccessStackProps) {
    super(scope, id, { ...props, terminationProtection: true });
    const arn = (service: string, resource: string, region = this.region) =>
      `arn:${this.partition}:${service}:${region}:${this.account}:${resource}`;
    const iamArn = (resource: string) => `arn:${this.partition}:iam::${this.account}:${resource}`;
    const stackArn = arn("cloudformation", `stack/${DEPLOYED_STACK}/*`);
    const assetsBucket = `arn:${this.partition}:s3:::cdk-${QUALIFIER}-assets-${this.account}-${this.region}`;
    const stackRoles = [
      iamArn(`role/${DEPLOYED_STACK}-*`),
      iamArn("role/pagewell-github-deploy"),
      iamArn("role/pagewell-github-mobile-release"),
    ];
    const stackUsers = [iamArn("user/pagewell-attachments"), iamArn("user/pagewell-fallback")];
    const ownRoles = [iamArn(`role/${INFRA_DEPLOY_ROLE}`), iamArn(`role/${INFRA_CFN_EXEC_ROLE}`)];
    const boundaryArn = iamArn(`policy/${BOUNDARY_NAME}`);
    const workloadBoundaryArn = iamArn(`policy/${WORKLOAD_BOUNDARY_NAME}`);
    const onlyWithTheWorkloadBoundary = {
      StringEquals: { "iam:PermissionsBoundary": workloadBoundaryArn },
    };

    // The registry handler permissions (create, read, update, delete) of each
    // resource type in the Pagewell template, cfn-lint 1.61.0 us-east-1 schemas.
    const execStatements = [
      new iam.PolicyStatement({
        sid: "Ec2Reads",
        actions: [
          "ec2:DescribeAddresses",
          "ec2:DescribeFlowLogs",
          "ec2:DescribeIamInstanceProfileAssociations",
          "ec2:DescribeImages",
          "ec2:DescribeInstanceAttribute",
          "ec2:DescribeInstanceCreditSpecifications",
          "ec2:DescribeInstanceStatus",
          "ec2:DescribeInstances",
          "ec2:DescribeInternetGateways",
          "ec2:DescribeKeyPairs",
          "ec2:DescribeNetworkAcls",
          "ec2:DescribeNetworkInterfaces",
          "ec2:DescribeRouteTables",
          "ec2:DescribeSecurityGroupRules",
          "ec2:DescribeSecurityGroups",
          "ec2:DescribeSubnets",
          "ec2:DescribeTags",
          "ec2:DescribeVolumes",
          "ec2:DescribeVpcAttribute",
          "ec2:DescribeVpcEndpoints",
          "ec2:DescribeVpcs",
          "ec2:DescribePrefixLists",
        ],
        // The EC2 Describe actions have no resource-level permissions.
        resources: ["*"],
      }),
      new iam.PolicyStatement({
        sid: "Ec2Writes",
        actions: [
          "ec2:AllocateAddress",
          "ec2:AssociateAddress",
          "ec2:AssociateIamInstanceProfile",
          "ec2:AssociateRouteTable",
          "ec2:AttachInternetGateway",
          "ec2:AttachVolume",
          "ec2:AuthorizeSecurityGroupEgress",
          "ec2:AuthorizeSecurityGroupIngress",
          "ec2:CreateFlowLogs",
          "ec2:CreateInternetGateway",
          "ec2:CreateRoute",
          "ec2:CreateRouteTable",
          "ec2:CreateSecurityGroup",
          "ec2:CreateSubnet",
          "ec2:CreateTags",
          "ec2:CreateVpc",
          "ec2:CreateVpcEndpoint",
          "ec2:DeleteFlowLogs",
          "ec2:DeleteInternetGateway",
          "ec2:DeleteRoute",
          "ec2:DeleteRouteTable",
          "ec2:DeleteSecurityGroup",
          "ec2:DeleteSubnet",
          "ec2:DeleteTags",
          "ec2:DeleteVpc",
          "ec2:DeleteVpcEndpoints",
          "ec2:DetachInternetGateway",
          "ec2:DetachVolume",
          "ec2:DisassociateAddress",
          "ec2:DisassociateIamInstanceProfile",
          "ec2:DisassociateRouteTable",
          "ec2:ModifyInstanceAttribute",
          "ec2:ModifyInstanceCreditSpecification",
          "ec2:ModifyInstanceMaintenanceOptions",
          "ec2:ModifyInstanceMetadataOptions",
          "ec2:ModifyPrivateDnsNameOptions",
          "ec2:ModifySubnetAttribute",
          "ec2:ModifyVpcAttribute",
          "ec2:ModifyVpcEndpoint",
          "ec2:MonitorInstances",
          "ec2:ReleaseAddress",
          "ec2:ReplaceIamInstanceProfileAssociation",
          "ec2:ReplaceRoute",
          "ec2:ReplaceRouteTableAssociation",
          "ec2:RevokeSecurityGroupEgress",
          "ec2:RevokeSecurityGroupIngress",
          "ec2:RunInstances",
          "ec2:StartInstances",
          "ec2:StopInstances",
          "ec2:TerminateInstances",
          "ec2:UnmonitorInstances",
          "ec2:UpdateSecurityGroupRuleDescriptionsEgress",
          "ec2:UpdateSecurityGroupRuleDescriptionsIngress",
        ],
        // EC2 ids are random: this account and Region, and the public AMIs RunInstances reads.
        resources: [
          arn("ec2", "*"),
          `arn:${this.partition}:ec2:${this.region}::image/*`,
          `arn:${this.partition}:ec2:${this.region}::snapshot/*`,
        ],
      }),
      new iam.PolicyStatement({
        sid: "IamRolesOfTheStack",
        actions: [
          "iam:DeleteRole",
          "iam:DeleteRolePolicy",
          "iam:DetachRolePolicy",
          "iam:GetRole",
          "iam:GetRolePolicy",
          "iam:ListAttachedRolePolicies",
          "iam:ListRolePolicies",
          "iam:TagRole",
          "iam:UntagRole",
          "iam:UpdateAssumeRolePolicy",
          "iam:UpdateRole",
          "iam:UpdateRoleDescription",
        ],
        resources: stackRoles,
      }),
      new iam.PolicyStatement({
        sid: "IamRolesOnlyWithTheWorkloadBoundary",
        // A merge to main cannot give a role of the stack more than the workload boundary.
        actions: [
          "iam:AttachRolePolicy",
          "iam:CreateRole",
          "iam:PutRolePermissionsBoundary",
          "iam:PutRolePolicy",
        ],
        resources: stackRoles,
        conditions: onlyWithTheWorkloadBoundary,
      }),
      new iam.PolicyStatement({
        sid: "PassRolesOfTheStack",
        actions: ["iam:PassRole"],
        resources: [iamArn(`role/${DEPLOYED_STACK}-*`)],
        conditions: {
          StringEquals: {
            "iam:PassedToService": [
              "ec2.amazonaws.com",
              "dlm.amazonaws.com",
              "lambda.amazonaws.com",
              "vpc-flow-logs.amazonaws.com",
            ],
          },
        },
      }),
      new iam.PolicyStatement({
        sid: "IamInstanceProfileOfTheStack",
        actions: [
          "iam:AddRoleToInstanceProfile",
          "iam:CreateInstanceProfile",
          "iam:DeleteInstanceProfile",
          "iam:GetInstanceProfile",
          "iam:RemoveRoleFromInstanceProfile",
        ],
        resources: [iamArn(`instance-profile/${DEPLOYED_STACK}-*`)],
      }),
      new iam.PolicyStatement({
        sid: "IamUsersOfTheStack",
        // No access key and no login profile: an operator makes the keys by hand.
        actions: [
          "iam:DeleteUser",
          "iam:DeleteUserPolicy",
          "iam:GetUser",
          "iam:GetUserPolicy",
          "iam:ListAccessKeys",
          "iam:ListAttachedUserPolicies",
          "iam:ListGroupsForUser",
          "iam:ListUserPolicies",
          "iam:ListUserTags",
          "iam:TagUser",
          "iam:UntagUser",
        ],
        resources: stackUsers,
      }),
      new iam.PolicyStatement({
        sid: "IamUsersOnlyWithTheWorkloadBoundary",
        actions: ["iam:CreateUser", "iam:PutUserPermissionsBoundary", "iam:PutUserPolicy"],
        resources: stackUsers,
        conditions: onlyWithTheWorkloadBoundary,
      }),
      new iam.PolicyStatement({
        sid: "DenyBoundaryRemoval",
        effect: iam.Effect.DENY,
        actions: ["iam:DeleteRolePermissionsBoundary", "iam:DeleteUserPermissionsBoundary"],
        resources: ["*"],
      }),
      new iam.PolicyStatement({
        sid: "ParameterKeyCreate",
        actions: ["kms:CreateKey"],
        // CreateKey has no resource-level permission.
        resources: ["*"],
      }),
      new iam.PolicyStatement({
        sid: "ParameterKey",
        // No DisableKey, no DisableKeyRotation and no ScheduleKeyDeletion: the owner decides those.
        actions: [
          "kms:CreateAlias",
          "kms:DescribeKey",
          "kms:EnableKey",
          "kms:EnableKeyRotation",
          "kms:GetKeyPolicy",
          "kms:GetKeyRotationStatus",
          "kms:ListResourceTags",
          "kms:PutKeyPolicy",
          "kms:TagResource",
          "kms:UntagResource",
          "kms:UpdateAlias",
          "kms:UpdateKeyDescription",
        ],
        resources: [arn("kms", "key/*")],
        conditions: {
          "ForAnyValue:StringEquals": { "kms:ResourceAliases": "alias/pagewell-prod" },
        },
      }),
      new iam.PolicyStatement({
        sid: "ParameterKeyAlias",
        actions: ["kms:CreateAlias", "kms:DeleteAlias", "kms:UpdateAlias"],
        resources: [arn("kms", "alias/pagewell-prod")],
      }),
      new iam.PolicyStatement({
        sid: "KmsList",
        actions: ["kms:ListAliases"],
        resources: ["*"],
      }),
      new iam.PolicyStatement({
        sid: "Buckets",
        actions: [
          "s3:CreateBucket",
          "s3:DeleteBucketPolicy",
          "s3:GetBucketAcl",
          "s3:GetBucketCORS",
          "s3:GetBucketLogging",
          "s3:GetBucketNotification",
          "s3:GetBucketObjectLockConfiguration",
          "s3:GetBucketOwnershipControls",
          "s3:GetBucketPolicy",
          "s3:GetBucketPublicAccessBlock",
          "s3:GetBucketTagging",
          "s3:GetBucketVersioning",
          "s3:GetBucketWebsite",
          "s3:GetEncryptionConfiguration",
          "s3:GetLifecycleConfiguration",
          "s3:GetReplicationConfiguration",
          "s3:ListBucket",
          "s3:PutBucketOwnershipControls",
          "s3:PutBucketPolicy",
          "s3:PutBucketPublicAccessBlock",
          "s3:PutBucketTagging",
          "s3:PutBucketVersioning",
          "s3:PutEncryptionConfiguration",
          "s3:PutLifecycleConfiguration",
        ],
        resources: [`arn:${this.partition}:s3:::pagewell-*`],
      }),
      new iam.PolicyStatement({
        sid: "LambdaCodeAssets",
        // CreateFunction and UpdateFunctionCode read the custom resource code with the caller's rights.
        actions: ["s3:GetObject"],
        resources: [`${assetsBucket}/*`],
      }),
      new iam.PolicyStatement({
        sid: "LogGroups",
        actions: [
          "logs:CreateLogGroup",
          "logs:DeleteLogGroup",
          "logs:DeleteRetentionPolicy",
          "logs:ListTagsForResource",
          "logs:PutRetentionPolicy",
          "logs:TagResource",
          "logs:UntagResource",
        ],
        resources: [arn("logs", `log-group:${DEPLOYED_STACK}-*`)],
      }),
      new iam.PolicyStatement({
        sid: "LogGroupsList",
        actions: ["logs:DescribeLogGroups"],
        resources: ["*"],
      }),
      new iam.PolicyStatement({
        sid: "Repository",
        actions: [
          "ecr:CreateRepository",
          "ecr:DeleteLifecyclePolicy",
          "ecr:DeleteRepositoryPolicy",
          "ecr:DescribeRepositories",
          "ecr:GetLifecyclePolicy",
          "ecr:GetRepositoryPolicy",
          "ecr:ListTagsForResource",
          "ecr:PutImageScanningConfiguration",
          "ecr:PutImageTagMutability",
          "ecr:PutLifecyclePolicy",
          "ecr:SetRepositoryPolicy",
          "ecr:TagResource",
          "ecr:UntagResource",
        ],
        resources: [arn("ecr", "repository/pagewell")],
      }),
      new iam.PolicyStatement({
        sid: "SsmParametersDocumentsAssociation",
        actions: [
          "ssm:AddTagsToResource",
          "ssm:CreateAssociation",
          "ssm:CreateDocument",
          "ssm:DeleteAssociation",
          "ssm:DeleteDocument",
          "ssm:DeleteParameter",
          "ssm:DescribeAssociation",
          "ssm:DescribeDocument",
          "ssm:GetDocument",
          "ssm:GetParameters",
          "ssm:ListTagsForResource",
          "ssm:PutParameter",
          "ssm:RemoveTagsFromResource",
          "ssm:UpdateAssociation",
          "ssm:UpdateDocument",
          "ssm:UpdateDocumentDefaultVersion",
        ],
        resources: [
          arn("ssm", "parameter/pagewell/host/*"),
          arn("ssm", "document/Pagewell*"),
          arn("ssm", "document/SSM-SessionManagerRunShell"),
          arn("ssm", "association/*"),
          arn("ec2", "instance/*"),
        ],
      }),
      new iam.PolicyStatement({
        sid: "SsmAssociationList",
        actions: ["ssm:ListAssociations"],
        resources: ["*"],
      }),
      new iam.PolicyStatement({
        sid: "SnapshotPolicy",
        actions: [
          "dlm:DeleteLifecyclePolicy",
          "dlm:GetLifecyclePolicy",
          "dlm:TagResource",
          "dlm:UntagResource",
          "dlm:UpdateLifecyclePolicy",
        ],
        resources: [arn("dlm", "policy/*")],
      }),
      new iam.PolicyStatement({
        sid: "DlmCreate",
        // CreateLifecyclePolicy has no resource-level permission.
        actions: ["dlm:CreateLifecyclePolicy"],
        resources: ["*"],
      }),
      new iam.PolicyStatement({
        sid: "AlertTopic",
        actions: [
          "sns:CreateTopic",
          "sns:DeleteTopic",
          "sns:GetSubscriptionAttributes",
          "sns:GetTopicAttributes",
          "sns:ListSubscriptionsByTopic",
          "sns:ListTagsForResource",
          "sns:SetSubscriptionAttributes",
          "sns:SetTopicAttributes",
          "sns:Subscribe",
          "sns:TagResource",
          "sns:Unsubscribe",
          "sns:UntagResource",
        ],
        resources: [arn("sns", `${DEPLOYED_STACK}-*`)],
      }),
      new iam.PolicyStatement({
        sid: "Alarms",
        actions: [
          "cloudwatch:DeleteAlarms",
          "cloudwatch:DescribeAlarms",
          "cloudwatch:ListTagsForResource",
          "cloudwatch:PutMetricAlarm",
          "cloudwatch:TagResource",
          "cloudwatch:UntagResource",
        ],
        resources: [arn("cloudwatch", `alarm:${DEPLOYED_STACK}-*`)],
      }),
      new iam.PolicyStatement({
        sid: "ImageScanRule",
        actions: [
          "events:DeleteRule",
          "events:DescribeRule",
          "events:ListTagsForResource",
          "events:ListTargetsByRule",
          "events:PutRule",
          "events:PutTargets",
          "events:RemoveTargets",
          "events:TagResource",
          "events:UntagResource",
        ],
        resources: [arn("events", `rule/${DEPLOYED_STACK}-*`)],
      }),
      new iam.PolicyStatement({
        sid: "DeepHealthCheck",
        actions: [
          "route53:ChangeTagsForResource",
          "route53:CreateHealthCheck",
          "route53:DeleteHealthCheck",
          "route53:GetHealthCheck",
          "route53:ListTagsForResource",
          "route53:UpdateHealthCheck",
        ],
        resources: [`arn:${this.partition}:route53:::healthcheck/*`],
      }),
      new iam.PolicyStatement({
        sid: "MonthlyBudget",
        actions: [
          "budgets:ListTagsForResource",
          "budgets:ModifyBudget",
          "budgets:TagResource",
          "budgets:UntagResource",
          "budgets:ViewBudget",
        ],
        resources: [`arn:${this.partition}:budgets::${this.account}:budget/pagewell-monthly`],
      }),
      new iam.PolicyStatement({
        sid: "DefaultSecurityGroupCustomResource",
        actions: [
          "lambda:CreateFunction",
          "lambda:DeleteFunction",
          "lambda:GetFunction",
          "lambda:GetFunctionCodeSigningConfig",
          "lambda:GetRuntimeManagementConfig",
          "lambda:InvokeFunction",
          "lambda:ListTags",
          "lambda:TagResource",
          "lambda:UntagResource",
          "lambda:UpdateFunctionCode",
          "lambda:UpdateFunctionConfiguration",
        ],
        resources: [arn("lambda", `function:${DEPLOYED_STACK}-*`)],
      }),
    ];
    const execActions = [
      ...new Set(
        execStatements.filter((s) => s.effect === iam.Effect.ALLOW).flatMap((s) => s.actions),
      ),
    ].sort();

    // Both roles' boundary: the verbs of the actions they are given (named
    // actions do not fit the 6,144-character limit of a managed policy), and no
    // way to widen themselves, drop the boundary, make keys or end the parameter key.
    const deployActions = [
      "cloudformation:CreateChangeSet",
      "cloudformation:DeleteChangeSet",
      "cloudformation:DescribeChangeSet",
      "cloudformation:DescribeStackEvents",
      "cloudformation:DescribeStacks",
      "cloudformation:ExecuteChangeSet",
      "cloudformation:GetTemplate",
      "cloudformation:GetTemplateSummary",
      "iam:PassRole",
      "s3:GetBucketLocation",
      "s3:GetEncryptionConfiguration",
      "s3:GetObject",
      "s3:ListBucket",
      "s3:PutObject",
      "secretsmanager:GetSecretValue",
      "ssm:GetParameter",
    ];
    const boundary = new iam.ManagedPolicy(this, "Boundary", {
      managedPolicyName: BOUNDARY_NAME,
      description: "Boundary of pagewell-infra-deploy and pagewell-infra-cfn-exec",
      statements: [
        new iam.PolicyStatement({
          sid: "VerbsOfTheNamedActions",
          actions: [...new Set([...execActions, ...deployActions].map(verbOf))].sort(),
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          sid: "DenyOwnRolesAndBoundary",
          effect: iam.Effect.DENY,
          actions: [
            "iam:AttachRolePolicy",
            "iam:DeleteRole",
            "iam:DeleteRolePermissionsBoundary",
            "iam:DeleteRolePolicy",
            "iam:DetachRolePolicy",
            "iam:PutRolePermissionsBoundary",
            "iam:PutRolePolicy",
            "iam:UpdateAssumeRolePolicy",
            "iam:CreatePolicyVersion",
            "iam:DeletePolicy",
            "iam:DeletePolicyVersion",
            "iam:SetDefaultPolicyVersion",
          ],
          resources: [...ownRoles, boundaryArn, workloadBoundaryArn],
        }),
        new iam.PolicyStatement({
          sid: "DenyKeysAndKeyEnd",
          effect: iam.Effect.DENY,
          actions: [
            "iam:CreateAccessKey",
            "iam:CreateLoginProfile",
            "iam:UpdateLoginProfile",
            "kms:DisableKey",
            "kms:DisableKeyRotation",
            "kms:ScheduleKeyDeletion",
          ],
          resources: ["*"],
        }),
      ],
    });

    // The ceiling of every role and user of the Pagewell stack: what the host,
    // the GitHub deploy and mobile release, the snapshot policy, the flow log,
    // the default security group custom resource and the two app users use
    // (pagewell-stack.ts). The execution role can create or widen them only with
    // this boundary on, and cannot remove it. This stack owns it, so a merge to
    // main cannot change it.
    const bucket = (name: string) =>
      `arn:${this.partition}:s3:::pagewell-${name}-${this.account}-${this.region}`;
    new iam.ManagedPolicy(this, "WorkloadBoundary", {
      managedPolicyName: WORKLOAD_BOUNDARY_NAME,
      description: "Boundary of every role and user of the Pagewell stack",
      statements: [
        new iam.PolicyStatement({
          sid: "SsmAgent",
          // AmazonSSMManagedInstanceCore without its account-wide parameter reads.
          actions: [
            "ec2messages:AcknowledgeMessage",
            "ec2messages:DeleteMessage",
            "ec2messages:FailMessage",
            "ec2messages:GetEndpoint",
            "ec2messages:GetMessages",
            "ec2messages:SendReply",
            "ssm:DescribeAssociation",
            "ssm:DescribeDocument",
            "ssm:GetDeployablePatchSnapshotForInstance",
            "ssm:GetDocument",
            "ssm:GetManifest",
            "ssm:ListAssociations",
            "ssm:ListInstanceAssociations",
            "ssm:PutComplianceItems",
            "ssm:PutConfigurePackageResult",
            "ssm:PutInventory",
            "ssm:UpdateAssociationStatus",
            "ssm:UpdateInstanceAssociationStatus",
            "ssm:UpdateInstanceInformation",
            "ssmmessages:CreateControlChannel",
            "ssmmessages:CreateDataChannel",
            "ssmmessages:OpenControlChannel",
            "ssmmessages:OpenDataChannel",
          ],
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          sid: "HostParameters",
          actions: ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"],
          // /pagewell/prod, its parameters and /pagewell/host/bundle-url.
          resources: [arn("ssm", "parameter/pagewell/*")],
        }),
        new iam.PolicyStatement({
          sid: "ParameterKeyThroughSsm",
          actions: ["kms:Decrypt", "kms:DescribeKey"],
          resources: [arn("kms", "key/*")],
          conditions: { StringEquals: { "kms:ViaService": `ssm.${this.region}.amazonaws.com` } },
        }),
        new iam.PolicyStatement({
          sid: "NoResourceScope",
          actions: [
            "ec2:DescribeAvailabilityZones",
            "ec2:DescribeInstances",
            "ec2:DescribeSnapshotAttribute",
            "ec2:DescribeSnapshots",
            "ec2:DescribeVolumes",
            "ecr:GetAuthorizationToken",
            "logs:DescribeLogGroups",
            "logs:DescribeLogStreams",
            "ssm:GetCommandInvocation",
            "ssm:ListCommandInvocations",
          ],
          resources: ["*"],
        }),
        new iam.PolicyStatement({
          sid: "Metrics",
          actions: ["cloudwatch:PutMetricData"],
          resources: ["*"],
          conditions: { StringEquals: { "cloudwatch:namespace": "Pagewell" } },
        }),
        new iam.PolicyStatement({
          sid: "Repository",
          actions: [
            "ecr:BatchCheckLayerAvailability",
            "ecr:BatchGetImage",
            "ecr:CompleteLayerUpload",
            "ecr:DescribeImages",
            "ecr:GetDownloadUrlForLayer",
            "ecr:InitiateLayerUpload",
            "ecr:PutImage",
            "ecr:UploadLayerPart",
          ],
          resources: [arn("ecr", "repository/pagewell")],
        }),
        new iam.PolicyStatement({
          sid: "DeployCommand",
          actions: ["ssm:SendCommand"],
          resources: [arn("ec2", "instance/*"), arn("ssm", "document/PagewellDeploy")],
        }),
        new iam.PolicyStatement({
          sid: "CiSecrets",
          actions: ["secretsmanager:GetSecretValue"],
          resources: [CI_SECRETS.notifyWebhookUrl, CI_SECRETS.expoToken].map((name) =>
            arn("secretsmanager", `secret:${name}-??????`),
          ),
        }),
        new iam.PolicyStatement({
          sid: "BackupsBucket",
          actions: ["s3:GetBucketLocation", "s3:ListBucket"],
          resources: [bucket("backups")],
        }),
        new iam.PolicyStatement({
          sid: "Objects",
          actions: ["s3:GetObject", "s3:PutObject"],
          resources: [`${bucket("backups")}/*`, `${bucket("attachments")}/asks/*`],
        }),
        new iam.PolicyStatement({
          sid: "AttachmentObjects",
          actions: ["s3:AbortMultipartUpload", "s3:DeleteObject"],
          resources: [`${bucket("attachments")}/asks/*`],
        }),
        new iam.PolicyStatement({
          sid: "HostBundle",
          actions: ["s3:GetObject"],
          resources: [`${assetsBucket}/*`],
        }),
        new iam.PolicyStatement({
          sid: "LogsOfTheStack",
          // Session transcripts, the flow log and the custom resource's Lambda log.
          actions: ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
          resources: [
            arn("logs", `log-group:${DEPLOYED_STACK}-*`),
            arn("logs", `log-group:/aws/lambda/${DEPLOYED_STACK}-*`),
          ],
        }),
        new iam.PolicyStatement({
          sid: "DefaultSecurityGroupRules",
          actions: [
            "ec2:AuthorizeSecurityGroupEgress",
            "ec2:AuthorizeSecurityGroupIngress",
            "ec2:RevokeSecurityGroupEgress",
            "ec2:RevokeSecurityGroupIngress",
          ],
          resources: [arn("ec2", "security-group/*")],
        }),
        new iam.PolicyStatement({
          sid: "DailySnapshots",
          // AWSDataLifecycleManagerServiceRole without copy, sharing, fast restore and tiering.
          actions: ["ec2:CreateSnapshot", "ec2:CreateSnapshots", "ec2:DeleteSnapshot"],
          resources: [
            arn("ec2", "instance/*"),
            arn("ec2", "volume/*"),
            `arn:${this.partition}:ec2:${this.region}::snapshot/*`,
          ],
        }),
        new iam.PolicyStatement({
          sid: "SnapshotTags",
          actions: ["ec2:CreateTags"],
          resources: [`arn:${this.partition}:ec2:${this.region}::snapshot/*`],
        }),
        new iam.PolicyStatement({
          sid: "DlmManagedRules",
          actions: [
            "events:DeleteRule",
            "events:DescribeRule",
            "events:DisableRule",
            "events:EnableRule",
            "events:ListTargetsByRule",
            "events:PutRule",
            "events:PutTargets",
            "events:RemoveTargets",
          ],
          resources: [arn("events", "rule/AwsDataLifecycleRule.managed-cwe.*")],
        }),
        new iam.PolicyStatement({
          sid: "PageFallback",
          actions: ["ses:SendEmail", "sms-voice:SendTextMessage", "sms-voice:SendVoiceMessage"],
          resources: [arn("ses", "identity/*"), arn("sms-voice", "*")],
        }),
      ],
    });

    const execRole = new iam.Role(this, "CfnExecRole", {
      roleName: INFRA_CFN_EXEC_ROLE,
      description: "CloudFormation execution role of the Pagewell stack",
      permissionsBoundary: boundary,
      assumedBy: new iam.ServicePrincipal("cloudformation.amazonaws.com", {
        conditions: {
          StringEquals: { "aws:SourceAccount": this.account },
          StringLike: { "aws:SourceArn": stackArn },
        },
      }),
    });
    for (const statement of execStatements) execRole.addToPolicy(statement);

    const deployRole = githubWorkflowRole(this, "DeployRole", {
      roleName: INFRA_DEPLOY_ROLE,
      description: "GitHub Actions infra deploy: cdk diff and cdk deploy of the Pagewell stack",
      oidcProviderArn: props.oidcProviderArn,
      subject: `repo:${GITHUB_OWNER}@${props.githubRepositoryOwnerId}/${GITHUB_REPO_NAME}@${props.githubRepositoryId}:ref:refs/heads/main`,
      jobWorkflowRef: `${GITHUB_OWNER}/${GITHUB_REPO_NAME}/.github/workflows/infra-deploy.yml@refs/heads/main`,
      repositoryId: props.githubRepositoryId,
      repositoryOwnerId: props.githubRepositoryOwnerId,
    });
    iam.PermissionsBoundary.of(deployRole).apply(boundary);
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ChangeSetsOfTheStack",
        actions: [
          "cloudformation:CreateChangeSet",
          "cloudformation:DeleteChangeSet",
          "cloudformation:DescribeChangeSet",
          "cloudformation:DescribeStackEvents",
          "cloudformation:DescribeStacks",
          "cloudformation:ExecuteChangeSet",
          "cloudformation:GetTemplate",
        ],
        resources: [stackArn, arn("cloudformation", "changeSet/cdk-*/*")],
      }),
    );
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadBootstrapStack",
        actions: ["cloudformation:DescribeStacks"],
        resources: [arn("cloudformation", "stack/CDKToolkit/*")],
      }),
    );
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "TemplateSummary",
        // GetTemplateSummary of a template URL has no resource-level permission.
        actions: ["cloudformation:GetTemplateSummary"],
        resources: ["*"],
      }),
    );
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "PassTheExecutionRole",
        actions: ["iam:PassRole"],
        resources: [execRole.roleArn],
        conditions: { StringEquals: { "iam:PassedToService": "cloudformation.amazonaws.com" } },
      }),
    );
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "AssetsBucket",
        actions: ["s3:GetBucketLocation", "s3:GetEncryptionConfiguration", "s3:ListBucket"],
        resources: [assetsBucket],
      }),
    );
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "AssetsObjects",
        // The host bundle, the custom resource code and the template; CloudFormation reads the template as the caller.
        actions: ["s3:GetObject", "s3:PutObject"],
        resources: [`${assetsBucket}/*`],
      }),
    );
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "BootstrapVersion",
        actions: ["ssm:GetParameter"],
        resources: [arn("ssm", `parameter/cdk-bootstrap/${QUALIFIER}/version`)],
      }),
    );
    grantSecretRead(deployRole, CI_SECRETS.cdkContext);

    new cdk.CfnOutput(this, "InfraDeployRoleArn", { value: deployRole.roleArn });
    new cdk.CfnOutput(this, "InfraCfnExecRoleArn", { value: execRole.roleArn });
  }
}
