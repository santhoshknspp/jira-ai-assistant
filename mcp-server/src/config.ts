import { readFileSync, existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { API_LIMITS } from "./constants.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..", "..");

const envSchema = z.object({
  JIRA_BASE_URL: z.string().url(),
  JIRA_EMAIL: z.string().email(),
  JIRA_API_TOKEN: z.string().min(1),
  JIRA_ACCOUNT_ID: z.string().optional(),
  JIRA_MAX_RESULTS: z.coerce
    .number()
    .int()
    .min(1)
    .max(API_LIMITS.MAX_PER_REQUEST)
    .default(API_LIMITS.MAX_PER_REQUEST),
  JIRA_CACHE_TTL: z.coerce.number().int().min(0).default(300),
  JIRA_MIN_REQUEST_INTERVAL_MS: z.coerce.number().int().min(0).default(200),
  JIRA_REQUIRE_HTTPS: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  JIRA_ATTACH_ALLOWED_DIRS: z.string().optional(),
  JIRA_AUTH_TYPE: z.enum(["basic", "bearer"]).default("basic"),
  JIRA_API_VERSION: z.enum(["2", "3"]).default("3"),
  JIRA_USERNAME: z.string().optional(),
  JIRA_ISSUE_OWNER_FIELD: z.string().optional(),
  JIRA_MAX_TOTAL_FETCH: z.coerce
    .number()
    .int()
    .min(1)
    .max(API_LIMITS.MAX_TOTAL_FETCH)
    .default(API_LIMITS.MAX_TOTAL_FETCH),
  JIRA_MAX_BATCH_CALLS: z.coerce
    .number()
    .int()
    .min(1)
    .max(API_LIMITS.MAX_BATCH_CALLS)
    .default(API_LIMITS.MAX_BATCH_CALLS),
  JIRA_BATCH_DELAY_MS: z.coerce.number().int().min(200).default(500),
});

const projectsSchema = z.object({
  approvedProjects: z.array(z.string().min(1)),
  defaultIssueType: z.string().default("Task"),
});

const securitySchema = z.object({
  requireHttps: z.boolean().default(true),
  minimalResponses: z.boolean().default(false),
  redactDescriptions: z.boolean().default(false),
  attachAllowedDirs: z.array(z.string()).default([]),
});

export type AppConfig = {
  jiraBaseUrl: string;
  jiraEmail: string;
  jiraApiToken: string;
  jiraAccountId?: string;
  jiraUsername?: string;
  issueOwnerField?: string;
  authType: "basic" | "bearer";
  apiVersion: "2" | "3";
  maxResults: number;
  maxTotalFetch: number;
  maxBatchCalls: number;
  batchDelayMs: number;
  cacheTtlSeconds: number;
  minRequestIntervalMs: number;
  requireHttps: boolean;
  minimalResponses: boolean;
  redactDescriptions: boolean;
  attachAllowedDirs: string[];
  approvedProjects: string[];
  defaultIssueType: string;
};

function loadEnvFile(): void {
  const envPath = join(PROJECT_ROOT, ".env");
  if (existsSync(envPath)) {
    loadDotenv({ path: envPath });
  }
}

function loadProjectsConfig(): z.infer<typeof projectsSchema> {
  const configPath = join(PROJECT_ROOT, "config", "projects.json");
  if (!existsSync(configPath)) {
    return { approvedProjects: [], defaultIssueType: "Task" };
  }
  const raw = JSON.parse(readFileSync(configPath, "utf-8"));
  return projectsSchema.parse(raw);
}

function loadSecurityConfig(): z.infer<typeof securitySchema> {
  const configPath = join(PROJECT_ROOT, "config", "security.json");
  if (!existsSync(configPath)) {
    return securitySchema.parse({});
  }
  const raw = JSON.parse(readFileSync(configPath, "utf-8"));
  return securitySchema.parse(raw);
}

function parseAttachDirs(
  envValue: string | undefined,
  configDirs: string[]
): string[] {
  const fromEnv = envValue
    ? envValue
        .split(";")
        .map((d) => d.trim())
        .filter(Boolean)
    : [];

  return [...configDirs, ...fromEnv].map((dir) =>
    isAbsolute(dir) ? resolve(dir) : resolve(PROJECT_ROOT, dir)
  );
}

export function loadConfig(): AppConfig {
  loadEnvFile();
  const env = envSchema.parse(process.env);
  const projects = loadProjectsConfig();
  const security = loadSecurityConfig();

  return {
    jiraBaseUrl: env.JIRA_BASE_URL.replace(/\/$/, ""),
    jiraEmail: env.JIRA_EMAIL,
    jiraApiToken: env.JIRA_API_TOKEN,
    jiraAccountId: env.JIRA_ACCOUNT_ID,
    jiraUsername: env.JIRA_USERNAME,
    issueOwnerField: env.JIRA_ISSUE_OWNER_FIELD,
    authType: env.JIRA_AUTH_TYPE,
    apiVersion: env.JIRA_API_VERSION,
    maxResults: env.JIRA_MAX_RESULTS,
    maxTotalFetch: env.JIRA_MAX_TOTAL_FETCH,
    maxBatchCalls: env.JIRA_MAX_BATCH_CALLS,
    batchDelayMs: env.JIRA_BATCH_DELAY_MS,
    cacheTtlSeconds: env.JIRA_CACHE_TTL,
    minRequestIntervalMs: env.JIRA_MIN_REQUEST_INTERVAL_MS,
    requireHttps: env.JIRA_REQUIRE_HTTPS && security.requireHttps,
    minimalResponses: security.minimalResponses,
    redactDescriptions: security.redactDescriptions,
    attachAllowedDirs: parseAttachDirs(
      env.JIRA_ATTACH_ALLOWED_DIRS,
      security.attachAllowedDirs
    ),
    approvedProjects: projects.approvedProjects.map((p) => p.toUpperCase()),
    defaultIssueType: projects.defaultIssueType,
  };
}

export function assertApprovedProject(
  config: AppConfig,
  projectKey: string
): void {
  const key = projectKey.toUpperCase();
  if (!config.approvedProjects.includes(key)) {
    throw new Error(
      `Project "${projectKey}" is not approved. Allowed: ${config.approvedProjects.join(", ") || "(none configured)"}`
    );
  }
}
