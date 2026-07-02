import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { AppConfig } from "./config.js";
import { RateLimiter, TtlCache } from "./cache.js";
import {
  assertAllowedUrl,
  buildSecurityConfig,
  REDACTED,
  resolveAllowedFilePath,
  safeLog,
  type SecurityConfig,
} from "./security.js";
import {
  mapIssueDetails,
  mapIssueSummary,
  isCurrentUser,
  type JiraInvolvedIssue,
  type JiraInvolvedSearchResult,
  type JiraIssueDetails,
  type JiraIssueSummary,
  type JiraSearchResult,
  type JiraTransition,
} from "./types.js";
import { API_LIMITS } from "./constants.js";

const SUMMARY_FIELDS = [
  "summary",
  "status",
  "assignee",
  "reporter",
  "priority",
  "updated",
];

const DETAIL_FIELDS = [
  ...SUMMARY_FIELDS,
  "description",
  "comment",
];

type JiraApiError = {
  errorMessages?: string[];
  errors?: Record<string, string>;
};

export class JiraClient {
  private readonly cache: TtlCache;
  private readonly rateLimiter: RateLimiter;
  private readonly authHeader: string;
  private readonly security: SecurityConfig;

  constructor(private readonly config: AppConfig) {
    this.cache = new TtlCache(config.cacheTtlSeconds * 1000);
    this.rateLimiter = new RateLimiter(config.minRequestIntervalMs);
    this.security = buildSecurityConfig({
      jiraBaseUrl: config.jiraBaseUrl,
      requireHttps: config.requireHttps,
      attachAllowedDirs: config.attachAllowedDirs,
      minimalResponses: config.minimalResponses,
      redactDescriptions: config.redactDescriptions,
    });
    const token = Buffer.from(
      `${config.jiraEmail}:${config.jiraApiToken}`
    ).toString("base64");
    this.authHeader =
      config.authType === "bearer"
        ? `Bearer ${config.jiraApiToken}`
        : `Basic ${token}`;

    safeLog("info", "Security mode active", {
      host: this.security.allowedHost,
      httpsOnly: this.security.requireHttps,
      authType: config.authType,
      apiVersion: config.apiVersion,
      minimalResponses: this.security.minimalResponses,
      redactDescriptions: this.security.redactDescriptions,
    });
  }

  private apiPath(path: string): string {
    return `/rest/api/${this.config.apiVersion}${path}`;
  }

  private searchPath(): string {
    return this.config.apiVersion === "3" ? "/search/jql" : "/search";
  }

  private assigneePayload(username: string | null): Record<string, unknown> {
    if (this.config.apiVersion === "2") {
      return { name: username };
    }
    return { accountId: username };
  }

