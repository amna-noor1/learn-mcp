Live MCP URL: https://learn-mcp-step-02.amna-noor.workers.dev/mcp

# Step 02 Notes

## What I built
A notes toolset on Cloudflare Workers with four tools: list_notes, get_note, create_note and delete_note. The notes are stored in Workers KV (binding NOTES), not in the Worker's memory, because many copies of the Worker can answer requests. Each tool has a clear description, a precise Zod input schema, structured output plus a short text summary, and annotations: the read tools are readOnlyHint and delete_note is destructiveHint. Errors say what went wrong and how to fix it, for example "call list_notes to see the ids that exist".

## How to run, test and deploy
- Install: npm install
- Create the KV namespace: npx wrangler kv namespace create NOTES, then put its id in wrangler.jsonc
- Run locally: npm run dev
- Deploy: npm run deploy
- Test: add the URL as a custom connector in Claude and ask it, in plain words, to save, list, read and delete a note.

## Screenshots
claude.png, claude2.png and claude3.png show Claude choosing the right notes tool without me naming it.

## Reflection
- What I learned: I learned that the model picks tools only from their names, descriptions and schemas, so good descriptions matter. I also learned that data must live in KV, not in memory.
- What was hard and how I got past it: Copying step 1 into step 2 and creating the KV namespace was new for me. I followed the commands one by one and checked the deploy output to see that the NOTES binding was connected.
- What I will learn next on my own: I will learn about resources and prompts in step 3, and then sign-in with companies in step 4.