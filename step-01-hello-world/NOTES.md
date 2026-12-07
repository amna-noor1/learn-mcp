Live MCP URL: https://learn-mcp-step-01.amna-noor.workers.dev/mcp

# Step 01 Notes

## What I built
A remote MCP server on Cloudflare Workers with two tools: greet (says hello to a name) and get_time (current time in any timezone). It uses createMcpHandler with MCP SDK v2. A new server is built for every request, so nothing is kept in memory between requests.

## How to run, test and deploy
- Install: npm install
- Run locally: npm run dev (server at http://127.0.0.1:8787/mcp)
- Deploy: npx wrangler login, then npm run deploy
- Test: add the URL as a custom connector in Claude and ask it to use greet and get_time.

## Reflection
- What I learned: I learned what an MCP server is and how Claude can call my own tools. I built greet and get_time, deployed them on Cloudflare Workers, and connected them to Claude as a custom connector.
- What was hard and how I got past it: The wrangler login timed out the first time because I did not press Allow in time. I ran the login again, approved it quickly, and then the deploy worked.
- What I will learn next on my own: I will learn how to design better tools with clear descriptions, and how to add sign-in and companies in the next steps.