  private commentPayload(text: string): Record<string, unknown> {
    if (this.config.apiVersion === "2") {
      return { body: text };
    }
    return {
      body: {
        type: "doc",
        version: 1,
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text }],
          },
        ],
      },
    };
  }

  private descriptionPayload(text: string): unknown {
    if (this.config.apiVersion === "2") {
      return text;
    }
    return {
      type: "doc",
      version: 1,
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text }],
        },
      ],
    };
  }

  private resolveAssigneeId(assignee: "me" | "unassigned" | string): string | null {
    if (assignee === "unassigned") return null;
    if (assignee === "me") {
      const id = this.config.jiraAccountId ?? this.config.jiraUsername;
      if (!id) {
        throw new Error(
          "JIRA_ACCOUNT_ID or JIRA_USERNAME is not set. Add it to .env for self-assignment."
        );
      }
      return id;
    }
    return assignee;
  }

  private clampMaxResults(requested?: number): number {
    const value = requested ?? this.config.maxResults;
    return Math.min(Math.max(1, value), API_LIMITS.MAX_PER_REQUEST);
  }

  private pageSize(): number {
    return Math.min(this.config.maxResults, API_LIMITS.MAX_PER_REQUEST);
  }

  private maxInvolvedFetchTotal(): number {
    return Math.min(
      this.config.maxTotalFetch,
      this.config.maxBatchCalls * API_LIMITS.MAX_PER_REQUEST,
      API_LIMITS.MAX_TOTAL_FETCH
    );
  }

  private async request<T>(
    path: string,
    options: RequestInit = {},
    cacheKey?: string
  ): Promise<T> {
    if (cacheKey) {
      const cached = this.cache.get<T>(cacheKey);
      if (cached !== undefined) return cached;
    }

    await this.rateLimiter.wait();

    const url = `${this.config.jiraBaseUrl}${path}`;
    assertAllowedUrl(this.security, url);
    safeLog("info", "Jira API request", {
      method: options.method ?? "GET",
      path: path.split("?")[0],
    });

    const response = await fetch(url, {
      ...options,
      redirect: "manual",
      headers: {
        Authorization: this.authHeader,
        Accept: "application/json",
        "Content-Type": "application/json",
        ...options.headers,
      },
    });

    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        "Blocked request: redirects are not allowed for security reasons."
      );
    }

    if (!response.ok) {
      let message = `Jira API error ${response.status}`;
      try {
        const body = (await response.json()) as JiraApiError;
        const parts = [
          ...(body.errorMessages ?? []),
          ...Object.values(body.errors ?? {}),
        ];
        if (parts.length > 0) message = parts.join("; ");
      } catch {
        message = `${message} (response body withheld)`;
      }
      safeLog("error", "Jira API request failed", {
        status: response.status,
        path: path.split("?")[0],
      });
      throw new Error(message);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const data = (await response.json()) as T;
    if (cacheKey) {
      this.cache.set(cacheKey, data);
    }
    return data;
  }

  private buildStatusClause(statusFilter?: string): string {
    if (!statusFilter || statusFilter.toLowerCase() === "all") return "";

    const normalized = statusFilter.toLowerCase().replace(/\s+/g, " ").trim();
    const statusMap: Record<string, string> = {
      open: 'statusCategory = "To Do"',
      "in progress": 'statusCategory = "In Progress"',
      resolved: 'status = "Resolved"',
      closed: 'status = "Closed"',
      completed: 'status = "Done"',
    };

    const clause = statusMap[normalized];
    if (!clause) {
      throw new Error(
        `Unknown status filter "${statusFilter}". Use: open, in progress, resolved, closed, completed, or all.`
      );
    }
    return ` AND ${clause}`;
  }

  async searchIssues(
    jql: string,
    maxResults?: number,
    fields: string[] = SUMMARY_FIELDS
  ): Promise<JiraSearchResult> {
    const limit = this.clampMaxResults(maxResults);
    const cacheKey = `search:${jql}:${limit}:${fields.join(",")}`;
    const body = {
      jql,
      maxResults: limit,
      fields,
    };

    const data = await this.request<{
      issues: Array<{ key: string; fields: Record<string, unknown> }>;
      total?: number;
      isLast?: boolean;
    }>(
      this.apiPath(this.searchPath()),
      { method: "POST", body: JSON.stringify(body) },
      cacheKey
    );

    const issues = (data.issues ?? []).map((issue) =>
      mapIssueSummary({
        key: issue.key,
        fields: issue.fields as Parameters<typeof mapIssueSummary>[0]["fields"],
      })
    );

    return {
      issues,
      total: data.total ?? issues.length,
      returned: issues.length,
      isLast: data.isLast ?? issues.length < limit,
    };
  }

  async listMyTickets(
    statusFilter?: string,
    maxResults?: number
  ): Promise<JiraSearchResult> {
    const statusClause = this.buildStatusClause(statusFilter);
    const jql = `reporter = currentUser()${statusClause} ORDER BY updated DESC`;
    return this.searchIssues(jql, maxResults);
  }

  async listAssignedTickets(
    statusFilter?: string,
    maxResults?: number
  ): Promise<JiraSearchResult> {
    const statusClause = this.buildStatusClause(statusFilter);
    const jql = `assignee = currentUser()${statusClause} ORDER BY updated DESC`;
    return this.searchIssues(jql, maxResults);
  }

  private currentUserIdentifiers(): string[] {
    return [
      this.config.jiraAccountId,
      this.config.jiraUsername,
      this.config.jiraEmail,
    ].filter((value): value is string => Boolean(value));
  }

  private buildInvolvedOpenJql(): string {
    const involvement = [
      "assignee = currentUser()",
      "reporter = currentUser()",
      "watcher = currentUser()",
    ];
    if (this.config.issueOwnerField) {
      const ownerField = this.config.issueOwnerField.replace(/^customfield_/i, "");
      involvement.push(`cf[${ownerField}] = currentUser()`);
    }
    return `(${involvement.join(" OR ")}) AND resolution = Unresolved ORDER BY updated DESC`;
  }

  private mapInvolvedIssues(
    rawIssues: Array<{ key: string; fields: Record<string, unknown> }>,
    ownerField: string | undefined,
    identifiers: string[]
  ): JiraInvolvedIssue[] {
    return rawIssues.map((issue) => {
      const fields = issue.fields as Parameters<typeof mapIssueSummary>[0]["fields"] &
        Record<string, unknown>;
      const summary = mapIssueSummary({ key: issue.key, fields });
      const roles: string[] = [];
      const asUser = (value: unknown) =>
        value as Parameters<typeof isCurrentUser>[0];

      if (isCurrentUser(asUser(fields.assignee), identifiers)) {
        roles.push("Assignee");
      }
      if (isCurrentUser(asUser(fields.reporter), identifiers)) {
        roles.push("Reporter");
      }
      if (ownerField && isCurrentUser(asUser(fields[ownerField]), identifiers)) {
        roles.push("Issue Owner");
      }
      if (roles.length === 0) {
        roles.push("Watcher");
      }

      return { ...summary, roles };
    });
  }

  async listMyInvolvedOpenTickets(): Promise<JiraInvolvedSearchResult> {
    const pageSize = this.pageSize();
    const maxTotal = this.maxInvolvedFetchTotal();
    const maxBatchCalls = Math.min(
      this.config.maxBatchCalls,
      API_LIMITS.MAX_BATCH_CALLS
    );
    const jql = this.buildInvolvedOpenJql();
    const ownerField = this.config.issueOwnerField;
    const fields = [
      "summary",
      "status",
      "assignee",
      "reporter",
      "updated",
      ...(ownerField ? [ownerField] : []),
    ];
    const identifiers = this.currentUserIdentifiers();
    const cacheKey = `involved:full:${jql}`;

    const cached = this.cache.get<JiraInvolvedSearchResult>(cacheKey);
    if (cached !== undefined) {
      safeLog("info", "Involved tickets served from cache", {
        returned: cached.returned,
      });
      return cached;
    }

    const allIssues: JiraInvolvedIssue[] = [];
    let startAt = 0;
    let total = 0;
    let apiCalls = 0;

    while (true) {
      const remaining = maxTotal - allIssues.length;
      const batchSize = Math.min(pageSize, remaining);
      if (batchSize <= 0) break;

      const body = { jql, startAt, maxResults: batchSize, fields };
      const data = await this.request<{
        issues: Array<{ key: string; fields: Record<string, unknown> }>;
        total?: number;
        isLast?: boolean;
      }>(this.apiPath(this.searchPath()), {
        method: "POST",
        body: JSON.stringify(body),
      });

      apiCalls++;
      total = data.total ?? allIssues.length;
      const page = this.mapInvolvedIssues(data.issues ?? [], ownerField, identifiers);
      allIssues.push(...page);

      const gotFullPage = page.length === batchSize;
      const reachedTotal = allIssues.length >= total;
      const hitCap = allIssues.length >= maxTotal;
      const hitBatchCap = apiCalls >= maxBatchCalls;

      if (!gotFullPage || reachedTotal || hitCap || hitBatchCap) {
        break;
      }

      startAt += batchSize;
      if (this.config.batchDelayMs > 0) {
        await new Promise((resolve) =>
          setTimeout(resolve, this.config.batchDelayMs)
        );
      }
    }

    const result: JiraInvolvedSearchResult = {
      issues: allIssues,
      total,
      returned: allIssues.length,
      isLast: allIssues.length >= total,
      apiCalls,
    };

    this.cache.set(cacheKey, result);
    safeLog("info", "Involved tickets fetched", {
      returned: result.returned,
      total: result.total,
      apiCalls: result.apiCalls,
    });

    return result;
  }

  async getTicketSummary(issueKey: string): Promise<JiraIssueSummary> {
    const key = issueKey.toUpperCase();
    const fields = SUMMARY_FIELDS.join(",");
    const cacheKey = `issue:summary:${key}`;
    const data = await this.request<{ key: string; fields: Record<string, unknown> }>(
      `${this.apiPath(`/issue/${key}`)}?fields=${fields}`,
      {},
      cacheKey
    );
    return mapIssueSummary({
      key: data.key,
      fields: data.fields as Parameters<typeof mapIssueSummary>[0]["fields"],
    });
  }

  async getTicketDetails(issueKey: string): Promise<JiraIssueDetails> {
    const key = issueKey.toUpperCase();
    const fields = DETAIL_FIELDS.join(",");
    const cacheKey = `issue:details:${key}`;
    const data = await this.request<{ key: string; fields: Record<string, unknown> }>(
      `${this.apiPath(`/issue/${key}`)}?fields=${fields}`,
      {},
      cacheKey
    );
    return mapIssueDetails({
      key: data.key,
      fields: data.fields as Parameters<typeof mapIssueDetails>[0]["fields"],
    });
  }

  async addComment(issueKey: string, comment: string): Promise<{ id: string }> {
    const key = issueKey.toUpperCase();
    const body = this.commentPayload(comment);

    const result = await this.request<{ id: string }>(
      this.apiPath(`/issue/${key}/comment`),
      { method: "POST", body: JSON.stringify(body) }
    );
    this.cache.invalidate(`issue:details:${key}`);
    return result;
  }

  async createTicket(input: {
    projectKey: string;
    summary: string;
    description?: string;
    issueType?: string;
    assigneeAccountId?: string;
  }): Promise<{ key: string; id: string; url: string }> {
    const fields: Record<string, unknown> = {
      project: { key: input.projectKey.toUpperCase() },
      summary: input.summary,
      issuetype: { name: input.issueType ?? this.config.defaultIssueType },
    };

    if (input.description) {
      fields.description = this.descriptionPayload(input.description);
    }

    if (input.assigneeAccountId) {
      fields.assignee =
        this.config.apiVersion === "2"
          ? { name: input.assigneeAccountId }
          : { accountId: input.assigneeAccountId };
    }

    const result = await this.request<{ key: string; id: string }>(
      this.apiPath("/issue"),
      { method: "POST", body: JSON.stringify({ fields }) }
    );

    return {
      key: result.key,
      id: result.id,
      url: `${this.config.jiraBaseUrl}/browse/${result.key}`,
    };
  }

  async getTransitions(issueKey: string): Promise<JiraTransition[]> {
    const key = issueKey.toUpperCase();
    const cacheKey = `transitions:${key}`;
    const data = await this.request<{
      transitions: Array<{
        id: string;
        name: string;
        to: { name: string };
      }>;
    }>(this.apiPath(`/issue/${key}/transitions`), {}, cacheKey);

    return (data.transitions ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      toStatus: t.to.name,
    }));
  }

  async transitionTicket(
    issueKey: string,
    transitionIdOrName: string
  ): Promise<{ transition: string; toStatus: string }> {
    const key = issueKey.toUpperCase();
    const transitions = await this.getTransitions(key);
    const needle = transitionIdOrName.trim().toLowerCase();

    const match = transitions.find(
      (t) =>
        t.id === transitionIdOrName ||
        t.name.toLowerCase() === needle ||
        t.toStatus.toLowerCase() === needle
    );

    if (!match) {
      const available = transitions
        .map((t) => `${t.name} (id: ${t.id} → ${t.toStatus})`)
        .join(", ");
      throw new Error(
        `Transition "${transitionIdOrName}" not found. Available: ${available || "none"}`
      );
    }

    await this.request(
      this.apiPath(`/issue/${key}/transitions`),
      {
        method: "POST",
        body: JSON.stringify({ transition: { id: match.id } }),
      }
    );

    this.cache.invalidate(`issue:summary:${key}`);
    this.cache.invalidate(`issue:details:${key}`);
    this.cache.invalidate(`transitions:${key}`);

    return { transition: match.name, toStatus: match.toStatus };
  }

  async assignTicket(
    issueKey: string,
    assignee: "me" | "unassigned" | string
  ): Promise<{ assignee: string | null }> {
    const key = issueKey.toUpperCase();
    const assigneeId = this.resolveAssigneeId(assignee);

    await this.request(this.apiPath(`/issue/${key}/assignee`), {
      method: "PUT",
      body: JSON.stringify(this.assigneePayload(assigneeId)),
    });

    this.cache.invalidate(`issue:summary:${key}`);
    this.cache.invalidate(`issue:details:${key}`);

    return {
      assignee:
        assignee === "unassigned"
          ? null
          : assignee === "me"
            ? "me"
            : assignee,
    };
  }

  async attachFile(
    issueKey: string,
    filePath: string
  ): Promise<{ filename: string; id: string }> {
    const key = issueKey.toUpperCase();
    const allowedPath = resolveAllowedFilePath(this.security, filePath);
    const fileBuffer = readFileSync(allowedPath);
    const filename = basename(allowedPath);
    const formData = new FormData();
    formData.append("file", new Blob([fileBuffer]), filename);

    await this.rateLimiter.wait();

    const url = `${this.config.jiraBaseUrl}${this.apiPath(`/issue/${key}/attachments`)}`;
    assertAllowedUrl(this.security, url);
    safeLog("info", "Jira attachment upload", { issue: key, filename });

    const response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: this.authHeader,
        Accept: "application/json",
        "X-Atlassian-Token": "no-check",
      },
      body: formData,
    });

    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        "Blocked request: redirects are not allowed for security reasons."
      );
    }

    if (!response.ok) {
      safeLog("error", "Attachment upload failed", {
        issue: key,
        status: response.status,
      });
      throw new Error(`Failed to attach file: ${response.status}`);
    }

    const attachments = (await response.json()) as Array<{
      id: string;
      filename: string;
    }>;

    this.cache.invalidate(`issue:details:${key}`);

    return {
      id: attachments[0]?.id ?? "",
      filename: attachments[0]?.filename ?? filename,
    };
  }
}

