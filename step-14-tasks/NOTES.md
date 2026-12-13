Live MCP URL: https://learn-mcp-step-14.amna-noor.workers.dev/mcp

What I built

Step 14 is the Worker `learn-mcp-step-14`, copied from step 13. Sign-in, widgets, skills, playbooks, the UserState Durable Object (20 writes a minute), bulk import, the dead-letter queue, and the sales-report Workflow are still there.

`generate_sales_report` starts that same Workflow and returns at once. If the request declares `io.modelcontextprotocol/tasks`, the response is a `CreateTaskResult` (`resultType: "task"`). The task id is the Workflow instance id. `tasks/get` reads the Workflow instance and the `sales.reports` row. It does not keep task state in Worker memory. `tasks/update` sends the confirmation or approval event. `tasks/cancel` sets the row to `cancelled` and terminates the instance. A later publish step will not publish a cancelled row.

State mapping: Workflow `running` (and a non-terminal row) is `working`. Waiting for the large-report confirmation or for approval is `input_required`, with an elicitation form. A published row is `completed`, and the result is the short summary (at most 8 rows per breakdown). `errored`, `refused`, and `timed_out` are `failed`, with a short reason and the database URL redacted. `terminated` or a cancelled row is `cancelled`.

A span of more than 12 months (for example 18) is stored as `awaiting_confirmation` and the Workflow waits on `step.waitForEvent` (`report-span-confirm`). `tasks/update` accepts the answer only from the same company and the same user who started the task, and only if that user is still a member when the answer arrives. If the membership is gone, the task is cancelled, the instance is terminated, and the event is not sent. Progress on the row is updated at each Workflow step (queued 0, confirmation 10, confirmed 20, read 35, totals 60, saved 85, published 100).

`start_sales_report`, `get_report_status`, and `approve_report` are unchanged as the fallback. A client that does not send the Tasks capability gets a normal tool result from `generate_sales_report`, not a task handle. The TaskStatus widget is registered on that tool. It renders progress and the summary as text. The source does not use `innerHTML` or `dangerouslySetInnerHTML`.

How to run, test, and deploy

From `step-14-tasks`: `npm install`, `npm test`, `npm run typecheck`, `npm run eval:retrieval`, `npm run deploy`. Local secrets are in the git-ignored `.dev.vars` (see `.dev.vars.example`). This step's auth secret is new. It is not step 13's secret.

Neon migration `db/migrations/0012_report_tasks.sql` adds `months` and `progress`, and allows `awaiting_confirmation` and `cancelled`. It was applied on the local shared and dedicated databases, and on the live Neon `step-11` shared and dedicated branches. It is idempotent (`add column if not exists`, drop and recreate the status check).

Design and security

The company and user come from the verified token. Workflow params are the tenant envelope plus year and months. Tool inputs are only `year` and optional `months`, or a task id the client already holds. No tool takes a company or user id.

`tasks/get`, `tasks/update`, and `tasks/cancel` load the row with `forTenant` for the caller's company. Another company's task id returns the same JSON-RPC error as an unknown id: `Task was not found.` The Workflow binding is not called in that case. Neon writes in the Workflow still go through `routeTenant` and `forTenant`.

`generate_sales_report`, `tasks/update`, and `tasks/cancel` use the 20-writes-per-minute limit. `tasks/get` does not. Cancel and a refused confirmation set `published_at` to null. The publish update itself refuses a row that is already `cancelled`.

Resources

- Worker `learn-mcp-step-14` at https://learn-mcp-step-14.amna-noor.workers.dev
- D1: creating `learn-mcp-step-14-auth` failed. Wrangler returned "You have reached the maximum number of D1 databases for your account." This Worker binds the existing `learn-mcp-step-13-auth` (`aafef524-8588-4766-b9c8-c30b33565296`). Nothing was deleted. Sign-in data is therefore shared with step 13.
- KV `learn-mcp-step-14-settings` (`a91461d28a7049f3a41abaa0a0134dd3`), created for this step.
- Queues `learn-mcp-step-14-order-imports` (consumer `learn-mcp-step-14`, batch 5, max retries 3, dead-letter `learn-mcp-step-14-order-imports-dlq`) and the dead-letter queue (consumer `learn-mcp-step-14`, batch 10). Confirmed with `wrangler queues consumer list` after deploy.
- Workflow `learn-mcp-step-14-generate-sales-report`, class `GenerateSalesReport`, script `learn-mcp-step-14`. Confirmed with `wrangler workflows list` and the deploy log (`env.SALES_REPORT`).
- Hyperdrive reused: `learn-mcp-step-11` (`b59cf52fde8a483386b92ac8ea463521`), Neon branch `step-11`. The account is already at the 10-config limit, so no new Hyperdrive was created and none was deleted. Dedicated companies still fail closed on the live Worker because there is no enterprise Hyperdrive binding.

