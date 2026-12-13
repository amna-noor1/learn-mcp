Live MCP URL: https://learn-mcp-step-13.amna-noor.workers.dev/mcp

## What I built

Step 13 is the Worker `learn-mcp-step-13`, copied from step 12. Sign-in, widgets, skills, playbooks, the UserState Durable Object (20 writes a minute), and the bulk-import queues are still there.

New work is the `GenerateSalesReport` Workflow, Cloudflare name `learn-mcp-step-13-generate-sales-report`:

- `start_sales_report` checks the write rate limit, inserts a `sales.reports` row for the signed-in company, creates a Workflow instance with the tenant envelope and the year, and returns the run id immediately.
- Named steps: `read_orders` (a year of orders, 100 orders a page), `compute_totals` (month, product, and customer, capped at 8 each), `save_report` (upsert on company plus run id), `wait_for_approval` (`step.waitForEvent`, type `report-approval`, timeout 2 days), `publish`.
- `get_report_status` reads only this company's row. Another company's run id is "not found". A failed instance returns the current step, a short reason, and "Start a new report". A finished run returns a short summary, not raw pages.
- `approve_report` is only for an admin or owner of this company. It sends the approval event. The publish step then re-checks in D1 that the approver is still an admin and the starter is still a member. If either check fails, the row becomes `refused` and `published_at` stays empty.

## How to run, test, and deploy

From `step-13-cloudflare-workflows`: `npm install`, `npm test`, `npm run typecheck`, `npm run eval:retrieval`, `npm run deploy`. Local secrets are in the git-ignored `.dev.vars` (see `.dev.vars.example`). This step's auth secret is new. It is not step 12's secret.

Neon migrations: `npm run migrate` with `DATABASE_URL` set. `0011_reports.sql` is already applied on the local step 12 branches and on the live step 11 database.

## Design and security

The company and user come from the verified token. The Workflow params are that tenant envelope plus the year. Tool inputs are only `year` or `run_id`.

Every Neon call in the report steps goes through `routeTenant` and `forTenant`. `sales.reports` has forced row-level security. The save is an upsert on `(org_id, run_id)`, so a retried step updates the same row.

`start_sales_report` and `approve_report` use the same 20-writes-per-minute Durable Object limit as the other write tools. `get_report_status` does not.

While the instance waits for approval it is hibernating. It does not use CPU until the event arrives or the two-day timeout fires. On timeout the status is `timed_out` and the report is not published.

## Resources

- Worker `learn-mcp-step-13` at https://learn-mcp-step-13.amna-noor.workers.dev
- D1 `learn-mcp-step-13-auth` (`aafef524-8588-4766-b9c8-c30b33565296`). Identity copied from step 12: 20 users, 11 organizations, 13 members. Sessions, jwks, and consents are 0.
- KV `acde91773ff542e783427f826e7cc2cf`
- Queues `learn-mcp-step-13-order-imports` (consumer batch 5, max retries 3, dead-letter `learn-mcp-step-13-order-imports-dlq`) and the dead-letter queue (consumer batch 10). Both consumers are the `learn-mcp-step-13` Worker. Confirmed with `wrangler queues info` and `wrangler queues consumer list`.
- Workflow `learn-mcp-step-13-generate-sales-report`, class `GenerateSalesReport`, binding `SALES_REPORT`. Confirmed with `wrangler workflows list` and the deploy log.
- Hyperdrive reused: `learn-mcp-step-11` (`b59cf52fde8a483386b92ac8ea463521`).

## Tests and what they prove

`npm test`: 11 files, 54 tests passed (includes the new report tests and the retrieval eval). `npm run typecheck` passed. `npm run eval:retrieval` passed on its own as well.

`test/tenancy/reports.test.ts` proves:

- A failed `save_report` is retried, `read_orders` is not run again, and there is still one report row.
- Orders are read in pages (page size 1 in that test, three pages).
- Another company cannot read status or approve, and the Workflow binding is not called.
- A member who is not an admin cannot approve.
- If the approver is demoted after the approval event and before publish, the status is `refused` and `published_at` is null.
- A timeout ends as `timed_out` and is not published.
- A finished status stays under 2,500 characters and does not include raw pages. A failed instance names the step, hides the database URL, and says to start a new report.
- `start_sales_report` returns a run id while the row is still `queued`, and the write rate limit blocks another start.

Curl on the deployed Worker: GET `/mcp` 401, POST `/mcp` 401. `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` return 200. The only `workers.dev` host in either document is `learn-mcp-step-13.amna-noor.workers.dev`.

I did not complete a live OAuth sign-in, and I did not call `start_sales_report` from Claude or ChatGPT. Those still have to be done by hand.

## Known limitations

The Cloudflare account has 10 Hyperdrive configs. Creating `learn-mcp-step-13` failed with "This account has reached its limit for how many Hyperdrives it can have (10)". This Worker reuses `learn-mcp-step-11` (`b59cf52fde8a483386b92ac8ea463521`), which still points at Neon branch `step-11`. No existing Cloudflare resource was deleted. Dedicated companies still fail closed on the live Worker because there is no enterprise Hyperdrive binding.

Local `.dev.vars` points at the step 12 Neon branches, not a new `step-13` branch.

## Looking ahead

Step 14 puts the MCP Tasks extension on this same Workflow, so the model can start the report and check it with the standard task tools instead of only the custom status tool.

## Sample prompts

Paste these after the connector is connected. Use a year that has orders, such as 2026.

Start a report:

```text
Use start_sales_report for 2026. Reply with the run id only, then stop. Do not wait for the report to finish.
```

Check until it is waiting, then until it is finished:

```text
Call get_report_status with run id <paste the run id>. If it is still running, call it again. Tell me the current step. When it is waiting for approval, stop and say so. After I approve it, call get_report_status again until the status is published, refused, or timed_out, and give me only the short summary.
```

Approve (signed in as an admin or owner of the same company):

```text
Use approve_report on run id <paste the run id>. Then call get_report_status and tell me whether it was published.
```

Non-admin, same company (connect as a member who is not an admin):

```text
Use approve_report on run id <paste the run id>. If it is refused, quote the tool's reason. Do not try another tool to publish it.
```

Wrong run id (a real id from another company, or any UUID you did not start):

```text
Call get_report_status with run id 00000000-0000-4000-8000-000000000000. Tell me the exact result. Do not guess the report.
```

## Where to watch Workflow runs

In the Cloudflare dashboard open **Workers & Pages**, then **learn-mcp-step-13**, then **Workflows**, then **learn-mcp-step-13-generate-sales-report**. Each instance is the run id. A waiting instance stays on `wait_for_approval` until an admin approves it or two days pass. You can also open **Compute (Workers)** → **Workflows** and filter by that name.

## How to test that a failed step is retried

The automated proof is `test/tenancy/reports.test.ts`: the first `save_report` throws after the upsert, the engine runs that step again, `read_orders` stays at one attempt, and the table still has one row.

To see a retry in the dashboard, add `throw new Error("retry me");` as the first line of the `read_orders` step callback in `src/report-job.ts`, deploy, start a report, and open the instance. The step should show more than one attempt. Remove the throw and deploy again when you are done. I did not leave that throw in the code, and I did not run this dashboard check myself.

## Practice

(Add your one-line answers here before you open the README answers.)

## Reflection

(Add your three lines here: what you learned, what was hard and how you got past it, and what you will learn next on your own.)