export function ticketBrowseUrl(jiraBaseUrl: string, issueKey: string): string {
  return `${jiraBaseUrl.replace(/\/$/, "")}/browse/${issueKey.toUpperCase()}`;
}

export function formatTicketLink(
  jiraBaseUrl: string,
  issueKey: string
): string {
  const key = issueKey.toUpperCase();
  return `[${key}](${ticketBrowseUrl(jiraBaseUrl, key)})`;
}

function escapeTableCell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

const ISSUE_TABLE_HEADER = [
  "| Ticket | Status | Assignee | Title |",
  "|--------|--------|----------|-------|",
];

function formatAssigneeLabel(
  assignee: string | null,
  assigneeIsYou: boolean
): string {
  if (assigneeIsYou) return "**You**";
  return escapeTableCell(assignee ?? "Unassigned");
}

function formatIssueTableRow(
  issue: JiraIssueSummary,
  config: AppConfig | undefined,
  assigneeIsYou: boolean
): string {
  const link = config
    ? formatTicketLink(config.jiraBaseUrl, issue.key)
    : issue.key;
  return `| ${link} | ${issue.status} | ${formatAssigneeLabel(issue.assignee, assigneeIsYou)} | ${escapeTableCell(issue.summary)} |`;
}

function formatIssueTable(
  issues: JiraIssueSummary[],
  config: AppConfig | undefined,
  assigneeIsYou: (issue: JiraIssueSummary) => boolean
): string[] {
  if (issues.length === 0) {
    return ["_None_"];
  }
  const lines = [...ISSUE_TABLE_HEADER];
  for (const issue of issues) {
    lines.push(formatIssueTableRow(issue, config, assigneeIsYou(issue)));
  }
  return lines;
}

