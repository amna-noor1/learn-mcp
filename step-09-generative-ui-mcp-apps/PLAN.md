1. Copy step 08 (skip node_modules, .wrangler, NOTES, README, PLAN, png, .dev.vars) and rename the Worker to learn-mcp-step-09.
2. Own D1, KV, and Neon branch step-09 from step-08 on both projects, plus new Hyperdrive. Do not change step 08 data.
3. Copy users, orgs, and memberships into this D1 only. Leave sessions, tokens, consents, and jwks behind. New BETTER_AUTH_SECRET once.
4. React widgets, one self-contained HTML file each, served as ui:// resources. deploy builds them first.
5. OrdersTable on list_orders, SalesChart on get_sales_summary, OrderForm calls create_order through the host. Keep list_products.
6. Text plus structuredContent on every result. Descriptions tell the model which screen to open. No org id from the widget.
7. Tests: resource link, text and data, cross-company create_order refused, hostile name stays text. Then typecheck and the retrieval eval.
8. Deploy learn-mcp-step-09 only. Curl: /mcp is 401, both well-known documents are 200 and name only this URL.
9. NOTES.md with the live URL, what was built, what was not done, and a three-line reflection. .dev.vars.example has fake values only.
10. Search tracked files for connection strings and tokens before stopping. No commit, tag, or push.
