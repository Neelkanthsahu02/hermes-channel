# VPS Deployment Guide

## Prerequisites

- Bun installed on VPS
- Claude Code installed and logged in with claude.ai subscription
- Git

## Installation

```bash
# SSH to VPS
ssh admin@128.140.9.245

# Clone the repo
cd ~
git clone https://github.com/Neelkanthsahu02/hermes-channel.git
cd hermes-channel

# Install dependencies
bun install
```

## Running the Channel

### Option 1: Development (foreground)

```bash
# Start Claude Code with the channel
claude --dangerously-load-development-channels server:hermes-bridge
```

Claude Code will start interactively with the channel attached. The HTTP server runs on port 8788.

### Option 2: Production (screen session)

```bash
# Create a screen session
screen -dmS hermes-channel bash -c "cd ~/hermes-channel && claude --dangerously-load-development-channels server:hermes-bridge"

# View logs
screen -r hermes-channel

# Detach: Ctrl+A, then D
```

### Option 3: With custom port

```bash
HERMES_CHANNEL_PORT=9000 claude --dangerously-load-development-channels server:hermes-bridge
```

## Testing

```bash
# Health check
curl http://localhost:8788/health

# Submit a task
curl -X POST http://localhost:8788/task \
  -H "Content-Type: application/json" \
  -d '{"prompt": "What is 2+2?", "task_id": "test-1"}'
```

## Hermes Configuration

Add to Hermes's provider config:

```yaml
# In ~/.hermes/config.yaml
custom_providers:
  claude-channel:
    type: openai-compatible
    base_url: http://localhost:8788
    api_key: not-needed
    
# Or as MCP server
mcp_servers:
  claude-channel:
    url: http://localhost:8788
    transport: http
```

Or Hermes can just POST directly to `/task`:

```python
import requests

response = requests.post(
    "http://localhost:8788/task",
    json={
        "prompt": "Your task here",
        "timeout_ms": 300000
    }
)
result = response.json()
print(result["response"])
```

## Monitoring

```bash
# Check health
curl http://localhost:8788/health

# Check stats
curl http://localhost:8788/stats

# Expected response:
{
  "tasksReceived": 5,
  "tasksCompleted": 4,
  "tasksFailed": 0,
  "tasksTimedOut": 1,
  "pending_tasks": 0,
  "uptime_hours": "2.5"
}
```

## Troubleshooting

**Channel not loading:**
- Make sure you're using `--dangerously-load-development-channels server:hermes-bridge`
- Check that the `.mcp.json` file exists in the project root

**Tasks timing out:**
- Increase `timeout_ms` in the request
- Set `HERMES_CHANNEL_TIMEOUT` environment variable

**Port already in use:**
- Set `HERMES_CHANNEL_PORT` to a different port
- Or kill the existing process: `lsof -i :8788 | grep LISTEN | awk '{print $2}' | xargs kill`

**Claude Code not responding:**
- Check if Claude Code is actually running and interactive
- Look at the screen session logs: `screen -r hermes-channel`
