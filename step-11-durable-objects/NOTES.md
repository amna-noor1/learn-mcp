Live MCP URL: https://learn-mcp-step-11.amna-noor.workers.dev/mcp

What I built

Step 11 is its own Worker, learn-mcp-step-11, copied from step 10. It still has the stateless /mcp handler (createMcpHandler), sign-in, the company picker, widgets, skills, and the playbook tools. New work is a UserState Durable Object, one per signed-in user, with a draft order and a write counter. The tools are add_to_draft, view_draft, clear_draft, and submit_draft. submit_draft saves the order in Neon with the same order logic as create_order, then clears the draft lines. Write tools stop after 20 calls in a minute. An alarm clears a draft that has not changed for 24 hours.

This is not the old McpAgent pattern. McpAgent put one Durable Object behind each MCP session, so the session itself was the object. Here the handler stays stateless and keeps no session. The object is named for the signed-in company and user (org:<orgId>:user:<userId>), from the verified token and the membership row, never from a tool argument. Two people with the same user id in different companies get two objects.

When no requests arrive, Cloudflare can drop the object from memory. Its SQLite storage stays. If an alarm is set, that alarm still runs. After the alarm deletes itself, nothing wakes the object just to check again.

How to run, test, and deploy

From step-11-durable-objects: npm install, npm test, npm run typecheck, npm run eval:retrieval, npm run deploy. Local secrets stay in .dev.vars, which is git-ignored. .dev.vars.example has fake placeholders only.

Design and security

The object name is built only with tenantObjectName. Business SQL still goes through forTenant and includes org_id. The class is exported from src/index.ts. wrangler.jsonc binds USER_STATE and the migration uses new_sqlite_classes.

submit_draft reserves the next order id on the draft before the insert. The insert is on conflict (org_id, order_id) do nothing. The draft lines are cleared only after the order is saved, and the saved order id stays on the object for up to 24 hours so a retry returns that order instead of creating a second one. Then the alarm deletes that record and does not set another alarm.

The rate limit is checked at the start of add_to_draft, clear_draft, submit_draft, create_order, and update_company_playbook. The count is updated inside one storage transaction, so simultaneous calls cannot all read the same number. The error is: "The write limit is reached. You can try again in N seconds. Retrying sooner will not work." view_draft is read-only and does not use a slot. Tool results include the same facts in text and in structuredContent. Hostile text is stored and returned as text.

A fresh draft sets an alarm for 24 hours after its last change. A stale draft with lines is deleted and the alarm is not set again. An empty object deletes its alarm instead of scheduling forever.

Resources

Neon branch step-11 was created from step-10 on the shared project super-morning-30489466 and the dedicated project snowy-shape-78059523. Shared Hyperdrive learn-mcp-step-11 is b59cf52fde8a483386b92ac8ea463521, with caching off. D1 is learn-mcp-step-11-auth (5bce2029-c7be-4596-ad2a-847534530b2e). KV is learn-mcp-step-11-settings (04cb6e5a6c82407796cb6528702e160b). BETTER_AUTH_SECRET was set once for this Worker. Users, accounts, organizations, and memberships were copied from step 10. Sessions, tokens, consents, and jwks were not copied.

The account already had 10 Hyperdrive configs, which is the free-plan limit, so learn-mcp-step-11-enterprise was not created. I did not attach step 10's Hyperdrive. On the live Worker a dedicated company fails closed with "This company's database is not available." Shared companies use the step-11 branch.

No shared company had zero orders. The branch copy already had the demo sales. I checked every shared company: 19 orders, 59 units, PKR 158,150. Those companies are Shared Traders, seven companies named "My company", debug-a-5832a3, and debug-b-5832a3. I wrote each of their playbooks again. Dedicated Traders was left alone.

Tests and what they prove

npm test: 9 files, 37 tests, all passed. That run included the retrieval eval (found-in-top-3 and abstention at the baseline, product codes 3/3). npm run typecheck passed after that.

The new tests show: the same user id in two companies gets two object names; a draft is still there on a later call; a failed clear after a successful insert does not create a second order on retry; 25 simultaneous write checks allow exactly 20; the limit error names the wait and says retrying sooner will not work; the alarm deletes a 25-hour-old draft and does not keep an alarm when there is no draft; the string <img src=x onerror=alert(1)> stays text; a member can use the draft tools only for their own company. Each of those tests uses its own user. The older isolation, search, membership, widget, and protocol tests still passed.

Curl on the deployed Worker: GET /mcp 401, POST /mcp 401. Both /.well-known/oauth-protected-resource and /.well-known/oauth-protected-resource/mcp returned 200 and only https://learn-mcp-step-11.amna-noor.workers.dev URLs. The authorization-server document also returned 200 and only that host.

Live testing in Claude and ChatGPT

On 12 December 2026 I connected this server in Claude and in ChatGPT with one signed-in account and sent the prompts one message at a time.

In Claude:

"Add 2 Notebook A5 for Ayesha Khan, order date 2026-12-12, to my draft. Do not submit." The draft got one line and was not submitted.
"Add 1 Gel Pen Set to the same draft and show the draft." The draft showed Notebook A5 x 2 and Gel Pen Set x 1.
"Submit the draft." It was saved as order 1020 (total 1,200 PKR) and the draft was cleared.
"Call clear_draft 30 times as fast as you can..." Calls 1 to 15 returned an empty cleared draft. Call 16 returned "The write limit is reached. You can try again in 11 seconds. Retrying sooner will not work." Claude said it made the calls one after another, not at the same moment.

In ChatGPT I ran the same prompts. What it returned is in the screenshots.

Screenshots in this folder: claude.png to claude-4.png and chatgpt.png to chatgpt-6.png.

The limit is 20 a minute, but it appeared on call 16. Earlier write calls (the two adds and the submit) were in the same minute, but I did not work out the exact count from the live run. The proof that exactly 20 simultaneous calls pass is the unit test, not this live test.

What I did not do
I did not call the live URL with truly simultaneous calls. The live rate-limit test ran one call after another.
I did not test a second company or Dedicated Traders live. Dedicated Traders cannot use this live Worker because the enterprise Hyperdrive was not created.
I did not open the Cloudflare dashboard.
I did not watch a real 24-hour alarm fire. The alarm is covered by a test.
I did not work out why the limit appeared on call 16 and not call 18.
Reflection

I learned that the MCP handler can stay stateless while one Durable Object holds a user's draft and write count. The hard part was the Hyperdrive limit of 10, so the dedicated database is not connected on the live Worker, and I could not fully explain the live call count. Next I will free one Hyperdrive slot, connect the enterprise config, and read how the one-minute window is counted.
