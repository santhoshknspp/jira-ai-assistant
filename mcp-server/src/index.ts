#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { API_LIMITS } from "./constants.js";
import { assertApprovedProject, loadConfig } from "./config.js";
import {
  formatInvolvedSearchResult,
  formatIssueDetails,
  formatIssueSummary,
  formatSearchResult,
  formatTicketLink,
  ticketBrowseUrl,
  JiraClient,
} from "./jira-client.js";

const config = loadConfig();
const jira = new JiraClient(config);

const server = new McpServer({
  name: "jira-ai-assistant",
  version: "1.0.0",
});

const statusFilterSchema = z
  .enum(["all", "open", "in progress", "resolved", "closed", "completed"])
  .optional()
  .describe(
    `Filter by status. Use "all" or omit for every status. Max ${API_LIMITS.MAX_PER_REQUEST} results per request.`
  );

const maxResultsSchema = z
  .number()
  .int()
  .min(1)
  .max(API_LIMITS.MAX_PER_REQUEST)
  .optional()
  .describe(`Number of tickets to return (max ${API_LIMITS.MAX_PER_REQUEST}).`);

const issueKeySchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/, "Expected format like ABC-1234");

server.registerTool(
  "jira_list_my_involved_tickets",
  {
    description:
      `List open tickets where you are Assignee, Reporter, Watcher, or Issue Owner. Fetches up to ${API_LIMITS.MAX_PER_REQUEST} per API call (max ${API_LIMITS.MAX_BATCH_CALLS} calls = ${API_LIMITS.MAX_TOTAL_FETCH} tickets). Grouped tables by action owner.`,
    inputSchema: {},
  },
  async () => {
    const result = await jira.listMyInvolvedOpenTickets();
    return {
      content: [
        { type: "text", text: formatInvolvedSearchResult(result, config) },
      ],
    };
  }
);

server.registerTool(
  "jira_list_my_tickets",
  {
    description:
      `List Jira tickets you created (reporter = you). Max ${API_LIMITS.MAX_PER_REQUEST} per request.`,
    inputSchema: {
      status_filter: statusFilterSchema,
      max_results: maxResultsSchema,
    },
  },
  async ({ status_filter, max_results }) => {
    const result = await jira.listMyTickets(status_filter, max_results);
    return {
      content: [{ type: "text", text: formatSearchResult(result, config) }],
    };
  }
);

server.registerTool(
  "jira_list_assigned_tickets",
  {
    description:
      `List Jira tickets assigned to you. Max ${API_LIMITS.MAX_PER_REQUEST} per request.`,
    inputSchema: {
      status_filter: statusFilterSchema,
      max_results: maxResultsSchema,
    },
  },
  async ({ status_filter, max_results }) => {
    const result = await jira.listAssignedTickets(status_filter, max_results);
    return {
      content: [
        {
          type: "text",
          text: formatSearchResult(result, config, { assigneeIsYou: true }),
        },
      ],
    };
  }
);

server.registerTool(
  "jira_get_ticket",
  {
    description:
      "Look up a Jira ticket by key (e.g. ABC-1234). Returns summary fields immediately: ID, summary, status, assignee, reporter.",
    inputSchema: {
      issue_key: issueKeySchema,
    },
  },
  async ({ issue_key }) => {
    const issue = await jira.getTicketSummary(issue_key);
    return {
      content: [{ type: "text", text: formatIssueSummary(issue, config) }],
    };
  }
);

server.registerTool(
  "jira_get_ticket_details",
  {
    description:
      "Fetch full ticket details including description and recent comments. Use only when the user explicitly asks for details.",
    inputSchema: {
      issue_key: issueKeySchema,
    },
  },
  async ({ issue_key }) => {
    const issue = await jira.getTicketDetails(issue_key);
    return {
      content: [{ type: "text", text: formatIssueDetails(issue, config) }],
    };
  }
);

server.registerTool(
  "jira_add_comment",
  {
    description: "Add a comment to a Jira ticket.",
    inputSchema: {
      issue_key: issueKeySchema,
      comment: z.string().min(1).describe("Comment text to post."),
    },
  },
  async ({ issue_key, comment }) => {
    const result = await jira.addComment(issue_key, comment);
    const key = issue_key.toUpperCase();
    return {
      content: [
        {
          type: "text",
          text: `Comment added to ${formatTicketLink(config.jiraBaseUrl, key)} (id: ${result.id}).\n${ticketBrowseUrl(config.jiraBaseUrl, key)}`,
        },
      ],
    };
  }
);

