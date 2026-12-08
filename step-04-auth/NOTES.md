Live MCP URL: https://learn-mcp-step-04.amna-noor.workers.dev/mcp
Defence video: https://youtu.be/FzyAYr21ayE

# Step 04 Notes

## What I built
The notes server from steps 2 and 3, now protected by sign-in. Better Auth is the OAuth server, with Cloudflare D1 as its database. Claude finds the sign-in through the discovery documents, registers itself, sends the user to my sign-in and consent pages, and then calls /mcp with an access token. /mcp rejects any request without a valid token (401).

Every user belongs to a company (Better Auth organization plugin). The first time a user calls the server, a personal company is created and the user becomes its owner. Notes stay in Workers KV, and every key is org:<orgId>:user:<userId>:note:<noteId>, so each user only sees their own notes. A new tool, list_company_members, is admin only and returns a 403-style error for members. The resource note://{id} and the summarize_notes prompt from step 3 are still there and are scoped to the same prefix.

## Tenant isolation decision
The company never comes from a tool argument. The user id comes from the verified access token (the sub claim). The server then looks up the company and the role in the member table in D1 on every request, and builds the KV key prefix from that. The model cannot choose or change the company. Test: a second account (different company) asked for its notes and got "There are no notes yet", while the first account's note was still there. A member also gets a 403 from list_company_members, because the role is checked inside the tool on every call, not just by hiding the tool.

## How to run, test and deploy
- Install: npm install
- Create D1 and KV: npx wrangler d1 create learn-mcp-step-04-auth, npx wrangler kv namespace create NOTES4, then put the ids in wrangler.jsonc
- Create the auth tables: npx auth generate --config src/auth.config.ts --output migrations/0001_auth.sql, then npx wrangler d1 execute learn-mcp-step-04-auth --remote --file=migrations/0001_auth.sql
- Secret: npx wrangler secret put BETTER_AUTH_SECRET (never committed)
- Deploy: npm run deploy
- Test: add the URL as a custom connector in Claude, sign up, allow, then ask for notes.

## Screenshots
claude.png and claude-2.png: first user saves and lists a note and sees the company. claude-3.png and claude-4.png: second user sees no notes and only their own company. claude-5.png: a member gets Forbidden from the admin tool.

## What I did not do (honest list)
- ChatGPT: not tested yet.
- Client identity: Claude registered itself with Dynamic Client Registration, which is the fallback the spec still allows. I did not build the safer Client ID Metadata Documents (CIMD), because Workers needs a custom safe fetcher for it. I installed the package but did not enable it.
- Company choice: a user has one personal company, and the server takes it from the database. It is not read from the token, so there is no company picker yet.
- For the demo, the sign-in page is forced every time a client connects (prompt=login). A real product would remember a signed-in user.
- No automated tests yet. I tested by hand with two accounts. I did not do the optional SSO part.
- No separate security review yet.

## Reflection
- What I learned: I learned how sign-in works for an MCP server: the server answers 401, Claude finds the login through the discovery documents, registers itself, the user signs in and allows access, and then Claude calls /mcp with an access token. I also learned that the company must come from the database using the user id in the verified token, never from anything the model sends, so one company can never read another company's notes.
- What was hard and how I got past it: The sign-in page did not appear for my second test user, because the browser was still logged in as the first user. I read the live logs with wrangler tail and saw that Claude sends prompt=consent, and the code I had skipped the login in that case. I changed the condition so the sign-in page is always forced, and the second user finally got "There are no notes yet".
- What I will learn next on my own: I will learn how to move the data into a real database in Step 5, and how to add a safer client identity (CIMD) and a company picker later.