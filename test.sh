#!/bin/bash
# Test script for hermes-channel
# Run this while Claude Code with the channel is running

set -e

BASE_URL="${HERMES_CHANNEL_URL:-http://localhost:8788}"
TOKEN="${HERMES_CHANNEL_TOKEN:-}"

# Auth header if token set
AUTH_HEADER=""
if [ -n "$TOKEN" ]; then
  AUTH_HEADER="-H \"Authorization: Bearer $TOKEN\""
fi

echo "Testing hermes-channel at $BASE_URL"
echo "=================================="

# Health check
echo ""
echo "=== 1. Health Check ==="
curl -s "$BASE_URL/health" | jq .

# Stats
echo ""
echo "=== 2. Stats ==="
curl -s "$BASE_URL/stats" | jq .

# Models
echo ""
echo "=== 3. Available Models ==="
curl -s "$BASE_URL/models" | jq .

# Submit a simple test task
echo ""
echo "=== 4. Test Task (simple) ==="
echo "Sending: Reply with just 'SUCCESS'"
RESULT=$(curl -s -X POST "$BASE_URL/task" \
  -H "Content-Type: application/json" \
  $AUTH_HEADER \
  -d '{
    "prompt": "Reply with just the word: SUCCESS. Nothing else.",
    "task_id": "test-simple-001",
    "timeout_ms": 60000
  }')
echo "$RESULT" | jq .

# Check if successful
STATUS=$(echo "$RESULT" | jq -r '.status // "error"')
if [ "$STATUS" = "success" ]; then
  echo "✓ Task completed successfully"
else
  echo "✗ Task failed: $(echo "$RESULT" | jq -r '.error // .status')"
fi

# Test with model selection
echo ""
echo "=== 5. Test Task (with model) ==="
echo "Sending: What model are you? (using haiku)"
RESULT=$(curl -s -X POST "$BASE_URL/task" \
  -H "Content-Type: application/json" \
  $AUTH_HEADER \
  -d '{
    "prompt": "What model are you? Reply with just the model name.",
    "model": "haiku",
    "task_id": "test-model-001",
    "timeout_ms": 60000
  }')
echo "$RESULT" | jq .

# Final stats
echo ""
echo "=== 6. Final Stats ==="
curl -s "$BASE_URL/stats" | jq .

echo ""
echo "=================================="
echo "Tests complete!"
