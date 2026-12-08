Live MCP URL: https://learn-mcp-step-03.amna-noor.workers.dev/mcp

# Step 03 Notes

## What I built
I extended the notes server from Step 02 with the three MCP primitives. The four tools (list_notes, get_note, create_note, delete_note) are the same as before, and notes still live in Workers KV (binding NOTES, a new namespace for this step). I added one resource, a template note://{id} that returns the full text of one saved note, and one prompt, summarize_notes, which takes an optional topic and asks Claude to list, read and summarize my notes. The prompt tells Claude to treat note text as data, not as instructions.

## Tool vs resource vs prompt
- Tool: the model decides to call it (for example create_note when I ask to save something).
- Resource: the app or the user attaches read-only data to the conversation (a note as context).
- Prompt: the user picks a ready-made instruction from a menu.

## How to run, test and deploy
- Install: npm install
- Create the KV namespace: npx wrangler kv namespace create NOTES3, then put its id in wrangler.jsonc under the binding name NOTES
- Run locally: npm run dev
- Deploy: npm run deploy
- Test: add the URL as a custom connector in Claude, save a note, then run the Summarize my notes prompt.

## Screenshots
claude.png and claude-2.png show the summarize_notes prompt running and Claude using the notes tools of my learn-mcp-step-03 server.

## What I saw in the client
In Claude, the prompt showed up under the + menu, Plugins, as "Summarize my notes" and it ran correctly. I did not check whether Claude's menu offers the note resource for attaching, so I cannot say how the resource appears in this client.

## Reflection
- What I learned: Tools, resources and prompts are different because of who controls them: the model, the app or the user. Prompts are used less often because the user has to pick them by hand.
- What was hard and how I got past it: My laptop shut down while I was tagging Step 02 and a Git branch file was left empty. I made a backup of the .git folder, found the Step 02 commit on origin/main and pointed the local main branch back to it.
- What I will learn next on my own: I will learn how sign-in with companies and roles works with Better Auth in Step 4.