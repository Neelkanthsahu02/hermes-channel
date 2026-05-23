#!/usr/bin/env bun
/**
 * Hermes Channel - HTTP bridge for Hermes to control Claude Code
 *
 * This channel allows Hermes to send tasks to Claude Code via HTTP POST,
 * and receive responses back. Claude Code runs interactively (uses subscription,
 * not API credits).
 *
 * Flow:
 * 1. Hermes POSTs task to localhost:8788
 * 2. Channel pushes task to Claude Code via MCP notification
 * 3. Claude Code processes the task
 * 4. Claude Code calls the `reply` tool with the result
 * 5. Channel returns the result to Hermes
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

// Configuration
const PORT = parseInt(process.env.HERMES_CHANNEL_PORT ?? "8788", 10);
const TIMEOUT_MS = parseInt(process.env.HERMES_CHANNEL_TIMEOUT ?? "300000", 10);
const AUTH_TOKEN = process.env.HERMES_CHANNEL_TOKEN ?? "";

// Supported models
const SUPPORTED_MODELS = ["opus", "sonnet", "haiku", "opus-4.5", "opus-4.6", "opus-4.7", "sonnet-4.5", "sonnet-4.6", "haiku-4.5"];

// Task state
interface PendingTask {
  resolve: (response: TaskResponse) => void;
  reject: (error: Error) => void;
  startTime: number;
  model?: string;
  cancelled: boolean;
}

interface TaskResponse {
  response: string;
  model?: string;
  duration_ms: number;
  status: "success" | "error" | "partial" | "cancelled";
}

const pendingTasks = new Map<string, PendingTask>();

// Current session state
let currentModel = "opus"; // Default model
let isProcessing = false;
let currentTaskId: string | null = null;

// Statistics
const stats = {
  tasksReceived: 0,
  tasksCompleted: 0,
  tasksFailed: 0,
  tasksTimedOut: 0,
  tasksCancelled: 0,
  totalDurationMs: 0,
  startTime: Date.now(),
};

// Create MCP server with channel capability
const mcp = new Server(
  { name: "hermes-bridge", version: "0.2.0" },
  {
    capabilities: {
      experimental: { "claude/channel": {} },
      tools: {},
    },
    instructions: `You are connected to Hermes via the hermes-bridge channel.

## Task Format
Tasks arrive as:
<channel source="hermes-bridge" task_id="..." model="...">
task content
</channel>

## Required Actions
1. If a model is specified and different from current, switch using: /model <model>
2. Process the task completely
3. Call the 'reply' tool with:
   - task_id: exact ID from the channel message
   - response: your complete response
   - model: the model you used (opus/sonnet/haiku)
   - status: "success", "error", or "partial"

## Important Rules
- ALWAYS extract and use the exact task_id from the channel message
- ALWAYS call reply when done, even if there's an error
- If task_id is missing, use "unknown" and report the issue
- Process ONE task at a time - wait for reply confirmation before accepting the next
- If you see a cancellation notice, stop work and reply with status "cancelled"`,
  }
);

// Register tools
mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "reply",
      description: "Send response back to Hermes. MUST be called after every task.",
      inputSchema: {
        type: "object",
        properties: {
          task_id: {
            type: "string",
            description: "The exact task_id from the <channel> message",
          },
          response: {
            type: "string",
            description: "Your complete response to the task",
          },
          model: {
            type: "string",
            enum: SUPPORTED_MODELS,
            description: "The model you used for this task",
          },
          status: {
            type: "string",
            enum: ["success", "error", "partial", "cancelled"],
            description: "Task completion status",
          },
        },
        required: ["task_id", "response"],
      },
    },
    {
      name: "get_pending_tasks",
      description: "Check what tasks are waiting for response (debugging)",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "get_current_model",
      description: "Check which model is currently active",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
  ],
}));

// Handle tool calls
mcp.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;

  if (name === "reply") {
    const { task_id, response, model, status = "success" } = args as {
      task_id: string;
      response: string;
      model?: string;
      status?: string;
    };

    // Update current model if reported
    if (model && SUPPORTED_MODELS.includes(model)) {
      currentModel = model;
    }

    const pending = pendingTasks.get(task_id);
    if (pending) {
      const duration = Date.now() - pending.startTime;

      // Check if cancelled
      if (pending.cancelled) {
        console.error(`[hermes-channel] Task ${task_id} was cancelled, ignoring reply`);
        pendingTasks.delete(task_id);
        isProcessing = false;
        currentTaskId = null;
        return {
          content: [{ type: "text", text: "Task was cancelled" }],
        };
      }

      console.error(
        `[hermes-channel] Task ${task_id} completed in ${duration}ms (${status}, model: ${model ?? currentModel})`
      );

      stats.totalDurationMs += duration;

      if (status === "error") {
        stats.tasksFailed++;
      } else if (status === "cancelled") {
        stats.tasksCancelled++;
      } else {
        stats.tasksCompleted++;
      }

      pending.resolve({
        response,
        model: model ?? currentModel,
        duration_ms: duration,
        status: status as TaskResponse["status"],
      });

      pendingTasks.delete(task_id);
      isProcessing = false;
      currentTaskId = null;

      return {
        content: [
          {
            type: "text",
            text: `Response sent to Hermes (${duration}ms, ${model ?? currentModel})`,
          },
        ],
      };
    } else {
      console.error(
        `[hermes-channel] Warning: No pending task found for ${task_id}`
      );
      return {
        content: [
          {
            type: "text",
            text: `Warning: Task ${task_id} not found (may have timed out or already completed)`,
          },
        ],
      };
    }
  }

  if (name === "get_pending_tasks") {
    const pending = Array.from(pendingTasks.entries()).map(([id, task]) => ({
      task_id: id,
      waiting_ms: Date.now() - task.startTime,
      model: task.model,
      cancelled: task.cancelled,
    }));

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            is_processing: isProcessing,
            current_task_id: currentTaskId,
            current_model: currentModel,
            pending_count: pending.length,
            tasks: pending,
          }, null, 2),
        },
      ],
    };
  }

  if (name === "get_current_model") {
    return {
      content: [
        {
          type: "text",
          text: `Current model: ${currentModel}`,
        },
      ],
    };
  }

  throw new Error(`Unknown tool: ${name}`);
});

// Auth middleware
function checkAuth(req: Request): Response | null {
  if (!AUTH_TOKEN) return null; // No auth required

  const authHeader = req.headers.get("Authorization");
  const token = authHeader?.replace("Bearer ", "") ?? req.headers.get("X-Auth-Token");

  if (token !== AUTH_TOKEN) {
    return Response.json(
      { error: "Unauthorized", message: "Invalid or missing auth token" },
      { status: 401 }
    );
  }
  return null;
}

// Connect to Claude Code via stdio
await mcp.connect(new StdioServerTransport());
console.error(`[hermes-channel] Connected to Claude Code via MCP`);
console.error(`[hermes-channel] Auth: ${AUTH_TOKEN ? "enabled" : "disabled"}`);

// HTTP server for Hermes
const server = Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",

  async fetch(req) {
    const url = new URL(req.url);

    // Health check (no auth)
    if (req.method === "GET" && url.pathname === "/health") {
      return Response.json({
        status: "ok",
        version: "0.2.0",
        is_processing: isProcessing,
        current_task_id: currentTaskId,
        current_model: currentModel,
        pending_tasks: pendingTasks.size,
        uptime_ms: Date.now() - stats.startTime,
      });
    }

    // Stats endpoint (no auth)
    if (req.method === "GET" && url.pathname === "/stats") {
      const avgDuration = stats.tasksCompleted > 0
        ? Math.round(stats.totalDurationMs / stats.tasksCompleted)
        : 0;

      return Response.json({
        ...stats,
        average_duration_ms: avgDuration,
        current_model: currentModel,
        pending_tasks: pendingTasks.size,
        uptime_ms: Date.now() - stats.startTime,
        uptime_hours: ((Date.now() - stats.startTime) / 3600000).toFixed(2),
      });
    }

    // Models endpoint
    if (req.method === "GET" && url.pathname === "/models") {
      return Response.json({
        current: currentModel,
        supported: SUPPORTED_MODELS,
      });
    }

    // All other endpoints require auth
    const authError = checkAuth(req);
    if (authError) return authError;

    // Task submission
    if (req.method === "POST" && url.pathname === "/task") {
      try {
        const body = await req.json();
        const task_id = body.task_id ?? crypto.randomUUID();
        const prompt = body.prompt ?? body.message ?? body.content;
        const timeout = body.timeout_ms ?? TIMEOUT_MS;
        const model = body.model; // Optional model override

        if (!prompt) {
          return Response.json(
            { error: "Missing prompt/message/content field" },
            { status: 400 }
          );
        }

        // Validate model if specified
        if (model && !SUPPORTED_MODELS.includes(model)) {
          return Response.json(
            { error: `Invalid model. Supported: ${SUPPORTED_MODELS.join(", ")}` },
            { status: 400 }
          );
        }

        // Check if already processing
        if (isProcessing) {
          return Response.json(
            {
              error: "Busy",
              message: "Already processing a task",
              current_task_id: currentTaskId,
            },
            { status: 429 }
          );
        }

        stats.tasksReceived++;
        isProcessing = true;
        currentTaskId = task_id;

        console.error(
          `[hermes-channel] Task ${task_id} (model: ${model ?? "default"}): ${prompt.slice(0, 100)}...`
        );

        // Build metadata
        const meta: Record<string, string> = { task_id };
        if (model) {
          meta.model = model;
        }

        // Push to Claude Code via MCP notification
        await mcp.notification({
          method: "notifications/claude/channel",
          params: {
            content: prompt,
            meta,
          },
        });

        // Wait for reply with timeout
        const result = await new Promise<TaskResponse>((resolve, reject) => {
          const timeoutId = setTimeout(() => {
            pendingTasks.delete(task_id);
            stats.tasksTimedOut++;
            isProcessing = false;
            currentTaskId = null;
            reject(new Error(`Task ${task_id} timed out after ${timeout}ms`));
          }, timeout);

          pendingTasks.set(task_id, {
            resolve: (response) => {
              clearTimeout(timeoutId);
              resolve(response);
            },
            reject: (error) => {
              clearTimeout(timeoutId);
              reject(error);
            },
            startTime: Date.now(),
            model,
            cancelled: false,
          });
        });

        return Response.json({
          task_id,
          ...result,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[hermes-channel] Task error: ${message}`);
        isProcessing = false;
        currentTaskId = null;
        return Response.json(
          {
            status: "error",
            error: message,
          },
          { status: 500 }
        );
      }
    }

    // Cancel task
    if (req.method === "DELETE" && url.pathname.startsWith("/task/")) {
      const task_id = url.pathname.split("/task/")[1];
      const pending = pendingTasks.get(task_id);

      if (!pending) {
        return Response.json(
          { error: "Task not found" },
          { status: 404 }
        );
      }

      // Mark as cancelled
      pending.cancelled = true;
      stats.tasksCancelled++;

      // Send cancellation notice to Claude
      await mcp.notification({
        method: "notifications/claude/channel",
        params: {
          content: `CANCELLATION: Task ${task_id} has been cancelled. Stop work immediately and call reply with status "cancelled".`,
          meta: { task_id, cancellation: "true" },
        },
      });

      // Resolve with cancelled status
      pending.resolve({
        response: "Task cancelled by user",
        duration_ms: Date.now() - pending.startTime,
        status: "cancelled",
      });

      pendingTasks.delete(task_id);
      isProcessing = false;
      currentTaskId = null;

      return Response.json({
        task_id,
        status: "cancelled",
        message: "Task cancelled",
      });
    }

    // Switch model (without a task)
    if (req.method === "POST" && url.pathname === "/model") {
      try {
        const body = await req.json();
        const model = body.model;

        if (!model || !SUPPORTED_MODELS.includes(model)) {
          return Response.json(
            { error: `Invalid model. Supported: ${SUPPORTED_MODELS.join(", ")}` },
            { status: 400 }
          );
        }

        // Send model switch command to Claude
        await mcp.notification({
          method: "notifications/claude/channel",
          params: {
            content: `Please switch to model: ${model}\n\nUse the command: /model ${model}`,
            meta: { command: "switch_model", model },
          },
        });

        currentModel = model;

        return Response.json({
          status: "ok",
          model,
          message: `Model switch requested to ${model}`,
        });
      } catch (error) {
        return Response.json(
          { error: "Invalid request body" },
          { status: 400 }
        );
      }
    }

    // 404 for unknown routes
    return Response.json(
      {
        error: "Not found",
        endpoints: {
          "GET /health": "Health check",
          "GET /stats": "Statistics",
          "GET /models": "List supported models",
          "POST /task": "Submit task { prompt, task_id?, timeout_ms?, model? }",
          "DELETE /task/:id": "Cancel a running task",
          "POST /model": "Switch model { model }",
        },
      },
      { status: 404 }
    );
  },
});

console.error(`[hermes-channel] HTTP server listening on http://127.0.0.1:${PORT}`);
console.error(`[hermes-channel] Supported models: ${SUPPORTED_MODELS.join(", ")}`);
console.error(`[hermes-channel] Ready to receive tasks from Hermes`);
