#!/usr/bin/env node
/**
 * Verifies Jira credentials from .env and prints your account ID.
 * Run: npm run verify-env
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const envPath = join(projectRoot, ".env");

if (!existsSync(envPath)) {
  console.error("Missing .env file. Copy .env.example to .env first.");
  process.exit(1);
}

loadDotenv({ path: envPath });

const baseUrl = process.env.JIRA_BASE_URL?.replace(/\/$/, "");
const email = process.env.JIRA_EMAIL;
const token = process.env.JIRA_API_TOKEN;
const authType = process.env.JIRA_AUTH_TYPE ?? "basic";
const apiVersion = process.env.JIRA_API_VERSION ?? "3";

const missing = [];
if (!baseUrl || baseUrl.includes("your-company")) {
  missing.push("JIRA_BASE_URL");
}
if (!email || email.includes("you@company")) {
  missing.push("JIRA_EMAIL");
}
if (!token || token.includes("your-api-token")) {
  missing.push("JIRA_API_TOKEN");
}

if (missing.length > 0) {
  console.error("Update these placeholders in .env before running verify:");
  for (const key of missing) console.error(`  - ${key}`);
  console.error("\nSee README.md → Configuration for where to find each value.");
  process.exit(1);
}

const authHeader =
  authType === "bearer"
    ? `Bearer ${token}`
    : `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;

const myselfPath = `/rest/api/${apiVersion}/myself`;

console.log(`Connecting to Jira (${authType}, API v${apiVersion})...`);
const response = await fetch(`${baseUrl}${myselfPath}`, {
  headers: {
    Authorization: authHeader,
    Accept: "application/json",
  },
  redirect: "manual",
});

if (!response.ok) {
  console.error(`Connection failed (${response.status}).`);
  if (response.status === 401 || response.status === 403) {
    console.error("For Jira Data Center try:");
    console.error("  JIRA_AUTH_TYPE=bearer");
    console.error("  JIRA_API_VERSION=2");
    console.error("For Atlassian Cloud use:");
    console.error("  JIRA_AUTH_TYPE=basic");
    console.error("  JIRA_API_VERSION=3");
  } else {
    console.error("Check JIRA_BASE_URL matches your Jira login URL.");
  }
  process.exit(1);
}

const user = await response.json();
const accountId = user.accountId ?? user.name ?? user.key;

console.log("\nSuccess! Confirm these in your .env:\n");
console.log(`JIRA_AUTH_TYPE=${authType}`);
console.log(`JIRA_API_VERSION=${apiVersion}`);
console.log(`JIRA_ACCOUNT_ID=${accountId}`);
if (user.name || user.key) {
  console.log(`JIRA_USERNAME=${user.name ?? user.key}`);
}
console.log("\nVerified user:");
console.log(`  Name:  ${user.displayName ?? "(unknown)"}`);
console.log(`  Email: ${user.emailAddress ?? email}`);
