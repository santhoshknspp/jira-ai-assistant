# Security & Data Privacy

What stays local, what leaves your machine, and how to run safely in a corporate environment.

## MCP server guarantees

| Control | Behavior |
|---------|----------|
| **Single-host network** | Outbound HTTP allowed **only** to `JIRA_BASE_URL` |
| **HTTPS required** | HTTP blocked by default |
| **No redirects** | Prevents traffic hijacking |
| **No telemetry** | No analytics or external logging |
| **In-memory cache only** | Cleared when server stops — never written to disk |
| **Safe logging** | Method + path only — no bodies, comments, or tokens |
| **Approved projects** | Creation limited to `config/projects.json` |
| **Attachment sandbox** | Files only from `JIRA_ATTACH_ALLOWED_DIRS` |

## Data flow

```
Your machine
├── Cursor IDE → AI chat (may use cloud LLM)
├── Jira MCP Server (local, stdio)
│   └── In-memory cache (RAM)
└── HTTPS → your Jira host only
```

The MCP server does **not** call OpenAI, Anthropic, or any external API.

## Cursor AI chat

Tool results appear in Cursor's chat, which may use a cloud model. If your policy forbids Jira content leaving your network:

1. Enable Cursor Privacy Mode
2. Use a local or corporate-hosted model if available
3. Enable `minimalResponses` and `redactDescriptions` in `config/security.json`
4. Prefer `jira_get_ticket` over `jira_get_ticket_details` unless needed

## Recommended settings

```json
{
  "requireHttps": true,
  "minimalResponses": true,
  "redactDescriptions": true,
  "attachAllowedDirs": ["attachments"]
}
```

| Setting | Effect |
|---------|--------|
| `minimalResponses` | Lists show key + status only |
| `redactDescriptions` | Hides description and comments from detail view |
| `attachAllowedDirs` | Only files in these folders can be attached |

## Credential hygiene

- Use a dedicated API token for this assistant
- Store credentials in `.env` only — not in MCP config if avoidable
- Rotate tokens periodically
- Never commit `.env`

## What is never logged

- API tokens or email
- Ticket descriptions or comments
- Full error response bodies
- Attachment contents

## Threat model (not protected against)

- Compromised Cursor install reading chat history
- Cloud LLM processing tool output in chat
- Manual copy-paste of ticket text from chat
- Physical access to machine while `.env` is present
