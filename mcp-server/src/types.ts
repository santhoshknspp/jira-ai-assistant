export type JiraIssueSummary = {
  key: string;
  summary: string;
  status: string;
  statusCategory?: string;
  assignee: string | null;
  reporter: string | null;
  priority?: string;
  updated?: string;
};

export type JiraComment = {
  id: string;
  author: string;
  created: string;
  body: string;
};

export type JiraIssueDetails = JiraIssueSummary & {
  description: string | null;
  comments: JiraComment[];
};

export type JiraTransition = {
  id: string;
  name: string;
  toStatus: string;
};

export type JiraInvolvedIssue = JiraIssueSummary & {
  roles: string[];
};

export type JiraInvolvedSearchResult = {
  issues: JiraInvolvedIssue[];
  total: number;
  returned: number;
  isLast: boolean;
  apiCalls: number;
};

export type JiraSearchResult = {
  issues: JiraIssueSummary[];
  total: number;
  returned: number;
  isLast: boolean;
};

type JiraApiUser = {
  accountId?: string;
  name?: string;
  key?: string;
  displayName?: string;
  emailAddress?: string;
};

type JiraApiStatus = {
  name: string;
  statusCategory?: { key: string; name: string };
};

type JiraApiIssueFields = {
  summary?: string;
  status?: JiraApiStatus;
  assignee?: JiraApiUser | null;
  reporter?: JiraApiUser | null;
  priority?: { name: string };
  description?: unknown;
  updated?: string;
  comment?: {
    comments?: Array<{
      id: string;
      author?: JiraApiUser;
      created: string;
      body: unknown;
    }>;
  };
};

type JiraApiIssue = {
  key: string;
  fields: JiraApiIssueFields;
};

export function formatUser(user?: JiraApiUser | null): string | null {
  if (!user) return null;
  return user.displayName ?? user.emailAddress ?? user.name ?? user.key ?? user.accountId ?? null;
}

export function isCurrentUser(
  user: JiraApiUser | null | undefined,
  identifiers: string[]
): boolean {
  if (!user || identifiers.length === 0) return false;
  const values = [
    user.accountId,
    user.name,
    user.key,
    user.emailAddress,
    user.displayName,
  ]
    .filter(Boolean)
    .map((v) => String(v).toLowerCase());
  return identifiers.some((id) => values.includes(id.toLowerCase()));
}

export function extractText(node: unknown): string {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    if (Array.isArray(obj.content)) {
      return obj.content.map(extractText).join("");
    }
  }
  return "";
}

export function mapIssueSummary(issue: JiraApiIssue): JiraIssueSummary {
  return {
    key: issue.key,
    summary: issue.fields.summary ?? "",
    status: issue.fields.status?.name ?? "Unknown",
    statusCategory: issue.fields.status?.statusCategory?.name,
    assignee: formatUser(issue.fields.assignee),
    reporter: formatUser(issue.fields.reporter),
    priority: issue.fields.priority?.name,
    updated: issue.fields.updated,
  };
}

export function mapIssueDetails(issue: JiraApiIssue): JiraIssueDetails {
  const summary = mapIssueSummary(issue);
  const comments =
    issue.fields.comment?.comments?.map((c) => ({
      id: c.id,
      author: formatUser(c.author) ?? "Unknown",
      created: c.created,
      body: extractText(c.body),
    })) ?? [];

  return {
    ...summary,
    description: extractText(issue.fields.description) || null,
    comments: comments.slice(-10),
  };
}
