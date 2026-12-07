import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

type Note = { id: string; title: string; body: string; createdAt: string };

const PREFIX = "note:";

function ok(text: string, structured: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text }], structuredContent: structured };
}

function fail(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

// A fresh server is built for every request. Notes live in KV, never in memory.
function createServer() {
  const kv = (env as any).NOTES as KVNamespace;
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });

  server.registerTool(
    "list_notes",
    {
      description:
        "List the saved account notes as short summaries (id, title, date). Use it when the user asks what notes exist or wants to find a note. Use get_note to read one in full.",
      inputSchema: {
        cursor: z.string().optional().describe("Cursor from a previous list_notes result, to get the next page"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ cursor }) => {
      const page = await kv.list({ prefix: PREFIX, limit: 20, cursor });
      const notes = [];
      for (const key of page.keys) {
        const raw = await kv.get(key.name);
        if (!raw) continue;
        const n = JSON.parse(raw) as Note;
        notes.push({ id: n.id, title: n.title, createdAt: n.createdAt });
      }
      const nextCursor = page.list_complete ? null : (page as any).cursor ?? null;
      return ok(
        notes.length === 0
          ? "There are no notes yet."
          : `Found ${notes.length} note(s): ` + notes.map((n) => `${n.id} "${n.title}"`).join(", "),
        { notes, nextCursor },
      );
    },
  );

  server.registerTool(
    "get_note",
    {
      description:
        "Read the full text of one saved note by its id. Use it after list_notes, or when the user names a note id.",
      inputSchema: {
        id: z.string().min(1).describe("The note id, for example 'a1b2c3d4'"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const raw = await kv.get(PREFIX + id);
      if (!raw) return fail(`No note has the id "${id}". Call list_notes to see the ids that exist.`);
      const note = JSON.parse(raw) as Note;
      return ok(`${note.title}: ${note.body}`, { note });
    },
  );

  server.registerTool(
    "create_note",
    {
      description:
        "Save a new account note, for example a call with a customer. Use it when the user asks to write down, save or remember something about a customer.",
      inputSchema: {
        title: z.string().min(1).max(100).describe("Short title, for example 'Call with Ali at Karachi Foods'"),
        body: z.string().min(1).max(2000).describe("The note text"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ title, body }) => {
      const note: Note = {
        id: crypto.randomUUID().slice(0, 8),
        title,
        body,
        createdAt: new Date().toISOString(),
      };
      await kv.put(PREFIX + note.id, JSON.stringify(note));
      return ok(`Saved note ${note.id}: "${note.title}".`, { note });
    },
  );

  server.registerTool(
    "delete_note",
    {
      description:
        "Permanently delete one saved note by its id. Use it only when the user clearly asks to delete or remove a note. This cannot be undone.",
      inputSchema: {
        id: z.string().min(1).describe("The id of the note to delete"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ id }) => {
      const raw = await kv.get(PREFIX + id);
      if (!raw) return fail(`No note has the id "${id}", so nothing was deleted. Call list_notes to see the ids that exist.`);
      await kv.delete(PREFIX + id);
      return ok(`Deleted note ${id}.`, { deletedId: id });
    },
  );

  return server;
}

const handler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: any, ctx: any) {
    return handler(request, env, ctx);
  },
};