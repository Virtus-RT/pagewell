import * as cdk from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cwActions from "aws-cdk-lib/aws-cloudwatch-actions";
import type * as ec2 from "aws-cdk-lib/aws-ec2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as route53 from "aws-cdk-lib/aws-route53";
import type * as sns from "aws-cdk-lib/aws-sns";
import * as ssm from "aws-cdk-lib/aws-ssm";
import { Construct } from "constructs";

/** Host metrics published by host/monitor.sh and `restore.sh --drill`. */
export const METRIC_NAMESPACE = "Pagewell";
const PUBLIC_HOST = "pagewell.xyz";
const DEEP_HEALTH_PATH = "/api/health/deep";
export const RESTORE_DRILL_DOCUMENT = "PagewellRestoreDrill";

export interface MonitoringProps {
  readonly instance: ec2.Instance;
  readonly instanceRole: iam.Role;
  readonly alertTopic: sns.ITopic;
}

/**
 * Alarms that reach the alert topic's email without Pagewell delivering a push:
 * the public deep health check (Route 53), replica age, disk use and the daily
 * restore drill. Missing data counts as breaching for every alarm whose metric
 * comes from the host, so a host that stops reporting also alarms.
 */
export class Monitoring extends Construct {
  constructor(scope: Construct, id: string, props: MonitoringProps) {
    super(scope, id);
    const action = new cwActions.SnsAction(props.alertTopic);
    const alarm = (alarmId: string, alarmProps: cloudwatch.AlarmProps) => {
      const created = new cloudwatch.Alarm(this, alarmId, alarmProps);
      created.addAlarmAction(action);
      created.addOkAction(action);
    };
    const hostMetric = (metricName: string, period: cdk.Duration, statistic: string) =>
      new cloudwatch.Metric({ namespace: METRIC_NAMESPACE, metricName, period, statistic });

    // Probes from Route 53's checkers, outside the host and outside GitHub.
    const healthCheck = new route53.CfnHealthCheck(this, "DeepHealthCheck", {
      healthCheckConfig: {
        type: "HTTPS",
        fullyQualifiedDomainName: PUBLIC_HOST,
        port: 443,
        resourcePath: DEEP_HEALTH_PATH,
        enableSni: true,
        requestInterval: 30,
        failureThreshold: 3,
      },
      healthCheckTags: [{ key: "Name", value: "pagewell-deep-health" }],
    });
    alarm("DeepHealthAlarm", {
      alarmDescription: `https://${PUBLIC_HOST}${DEEP_HEALTH_PATH} is failing: site down or a background worker is stale`,
      metric: new cloudwatch.Metric({
        namespace: "AWS/Route53",
        metricName: "HealthCheckStatus",
        dimensionsMap: { HealthCheckId: healthCheck.attrHealthCheckId },
        statistic: "Minimum",
        period: cdk.Duration.minutes(1),
      }),
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 3,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    });

    alarm("ReplicaAgeAlarm", {
      alarmDescription:
        "Litestream has not written to the backups bucket for 30 minutes, or the host stopped reporting",
      metric: hostMetric("ReplicaAgeSeconds", cdk.Duration.minutes(5), "Maximum"),
      threshold: 30 * 60,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 2,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    });

    alarm("DiskUsedAlarm", {
      alarmDescription: "Pagewell host root volume is over 80% full",
      metric: hostMetric("DiskUsedPercent", cdk.Duration.minutes(5), "Maximum"),
      threshold: 80,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 2,
      // A silent host already trips the replica alarm.
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    // The drill runs daily; five empty or failed 6-hour windows in a row mean
    // no drill has passed for 30 hours.
    alarm("RestoreDrillAlarm", {
      alarmDescription: "No Litestream restore drill has passed in 30 hours",
      metric: hostMetric("RestoreDrillSuccess", cdk.Duration.hours(6), "Maximum"),
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 5,
      datapointsToAlarm: 5,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    });

    props.instanceRole.addToPolicy(
      new iam.PolicyStatement({
        // PutMetricData has no resource-level permissions; the namespace condition scopes it.
        actions: ["cloudwatch:PutMetricData"],
        resources: ["*"],
        conditions: { StringEquals: { "cloudwatch:namespace": METRIC_NAMESPACE } },
      }),
    );

    const drillDocument = new ssm.CfnDocument(this, "RestoreDrillDocument", {
      name: RESTORE_DRILL_DOCUMENT,
      documentType: "Command",
      updateMethod: "NewVersion",
      content: {
        schemaVersion: "2.2",
        description: "Restore the latest Litestream replica into a scratch file and check it",
        mainSteps: [
          {
            action: "aws:runShellScript",
            name: "restoreDrill",
            inputs: { timeoutSeconds: "1800", runCommand: ["/opt/pagewell/restore.sh --drill"] },
          },
        ],
      },
    });
    new ssm.CfnAssociation(this, "RestoreDrillSchedule", {
      name: drillDocument.ref,
      associationName: "pagewell-restore-drill",
      targets: [{ key: "InstanceIds", values: [props.instance.instanceId] }],
      // After the 05:00 UTC volume snapshot, at a quiet hour.
      scheduleExpression: "cron(30 6 * * ? *)",
      applyOnlyAtCronInterval: true,
    });
  }
}
