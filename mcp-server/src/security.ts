import { realpathSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";

export type SecurityConfig = {
  allowedHost: string;
  allowedOrigins: Set<string>;
  requireHttps: boolean;
  attachAllowedDirs: string[];
  minimalResponses: boolean;
  redactDescriptions: boolean;
};

export function buildSecurityConfig(input: {
  jiraBaseUrl: string;
  requireHttps: boolean;
  attachAllowedDirs: string[];
  minimalResponses: boolean;
  redactDescriptions: boolean;
}): SecurityConfig {
  const parsed = new URL(input.jiraBaseUrl);

  if (input.requireHttps && parsed.protocol !== "https:") {
    throw new Error(
      "JIRA_BASE_URL must use HTTPS. Set JIRA_REQUIRE_HTTPS=false only for local testing."
    );
  }

  const allowedHost = parsed.hostname.toLowerCase();
  const allowedOrigins = new Set([`${parsed.protocol}//${parsed.host}`]);

  return {
    allowedHost,
    allowedOrigins,
    requireHttps: input.requireHttps,
    attachAllowedDirs: input.attachAllowedDirs.map((dir) =>
      resolve(dir).toLowerCase()
    ),
    minimalResponses: input.minimalResponses,
    redactDescriptions: input.redactDescriptions,
  };
}

export function assertAllowedUrl(
  security: SecurityConfig,
  targetUrl: string
): URL {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new Error("Blocked request: invalid URL.");
  }

  if (security.requireHttps && parsed.protocol !== "https:") {
    throw new Error("Blocked request: only HTTPS is allowed.");
  }

  if (parsed.hostname.toLowerCase() !== security.allowedHost) {
    throw new Error(
      `Blocked request: host "${parsed.hostname}" is not allowed. Only ${security.allowedHost} is permitted.`
    );
  }

  const origin = `${parsed.protocol}//${parsed.host}`;
  if (!security.allowedOrigins.has(origin)) {
    throw new Error("Blocked request: origin is not in the allowlist.");
  }

  return parsed;
}

export function resolveAllowedFilePath(
  security: SecurityConfig,
  filePath: string
): string {
  if (!isAbsolute(filePath)) {
    throw new Error(
      "Blocked file access: only absolute file paths are allowed for attachments."
    );
  }

  const resolved = resolve(filePath);
  const realPath = realpathSync(resolved).toLowerCase();

  if (security.attachAllowedDirs.length === 0) {
    throw new Error(
      "Blocked file access: set JIRA_ATTACH_ALLOWED_DIRS to one or more local folders before attaching files."
    );
  }

  const allowed = security.attachAllowedDirs.some((dir) => {
    const normalizedDir = dir.endsWith(sep) ? dir : `${dir}${sep}`;
    return realPath === dir || realPath.startsWith(normalizedDir);
  });

  if (!allowed) {
    throw new Error(
      "Blocked file access: file is outside JIRA_ATTACH_ALLOWED_DIRS."
    );
  }

  return resolved;
}

/** Safe stderr logging — never log ticket bodies, tokens, or API payloads. */
export function safeLog(
  level: "info" | "warn" | "error",
  message: string,
  meta?: Record<string, string | number | boolean>
): void {
  const payload = meta
    ? ` ${JSON.stringify(meta)}`
    : "";
  const line = `[jira-mcp] ${message}${payload}`;

  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.error(line);
  }
}

export const REDACTED = "[redacted — enable full details only when required]";
