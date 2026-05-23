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
const TIMEOUT_MS = parseInt(process.env.HERMES_CHANNEL_TIMEOUT ?? "300000", 10); // 5 min default

// Pending responses waiting for Claude to reply
const pendingTasks = new Map<
  string,
  {
    resolve: (response: string) => void;
    reject: (error: Error) => void;
    startTime: number;
  }
>();

// Statistics
let stats = {
  tasksReceived: 0,
  tasksCompleted: 0,
  tasksFailed: 0,
  tasksTimedOut: 0,
  startTime: Date.now(),
};

// Create MCP server with channel capability
const mcp = new Server(
  { name: "hermes-bridge", version: "0.1.0" },
  {
    capabilities: {
      experimental: { "claude/channel": {} },
      tools: {},
    },
    instructions: `You are connected to Hermes via the hermes-bridge channel.

Tasks arrive as <channel source="hermes-bridge" task_id="...">task content</channel>

When you receive a task:
1. Process it completely
2. Call the 'reply' tool with the task_id and your response
3. The response will be sent back to Hermes

Always include the exact task_id from the channel message when calling reply.
If a task requires multiple steps, complete all steps before calling reply.
If you encounter an error, still call reply with an error description.`,
  }
);

// Register the reply tool
mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "reply",
      description:
        "Send a response back to Hermes for a completed task. Call this after processing each task.",
      inputSchema: {
        type: "object",
        properties: {
          task_id: {
            type: "string",
            description: "The task_id from the channel message",
          },
          response: {
            type: "string",
            description: "Your complete response to the task",
          },
          status: {
            type: "string",
            enum: ["success", "error", "partial"],
            description: "Status of the task completion",
          },
        },
        required: ["task_id", "response"],
      },
    },
    {
      name: "task_status",
      description: "Check the status of pending tasks (for debugging)",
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
    const { task_id, response, status } = args as {
      task_id: string;
      response: string;
      status?: string;
    };

    const pending = pendingTasks.get(task_id);
    if (pending) {
      const duration = Date.now() - pending.startTime;
      console.error(
        `[hermes-channel] Task ${task_id} completed in ${duration}ms (${status ?? "success"})`
      );

      if (status === "error") {
        stats.tasksFailed++;
        pending.reject(new Error(response));
      } else {
        stats.tasksCompleted++;
        pending.resolve(response);
      }
      pendingTasks.delete(task_id);

      return {
        content: [
          {
            type: "text",
            text: `Response sent to Hermes (${duration}ms)`,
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

  if (name === "task_status") {
    const pending = Array.from(pendingTasks.entries()).map(([id, task]) => ({
      task_id: id,
      waiting_ms: Date.now() - task.startTime,
    }));

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              pending_tasks: pending.length,
              tasks: pending,
              stats,
              uptime_ms: Date.now() - stats.startTime,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  throw new Error(`Unknown tool: ${name}`);
});

// Connect to Claude Code via stdio
await mcp.connect(new StdioServerTransport());
console.error(`[hermes-channel] Connected to Claude Code via MCP`);

// HTTP server for Hermes
const server = Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",

  async fetch(req) {
    const url = new URL(req.url);

    // Health check
    if (req.method === "GET" && url.pathname === "/health") {
      return Response.json({
        status: "ok",
        pending_tasks: pendingTasks.size,
        stats,
        uptime_ms: Date.now() - stats.startTime,
      });
    }

    // Stats endpoint
    if (req.method === "GET" && url.pathname === "/stats") {
      return Response.json({
        ...stats,
        pending_tasks: pendingTasks.size,
        uptime_ms: Date.now() - stats.startTime,
        uptime_hours: ((Date.now() - stats.startTime) / 3600000).toFixed(2),
      });
    }

    // Task submission
    if (req.method === "POST" && url.pathname === "/task") {
      try {
        const body = await req.json();
        const task_id = body.task_id ?? crypto.randomUUID();
        const prompt = body.prompt ?? body.message ?? body.content;
        const timeout = body.timeout_ms ?? TIMEOUT_MS;

        if (!prompt) {
          return Response.json(
            { error: "Missing prompt/message/content field" },
            { status: 400 }
          );
        }

        stats.tasksReceived++;
        console.error(
          `[hermes-channel] Received task ${task_id}: ${prompt.slice(0, 100)}...`
        );

        // Push to Claude Code via MCP notification
        await mcp.notification({
          method: "notifications/claude/channel",
          params: {
            content: prompt,
            meta: { task_id },
          },
        });

        // Wait for reply with timeout
        const response = await new Promise<string>((resolve, reject) => {
          const timeoutId = setTimeout(() => {
            pendingTasks.delete(task_id);
            stats.tasksTimedOut++;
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
          });
        });

        return Response.json({
          task_id,
          status: "success",
          response,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[hermes-channel] Task error: ${message}`);
        return Response.json(
          {
            status: "error",
            error: message,
          },
          { status: 500 }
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
          "POST /task": "Submit task { prompt, task_id?, timeout_ms? }",
        },
      },
      { status: 404 }
    );
  },
});

console.error(`[hermes-channel] HTTP server listening on http://127.0.0.1:${PORT}`);
console.error(`[hermes-channel] Ready to receive tasks from Hermes`);
