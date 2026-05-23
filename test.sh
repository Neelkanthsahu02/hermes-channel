#!/bin/bash
# Test script for hermes-channel

echo "Testing hermes-channel endpoints..."

# Health check
echo ""
echo "=== Health Check ==="
curl -s http://localhost:8788/health | jq .

# Stats
echo ""
echo "=== Stats ==="
curl -s http://localhost:8788/stats | jq .

# Submit a test task
echo ""
echo "=== Test Task ==="
curl -s -X POST http://localhost:8788/task \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "Reply with just the word: SUCCESS",
    "task_id": "test-001",
    "timeout_ms": 60000
  }' | jq .

echo ""
echo "Done!"