export function formatIssueSummary(
  issue: JiraIssueSummary,
  config?: AppConfig
): string {
  const lines = [
    ...formatIssueTable([issue], config, () => false),
    "",
  ];

  if (config) {
    lines.push(`Link: ${ticketBrowseUrl(config.jiraBaseUrl, issue.key)}`);
  }

  lines.push(`Reporter: ${issue.reporter ?? "Unknown"}`);

  if (!config?.minimalResponses) {
    if (issue.priority) lines.push(`Priority: ${issue.priority}`);
    if (issue.updated) lines.push(`Updated: ${issue.updated}`);
  }

  return lines.join("\n");
}

export function formatIssueDetails(
  issue: JiraIssueDetails,
  config?: AppConfig
): string {
  const parts = [formatIssueSummary(issue, config)];

  if (config?.redactDescriptions) {
    parts.push(
      "",
      "**Description**",
      REDACTED,
      "",
      "**Recent Comments**",
      REDACTED
    );
    return parts.join("\n");
  }

  parts.push("", "**Description**", issue.description ?? "_No description_");

  if (issue.comments.length > 0) {
    parts.push("", "**Recent Comments**");
    for (const comment of issue.comments) {
      parts.push(
        `- ${comment.author} (${comment.created}): ${comment.body || "_empty_"}`
      );
    }
  } else {
    parts.push("", "**Recent Comments**", "_No comments_");
  }

  return parts.join("\n");
}