server.registerTool(
  "jira_create_ticket",
  {
    description:
      "Create a new Jira ticket in an approved project only. Configure allowed projects in config/projects.json.",
    inputSchema: {
      project_key: z
        .string()
        .min(1)
        .describe("Project key, e.g. ABC. Must be in approvedProjects."),
      summary: z.string().min(1),
      description: z.string().optional(),
      issue_type: z
        .string()
        .optional()
        .describe(`Defaults to "${config.defaultIssueType}".`),
      assignee_account_id: z
        .string()
        .optional()
        .describe("Jira account ID to assign on creation."),
    },
  },
  async ({
    project_key,
    summary,
    description,
    issue_type,
    assignee_account_id,
  }) => {
    assertApprovedProject(config, project_key);
    const result = await jira.createTicket({
      projectKey: project_key,
      summary,
      description,
      issueType: issue_type,
      assigneeAccountId: assignee_account_id,
    });
    return {
      content: [
        {
          type: "text",
          text: `Created ${formatTicketLink(config.jiraBaseUrl, result.key)}\n${result.url}`,
        },
      ],
    };
  }
);

server.registerTool(
  "jira_get_transitions",
  {
    description:
      "List available status transitions for a ticket. Use before jira_transition_ticket.",
    inputSchema: {
      issue_key: issueKeySchema,
    },
  },
  async ({ issue_key }) => {
    const transitions = await jira.getTransitions(issue_key);
    if (transitions.length === 0) {
      return {
        content: [{ type: "text", text: "No transitions available." }],
      };
    }
    const text = transitions
      .map((t) => `- ${t.name} (id: ${t.id}) → ${t.toStatus}`)
      .join("\n");
    return { content: [{ type: "text", text: text }] };
  }
);

server.registerTool(
  "jira_transition_ticket",
  {
    description:
      "Change a ticket's status using a transition name, target status, or transition id.",
    inputSchema: {
      issue_key: issueKeySchema,
      transition: z
        .string()
        .min(1)
        .describe('Transition name, target status, or id (e.g. "Done", "31").'),
    },
  },
  async ({ issue_key, transition }) => {
    const result = await jira.transitionTicket(issue_key, transition);
    const key = issue_key.toUpperCase();
    return {
      content: [
        {
          type: "text",
          text: `${formatTicketLink(config.jiraBaseUrl, key)} moved via "${result.transition}" → ${result.toStatus}\n${ticketBrowseUrl(config.jiraBaseUrl, key)}`,
        },
      ],
    };
  }
);

server.registerTool(
  "jira_assign_ticket",
  {
    description:
      'Assign a ticket. Use assignee "me", "unassigned", or a Jira account ID.',
    inputSchema: {
      issue_key: issueKeySchema,
      assignee: z
        .string()
        .min(1)
        .describe('"me", "unassigned", or a Jira account ID.'),
    },
  },
  async ({ issue_key, assignee }) => {
    const normalized =
      assignee.toLowerCase() === "me"
        ? "me"
        : assignee.toLowerCase() === "unassigned"
          ? "unassigned"
          : assignee;

    const result = await jira.assignTicket(issue_key, normalized);
    const label =
      result.assignee === null
        ? "unassigned"
        : result.assignee === "me"
          ? "you"
          : result.assignee;
    const key = issue_key.toUpperCase();
    return {
      content: [
        {
          type: "text",
          text: `${formatTicketLink(config.jiraBaseUrl, key)} assigned to ${label}.\n${ticketBrowseUrl(config.jiraBaseUrl, key)}`,
        },
      ],
    };
  }
);

server.registerTool(
  "jira_attach_file",
  {
    description:
      "Attach a local file to a Jira ticket. Provide an absolute file path accessible on this machine.",
    inputSchema: {
      issue_key: issueKeySchema,
      file_path: z
        .string()
        .min(1)
        .describe("Absolute path to the file to attach."),
    },
  },
  async ({ issue_key, file_path }) => {
    const result = await jira.attachFile(issue_key, file_path);
    const key = issue_key.toUpperCase();
    return {
      content: [
        {
          type: "text",
          text: `Attached "${result.filename}" to ${formatTicketLink(config.jiraBaseUrl, key)} (id: ${result.id}).\n${ticketBrowseUrl(config.jiraBaseUrl, key)}`,
        },
      ],
    };
  }
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown startup error";
  console.error(`[jira-mcp] Server failed to start: ${message}`);
  process.exit(1);
});