Tests and what they prove

`npm test`: 12 files, 62 tests passed. `npm run typecheck` passed. `npm run eval:retrieval` passed on its own (found-in-top-3 and abstention at the baseline).

`test/tenancy/reports.test.ts` still passes, so the step 13 start, status, approval, retry, timeout, and other-company refusal behaviour still holds.

`test/tenancy/tasks.test.ts` proves:

- Another company's task id gets the same answer as a missing id from `getTask`, `updateTask`, and `cancelTask`, and cancel does not terminate that id.
- Two separate env objects (two Worker copies) return the same `tasks/get` body for one id, read from the shared Workflow status and the database row.
- `errored` maps to `failed` with a reason, and the connection string is not in the payload. `terminated`, `timed_out`, `refused`, `published`, and both wait states map as specified.
- A completed result is under 2,500 characters and has no raw pages.
- Cancel terminates the Workflow instance. Running the Workflow afterwards leaves the row `cancelled` with `published_at` null.
- Removing the starter while the row is `awaiting_confirmation` makes `tasks/update` cancel the task, skip the event, and terminate the instance. The Workflow gate then cancels with the membership reason and does not publish.
- Cancel is blocked by the write rate limit.

`test/tenancy/widgets.test.tsx` renders a hostile product name and message in TaskStatus as escaped text (`&lt;img`), not as an element.

Curl on the deployed Worker, 13 December 2026: GET `/mcp` 401, POST `/mcp` 401. `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` return 200. The only `workers.dev` host in either document is `learn-mcp-step-14.amna-noor.workers.dev`.

The agent could not complete a live OAuth sign-in. I signed in by hand afterwards in Claude and ChatGPT and tested the deployed server (see Live testing).

Client support for Tasks

Checked 13 December 2026.

