# CLAUDE.md

## What This Is

HTTP Channel bridge that lets Hermes control Claude Code using your **subscription** (not API credits).

## How It Works

```
Hermes → POST /task → Channel Server → MCP notification → Claude Code
                                                              ↓
Hermes ← Response ← Channel Server ← reply tool call ← Claude Code
```

## Quick Start

```bash
# Install dependencies
bun install

# Start Claude Code with the channel (on VPS)
claude --dangerously-load-development-channels server:hermes-bridge

# Or for development
bun run dev
```

## API Endpoints

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/health` | GET | Health check |
| `/stats` | GET | Statistics |
| `/task` | POST | Submit task |

## Task Submission

```bash
curl -X POST http://localhost:8788/task \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "Your task here",
    "task_id": "optional-custom-id",
    "timeout_ms": 300000
  }'
```

Response:
```json
{
  "task_id": "abc123",
  "status": "success",
  "response": "Claude's response here"
}
```

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `HERMES_CHANNEL_PORT` | `8788` | HTTP server port |
| `HERMES_CHANNEL_TIMEOUT` | `300000` | Task timeout (5 min) |

## Why This Uses Subscription

Claude Code runs **interactively** with the channel attached via MCP.
Interactive mode uses your claude.ai subscription, not API credits.
The channel just pushes messages into that session.
