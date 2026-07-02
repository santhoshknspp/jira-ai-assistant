# Jira AI Assistant

A local MCP server that connects **Cursor IDE** to your corporate Jira — with strict API limits, in-memory caching, and no third-party network calls.

```
Cursor IDE  →  Local MCP Server (Node.js)  →  Jira REST API
```

## Prerequisites

- [Node.js](https://nodejs.org/) 18+
- [Cursor](https://cursor.com/) with MCP support
- Jira API token (Cloud) or personal access token (Data Center)

## Quick start

```powershell
git clone <your-repo-url>
cd jira-ai-assistant

# 1. Create your local secrets file (never committed)
copy .env.example .env
# Edit .env with your real Jira URL, email, and token

# 2. Configure allowed projects for ticket creation
# Edit config/projects.json — use your real project keys locally

# 3. Build the MCP server
cd mcp-server
npm install
npm run build
npm run verify-env    # confirms credentials and prints JIRA_ACCOUNT_ID
```

Register the server in Cursor — see [Connect Cursor](#connect-cursor) below.

## Configuration files

| File | In git? | Purpose |
|------|---------|---------|
| **`.env.example`** | Yes | Template with placeholders — copy this to create `.env` |
| **`.env`** | **No** (gitignored) | Your real URL, email, API token, username |
| **`config/projects.json`** | Yes (use placeholders) | Project keys allowed for `jira_create_ticket` |
| **`config/security.json`** | Yes | Response redaction, HTTPS, attachment folders |

### `.env` vs `.env.example`

```
.env.example   →   copy to   →   .env
  placeholders                    your real secrets
  safe for git                    never commit
```

**Required in `.env`:**

| Variable | Description |
|----------|-------------|
| `JIRA_BASE_URL` | Jira site URL, e.g. `https://your-company.atlassian.net` |
| `JIRA_EMAIL` | Your login email |
| `JIRA_API_TOKEN` | API token or personal access token |
| `JIRA_ACCOUNT_ID` | Account ID (Cloud) or username (Data Center) |

**Auth profile — pick one:**

| | Atlassian Cloud | Jira Data Center |
|--|-----------------|------------------|
| `JIRA_AUTH_TYPE` | `basic` | `bearer` |
| `JIRA_API_VERSION` | `3` | `2` |
| Extra | — | `JIRA_USERNAME=your-username` |

Run `npm run verify-env` after filling `.env` — it prints the correct `JIRA_ACCOUNT_ID` and auth settings.

**Optional:**

| Variable | Default | Purpose |
|----------|---------|---------|
| `JIRA_ISSUE_OWNER_FIELD` | — | Custom field id if your Jira tracks "Issue Owner" |
| `JIRA_MAX_RESULTS` | `50` | Max tickets per API call (hard cap: 50) |
| `JIRA_MAX_BATCH_CALLS` | `2` | Max batch calls for involved-tickets |
| `JIRA_CACHE_TTL` | `300` | Cache duration in seconds |

See [`.env.example`](.env.example) for the full list with comments.

### `config/projects.json`

Controls which projects allow ticket **creation** only. Listing and search work across all projects you have access to.

```json
{
  "approvedProjects": ["PROJ"],
  "defaultIssueType": "Task"
}
```

Replace `PROJ` with your real project keys in your local copy.

### `config/security.json`

```json
{
  "requireHttps": true,
  "minimalResponses": true,
  "redactDescriptions": true,
  "attachAllowedDirs": ["attachments"]
}
```

See [docs/security.md](docs/security.md) for the full privacy model.

## Connect Cursor

Add to **Cursor Settings → MCP** (or edit your MCP config file):

```json
{
  "mcpServers": {
    "jira": {
      "command": "node",
      "args": ["/absolute/path/to/jira-ai-assistant/mcp-server/dist/index.js"]
    }
  }
}
```

The server reads credentials from `.env` automatically. Restart Cursor after building.

**Windows path example:**
`C:\\Users\\you\\Projects\\jira-ai-assistant\\mcp-server\\dist\\index.js`

## MCP tools

| Tool | What it does |
|------|--------------|
| `jira_list_my_involved_tickets` | Open tickets where you are involved — batched, grouped by role |
| `jira_list_my_tickets` | Tickets you created (reporter = you) |
| `jira_list_assigned_tickets` | Tickets assigned to you |
| `jira_get_ticket` | Quick lookup by key |
| `jira_get_ticket_details` | Full description + recent comments |
| `jira_add_comment` | Post a comment |
| `jira_create_ticket` | Create in approved projects only |
| `jira_get_transitions` | List available status changes |
| `jira_transition_ticket` | Change ticket status |
| `jira_assign_ticket` | Assign to me / unassign / user |
| `jira_attach_file` | Attach a local file |

## Example prompts

| Say in Cursor chat | Result |
|--------------------|--------|
| **my involved tickets** | Open involved tickets, category tables |
| **my assigned tickets** | Tickets assigned to you |
| **my reported tickets** | Tickets you opened |
| **lookup ABC-1234** | Quick summary |
| **details for ABC-1234** | Full details + comments |

## API safety limits

Built-in hard caps to avoid Jira rate limits or blocks:

| Limit | Value |
|-------|-------|
| Per API call | 50 tickets max |
| Batch calls (involved tickets) | 2 max |
| Total per involved-tickets request | 100 tickets |
| Delay between batches | 500 ms |
| Min interval between calls | 200 ms |
| Cache | 5 min in memory only (never on disk) |
| Network | Your Jira host only — no third-party calls |

## Security

- Credentials live in `.env` only — never in source code
- Ticket data cached in RAM, cleared when server stops
- Safe logging — no tokens, descriptions, or comment bodies
- Outbound HTTPS restricted to your `JIRA_BASE_URL` host

Read [docs/security.md](docs/security.md) before use in a corporate environment.

## Project structure

```
jira-ai-assistant/
├── .env.example          # Template — copy to .env
├── config/
│   ├── projects.json     # Approved projects for creation
│   └── security.json     # Privacy and attachment settings
├── mcp-server/
│   ├── src/              # TypeScript source
│   ├── scripts/          # verify-env.mjs
│   └── dist/             # Build output (gitignored)
├── docs/
│   └── security.md
└── attachments/          # Default folder for file uploads
```

## Development

```powershell
cd mcp-server
npm run build          # compile TypeScript
npm run verify-env     # test Jira connection
npm run dev            # run without building (tsx)
```

## Workflow after making changes

Whenever you change code, config, or docs, follow these steps in order:

### 1. Build (required for `mcp-server/src/` changes)

```powershell
cd mcp-server
npm run build
```

TypeScript changes are **not** picked up until you rebuild. `dist/` is gitignored — each clone/build produces it locally.

### 2. Reload MCP in Cursor

After a build, restart the Jira MCP server so Cursor uses the new code:

- **Cursor Settings → MCP** → restart the `jira` server, or  
- Reload the Cursor window

Optional: run `npm run verify-env` if you changed `.env` or auth settings.

### 3. Test in Cursor chat

Try a quick prompt, e.g. **my assigned tickets** or **lookup ABC-1234**, to confirm the change works.

### 4. Commit and push to GitHub

From the project root (`jira-ai-assistant/`):

```powershell
cd C:\Users\s31k\Projects\jira-ai-assistant

git status                    # confirm .env is NOT listed
git add .
git commit -m "Describe what changed and why"
git push
```

**Before every push — safety checklist:**

| Check | Why |
|-------|-----|
| `.env` not in `git status` | Contains URL, token, username |
| No real project keys in committed files | Use `PROJ` in git; keep `NCSFM` etc. local only |
| No company URLs, emails, or ticket keys in code/docs | Customer data stays off GitHub |
| Only `.env.example` has env var names | Placeholders only in the repo |

If `.env` appears staged, run `git reset HEAD .env` and confirm `.gitignore` includes `.env`.

### Quick reference

```
Edit src/config/docs  →  npm run build  →  reload MCP  →  test  →  git commit  →  git push
```

Repository: https://github.com/santhoshknspp/jira-ai-assistant