export function formatSearchResult(
  result: JiraSearchResult,
  config?: AppConfig,
  options?: { assigneeIsYou?: boolean }
): string {
  if (result.issues.length === 0) {
    return "No tickets found.";
  }

  const header = `Showing ${result.returned} of ${result.total} ticket(s)${result.isLast ? "" : " (more may exist — refine your filter)"}:`;
  return [
    header,
    "",
    ...formatIssueTable(
      result.issues,
      config,
      () => options?.assigneeIsYou === true
    ),
  ].join("\n");
}

export function formatInvolvedSearchResult(
  result: JiraInvolvedSearchResult,
  config?: AppConfig
): string {
  if (result.issues.length === 0) {
    return "No open tickets found where you are involved.";
  }

  const formatTable = (
    title: string,
    issues: JiraInvolvedIssue[]
  ): string[] => {
    const lines = [`### ${title} (${issues.length})`, ""];
    lines.push(
      ...formatIssueTable(issues, config, (issue) =>
        (issue as JiraInvolvedIssue).roles.includes("Assignee")
      )
    );
    lines.push("");
    return lines;
  };

  const isAssignee = (issue: JiraInvolvedIssue) =>
    issue.roles.includes("Assignee");
  const isReporterOnly = (issue: JiraInvolvedIssue) =>
    issue.roles.includes("Reporter") && !isAssignee(issue);
  const isWatcherOnly = (issue: JiraInvolvedIssue) =>
    issue.roles.includes("Watcher") && !isAssignee(issue) && !issue.roles.includes("Reporter") && !issue.roles.includes("Issue Owner");
  const isOwnerOnly = (issue: JiraInvolvedIssue) =>
    issue.roles.includes("Issue Owner") && !isAssignee(issue);

  const yourAction = result.issues.filter(isAssignee);
  const reporterOnly = result.issues.filter(isReporterOnly);
  const watcherOnly = result.issues.filter(isWatcherOnly);
  const ownerOnly = result.issues.filter(isOwnerOnly);

  const safetyNote = [
    `_API safety: ${result.apiCalls} search call(s), max ${API_LIMITS.MAX_PER_REQUEST} tickets each (hard cap). Summary fields only — no descriptions or comments._`,
    `_Repeat within ${config?.cacheTtlSeconds ?? 300}s uses cache (0 API calls)._`,
  ];

  const capNote = !result.isLast
    ? `_Note: ${result.total - result.returned} more ticket(s) exist. Ask again to fetch the next batch (max ${API_LIMITS.MAX_PER_REQUEST} per call, ${API_LIMITS.MAX_BATCH_CALLS} calls per request)._`
    : "";

  const parts = [
    `## My involved tickets (${result.returned} of ${result.total})`,
    "",
    ...safetyNote,
    capNote,
    "",
    "## Your action required",
    "",
    ...formatTable("Assignee — you must act", yourAction),
    "## Others' action",
    "",
    ...formatTable("Reporter — you opened, someone else acts", reporterOnly),
    ...formatTable("Watcher — you are watching", watcherOnly),
    ...formatTable("Issue Owner", ownerOnly),
  ];

  return parts.filter((line) => line !== "").join("\n");
}
