Live MCP URL: https://learn-mcp-step-09.amna-noor.workers.dev/mcp

## What was built

Three React widgets for Stockroom, each one self-contained HTML file, registered as a `ui://` resource. The host is the standard `@modelcontextprotocol/ext-apps` API. There is no `window.openai` and no client-specific call.

- `list_orders` opens `ui://stockroom/orders-table.html` (OrdersTable). The description says to use it for a list of orders, not a chart and not a new order. `readOnlyHint` is true. The page shows at most 20 rows. The same rows are in the text.
- `get_sales_summary` opens `ui://stockroom/sales-chart.html` (SalesChart). The description says to use it for totals or a chart. `readOnlyHint` is true. The chart is CSS bars, at most 12. The same totals are in the text.
- `create_order` opens `ui://stockroom/order-form.html` (OrderForm). A call with no customer and no items does not insert a row. It returns this company's products so the form can open. The form calls `list_products` and then `create_order` through `app.callServerTool`. It does not send a company id.
- `list_products` stays a normal tool with no widget, so the form can pick a product. `readOnlyHint` is true.

Customer names and product names are React text. The widgets do not use `innerHTML`. They follow the host light and dark theme and show loading and error states.

`npm run build:widgets` bundles the three pages with esbuild and writes `src/generated/widget-html.ts`. `npm test` and `npm run deploy` run that build first.

## How to run, test, and deploy

From this folder:

- `npm test` builds the widgets, then runs the org-filter, tool-input, and db-script checks, then Vitest.
- `npm run eval:retrieval` runs the same retrieval question set as step 08.
- `npm run typecheck` is `tsc --noEmit`.
- `npm run dev` for a local Worker. `npm run deploy` builds the widgets, then publishes `learn-mcp-step-09` only.

On 12 December 2026, `npm test` exited 0: 8 files, 28 tests. `npm run eval:retrieval` exited 0 with the test embedder: found-in-top-3 = 1, abstention = 1, answerable-returned = 1. `npx tsc --noEmit` exited 0. `npm run deploy` uploaded version `974366eb-47ca-4a7d-bef7-7436d780930b`. Gzip size was 1840.99 KiB. Curl with no token: GET `/mcp` 401, POST `/mcp` 401. Both `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` returned 200 and name only `https://learn-mcp-step-09.amna-noor.workers.dev`.

## Design and security

The company still comes from the verified token. `buildRequestTenant` re-reads membership and role on every request, including a tool call that starts inside a widget. No tool, and no widget, takes a company id or SQL. Sales queries keep `org_id = $1` and run inside `forTenant`. `create_order` rejects an extra `org_id` because the schema is strict, checks the role, and looks up the customer only in the signed-in company.

This step has its own Worker, D1 database `learn-mcp-step-09-auth`, KV namespace, and Hyperdrive configs. The Neon branch is `step-09`, created from `step-08`, so step 08's data was not changed. `BETTER_AUTH_SECRET` was set once for this Worker. Users, accounts, organizations, and memberships were copied from step 08's auth database. Sessions, tokens, consents, and the jwks signing keys were not copied.

## Tests and what they prove

The protocol test checks that `list_orders`, `get_sales_summary`, and `create_order` point at their `ui://` resources, that those resources are HTML with the MCP Apps mime type, and that list and summary results include text and structured data. A `create_order` call that names the other company's customer returns "Customer was not found" and does not insert there. A customer name of `<img src=x onerror=alert(1)>` comes back as text. The widget test renders that name with React and checks the markup has no `<img` tag. It also checks the widget source for `innerHTML`, `dangerouslySetInnerHTML`, and `window.openai`. The retrieval eval is unchanged and passed on the test embedder.

## Live testing in Claude and ChatGPT

On 12 December 2026 I connected this server in Claude and in ChatGPT with one signed-in account. I typed the same three prompts in both:

1. "Show my company's orders in a table." The orders came back newest first, 10 on the first page, for example order 1017 (Hina Raza, PKR 7,000).
2. "Show a chart of sales by product." The summary matched the database: 19 orders, 59 units, PKR 158,150. Office Chair earns the most (PKR 92,500) and Notebook A5 sells the most units (21).
3. "I want to create an order." The order form opened and nothing was created until submit.

Screenshots in this folder: claude.png to claude-4.png and chatgpt.png to chatgpt-8.png. They show the widgets in the chat in Claude and in ChatGPT.

The first connection landed on a company with no orders, so the table and the chart were empty. The cause was the data, not the widgets: the account's company had no demo rows. I seeded the demo data for that company and for the other empty shared companies, and the same prompts then returned the 19 orders.

## What I did not do

- I tested with one signed-in account and one company ("My company"). That account has only one company, so the company picker did not appear. The picker is covered by the step 08 test, and I did not see it live in this step.
- I did not test a second user or a second company live. Company isolation is covered by the automated tests.
- I did not run a live Workers AI embed or EXPLAIN on the `step-09` branch. The eval I ran used the test embedder.
- I did not test error states in the widgets live (for example a failed `create_order`).
- This step is not a milestone step, so I did not record a defence video.
- The Worker is 1840.99 KiB gzip, so many more widgets could reach the Worker size limit.

## Reflection

- I learned that each widget is one HTML file the tool points at, and that the form must call the tool again so the server can check the company and the role.
- It was hard that the first connection showed empty widgets. I found the connection was using a company with no data, and I got past it by seeding the demo data for that company.
- I will learn next how to compose a screen from approved parts in step 19.