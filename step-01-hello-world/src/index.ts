import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// A fresh server is built for every request. Nothing is kept between requests.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      description:
        "Greet a person by name with a friendly message. Use it when the user asks to say hello to someone.",
      inputSchema: {
        name: z.string().min(1).describe("The name of the person to greet"),
      },
    },
    async ({ name }) => ({
      content: [{ type: "text", text: `Hello, ${name}! Welcome to Stockroom.` }],
    }),
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Get the current date and time. Use it when the user asks what time or date it is, in any city or timezone.",
      inputSchema: {
        timezone: z
          .string()
          .optional()
          .describe("IANA timezone such as Asia/Karachi. Defaults to UTC."),
      },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      try {
        const text = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: tz,
        }).format(new Date());
        return { content: [{ type: "text", text: `${text} (${tz})` }] };
      } catch {
        return {
          content: [{ type: "text", text: `Unknown timezone: ${tz}` }],
          isError: true,
        };
      }
    },
  );

  return server;
}

// The handler is created once. It calls createServer() on every request.
const handler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: any, ctx: any) {
    return handler(request, env, ctx);
  },
};