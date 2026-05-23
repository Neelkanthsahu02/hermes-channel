# CLAUDE.md

## What This Is

HTTP Channel bridge that lets Hermes control Claude Code using your **subscription** (not API credits). Version 0.2.0 with model selection, task cancellation, and auth support.

## Architecture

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

# Or for local development
bun run dev
```

## API Endpoints

| Endpoint | Method | Auth | Purpose |
|----------|--------|------|---------|
| `/health` | GET | No | Health check |
| `/stats` | GET | No | Statistics |
| `/models` | GET | No | List supported models |
| `/task` | POST | Yes* | Submit task |
| `/task/:id` | DELETE | Yes* | Cancel task |
| `/model` | POST | Yes* | Switch model |

*Auth required only if `HERMES_CHANNEL_TOKEN` is set.

## Task Submission

```bash
curl -X POST http://localhost:8788/task \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer your-token" \
  -d '{
    "prompt": "Your task here",
    "task_id": "optional-custom-id",
    "model": "opus",
    "timeout_ms": 300000
  }'
```

Response:
```json
{
  "task_id": "abc123",
  "status": "success",
  "response": "Claude's response",
  "model": "opus",
  "duration_ms": 5432
}
```

## Model Selection

```bash
# Specify model in task
curl -X POST http://localhost:8788/task \
  -d '{"prompt": "...", "model": "sonnet"}'

# Or switch model globally
curl -X POST http://localhost:8788/model \
  -d '{"model": "haiku"}'

# Check current model
curl http://localhost:8788/models
```

**Supported models:** opus, sonnet, haiku, opus-4.5, opus-4.6, opus-4.7, sonnet-4.5, sonnet-4.6, haiku-4.5

## Cancel Task

```bash
curl -X DELETE http://localhost:8788/task/abc123
```

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `HERMES_CHANNEL_PORT` | `8788` | HTTP server port |
| `HERMES_CHANNEL_TIMEOUT` | `300000` | Task timeout (5 min) |
| `HERMES_CHANNEL_TOKEN` | (none) | Auth token (optional) |

## Why This Uses Subscription

1. Claude Code runs **interactively** (uses subscription, not credits)
2. Channel attaches via MCP (official, supported mechanism)
3. Tasks pushed via `notifications/claude/channel`
4. Claude responds via `reply` tool
5. No PTY simulation, no process spawning per request

## Speed Comparison

| Approach | Latency |
|----------|---------|
| cli-bridge (PTY) | ~61 seconds |
| hermes-channel | ~2-5 seconds |

## Troubleshooting

**Server returns 429 "Busy":**
- Another task is already processing
- Wait for it to complete or cancel it

**Task times out:**
- Increase `timeout_ms` in request
- Check if Claude Code is responding

**Auth errors:**
- Set `HERMES_CHANNEL_TOKEN` env var
- Include `Authorization: Bearer <token>` header
