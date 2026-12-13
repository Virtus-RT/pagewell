#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { JogBillingStack } from "../lib/jog-billing-stack";
import { PagewellStack } from "../lib/pagewell-stack";

const app = new cdk.App();

const flag = app.node.tryGetContext("createGithubOidcProvider");
const fallbackEmailIdentity = app.node.tryGetContext("fallbackEmailIdentity");
const fallbackSmsOriginationArns = app.node.tryGetContext("fallbackSmsOriginationArns");

// Numeric GitHub ids pinned in the deploy role's trust policy (cdk.json; override with -c),
// and the alert email (-c alertEmail=...), which every alarm needs.
function requiredContext(key: string): string {
  const value = app.node.tryGetContext(key);
  if (value === undefined || value === null || String(value) === "") {
    throw new Error(`Missing context ${key} (set it in cdk.json or pass -c ${key}=...)`);
  }
  return String(value);
}

new PagewellStack(app, "Pagewell", {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: "us-east-1" },
  // CLI context values arrive as strings (`-c createGithubOidcProvider=false`).
  createGithubOidcProvider: flag === undefined ? true : flag === true || flag === "true",
  githubOidcProviderArn: app.node.tryGetContext("githubOidcProviderArn"),
  githubRepositoryId: requiredContext("githubRepositoryId"),
  githubRepositoryOwnerId: requiredContext("githubRepositoryOwnerId"),
  availabilityZone: app.node.tryGetContext("availabilityZone") ?? "us-east-1a",
  alertEmail: requiredContext("alertEmail"),
  fallbackEmailIdentity:
    typeof fallbackEmailIdentity === "string" && fallbackEmailIdentity !== ""
      ? fallbackEmailIdentity
      : undefined,
  // Comma-separated ARNs: -c fallbackSmsOriginationArns=arn:...,arn:...
  fallbackSmsOriginationArns:
    typeof fallbackSmsOriginationArns === "string" && fallbackSmsOriginationArns !== ""
      ? fallbackSmsOriginationArns.split(",").map((arn) => arn.trim())
      : undefined,
});

new JogBillingStack(app, "PagewellJogBilling", {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: "us-east-1" },
  oidcProviderArn: requiredContext("githubOidcProviderArn"),
  githubRepositoryId: requiredContext("githubRepositoryId"),
  githubRepositoryOwnerId: requiredContext("githubRepositoryOwnerId"),
});