The Tasks extension is `io.modelcontextprotocol/tasks`. The current spec (https://tasks.extensions.modelcontextprotocol.io/specification/draft/tasks and https://modelcontextprotocol.io/extensions/tasks/overview) says the client declares support with an empty object under that extension id. The server may then return `CreateTaskResult` (`resultType: "task"`) instead of a normal tool result. The client polls with `tasks/get`, sends elicitation answers with `tasks/update` (`inputResponses`), and cancels with `tasks/cancel`. Status values are `working`, `input_required`, `completed`, `failed`, and `cancelled`. `input_required` carries `inputRequests`, including `elicitation/create` form requests. The server must not return a task handle to a client that did not declare the extension. This server follows that shape.

The extension client support matrix (https://modelcontextprotocol.io/extensions/client-matrix), read the same day, does not mark Tasks for Claude (web), Claude Desktop, Claude Code, or ChatGPT. Those cells are empty. The only Tasks mark on that page was Partial, on Microsoft Agent Framework, under frameworks. ChatGPT is marked Partial for Skills and Webhook for Events, not for Tasks. So this step's task methods are on the server, and the step 13 tools are the path those clients use until the matrix shows Tasks.

Live testing

I connected https://learn-mcp-step-14.amna-noor.workers.dev/mcp in both Claude and ChatGPT and ran the report flow by hand for 2026.

- start_sales_report returned a run id, get_report_status showed wait_for_approval, and after approve_report the report was published (45 orders, total revenue 203,750.00).
- generate_sales_report started a report and returned a run id in both clients. Neither client returned a task handle, which matches the support status above (Tasks is not marked for Claude or ChatGPT), so the step 13 tools worked as the fallback. I approved these reports too, and they were published with the same totals.
- A wrong run id (00000000-0000-4000-8000-000000000000) returned "Report was not found for this company." in both clients.
- In ChatGPT, get_report_status right after approval still showed awaiting_approval, and a second check a short time later showed published, because the publish step takes a few seconds.

Not tested by hand: cancelling a task, the 18-month confirmation (input_required) and the TaskStatus widget, because the clients did not use Tasks. These are covered by the automated tests only.

Screenshots in this folder: claude.png, claude-2.png, claude-3.png, claude-4.png, claude-5.png, chatgpt.png, chatgpt-2.png, chatgpt-3.png, chatgpt-4.png, chatgpt-5.png, chatgpt-6.png, chatgpt-7.png.

Test plan

Where to watch Workflow runs: in the Cloudflare dashboard open Workers & Pages, then `learn-mcp-step-14`, then Workflows, then `learn-mcp-step-14-generate-sales-report`. Each instance id is the task id. A waiting instance stays on `wait_for_span` or `wait_for_approval` until the event arrives, the task is cancelled, or two days pass. You can also open Compute (Workers), then Workflows, and filter by that name.

If the client supports Tasks, start a one-year report:

```text
Call generate_sales_report for year 2026 and 12 months. If you get a task handle, reply with the task id only and stop. Do not wait for the report in that call.
```

Watch it:

```text
Call tasks/get with task id <paste the task id>. Tell me the status, the status message, and the progress. If it is still working, call tasks/get again once. Stop when it asks for input or finishes.
```

Confirm a large report:

```text
Call generate_sales_report for year 2025 and 18 months. When the task is input_required, read the form message and tell me the number of months it states. Then accept the confirmation with tasks/update. Call tasks/get again and tell me the new status. Do not approve it yet.
```

Cancel:

```text
Call tasks/cancel with task id <paste a task id that is still running or waiting>. Then call tasks/get. Tell me the status and whether the message says the report was not published.
```

Finished report:

```text
Call tasks/get with task id <paste a completed task id>. Give me only the short summary: order count, revenue, and up to eight products. Do not ask for raw order pages.
```

Wrong task id:

```text
Call tasks/get with task id 00000000-0000-4000-8000-000000000000. Tell me the exact error. Do not guess that a report exists.
```

If Tasks is not supported, use the step 13 tools:

```text
Do not use tasks. Call start_sales_report for 2026. Reply with the run id. Then call get_report_status with that run id and tell me the current step. If it is waiting for approval, stop. An admin can call approve_report with the same run id, then get_report_status again, and should report only the short summary.
```

Known limitations

The account cannot take another D1 database or another Hyperdrive config. This Worker reuses step 13's auth database and step 11's Hyperdrive. No existing Cloudflare resource was deleted. A new settings KV, two new queues, and a new Workflow were created and are attached to this Worker.

The shared auth database has one JWKS row, created by step 13 on 12 December 2026. Its private key is encrypted with step 13's auth secret. Step 14 was first deployed with a new secret, so signing a token threw "Failed to decrypt private key" and Claude could not finish connecting. The Worker secret is now the same value as step 13. The JWKS row, the four sessions, and the OAuth clients were left in place. Nothing was deleted.

Local `.dev.vars` still points at the step 12 Neon branches. The live Worker reads the step 11 branch through the reused Hyperdrive. `0012_report_tasks.sql` is applied on both.

I tested the deployed server by hand in Claude and ChatGPT, but I did not watch a live Workflow instance in the dashboard. The automated tests use an in-memory Workflow binding, not Cloudflare's Workflow engine. The deploy log and `wrangler workflows list` show the binding is attached. They do not show a completed live run in the dashboard.

Clients that do not send the Tasks capability cannot answer the 18-month confirmation through `tasks/update`. They can still run a one-year report with `start_sales_report` and `get_report_status`. A large report left unconfirmed times out after two days and is not published.

Looking ahead

Step 15 adds the Events extension on this server, so a client can subscribe to changes instead of only polling `tasks/get` or `get_report_status`.

Practice

Practice: 1 B, 2 D, 3 B, 4 B, 5 B, 6 C, 7 D, 8 C, 9 D, 10 A

Reflection

I learned that the Tasks extension gives a standard way to track long work, and that a task can simply be the Cloudflare Workflow run behind it, so any copy of the Worker can answer for it and a company can never read another company's task.
The hard part was that Claude could not finish connecting the server, and I found out that steps 13 and 14 share one auth database whose signing key depends on the auth secret, so I used the same secret in step 14 and the connection worked.
Next I will learn how events work in step 15, and I will test Tasks again when Claude or ChatGPT start to support it.