# Tenancy decision

Stockroom serves many distributor companies from one MCP server. This note records which isolation model we use, where company data is touched, and what the tests proved.

## Comparison

| | Shared schema with row-level security | Schema per tenant | Database per tenant |
| --- | --- | --- | --- |
| Isolation | Every business table has a policy on `app.tenant_id`. A connector role without `BYPASSRLS` cannot read another company's rows, even if a query forgets its `WHERE`. | Each company gets its own Postgres schema. A search path mistake can still land in the wrong schema. | Each company gets its own database. A wrong connection string is the main way to mix data. |
| Cost | One Neon database and one Hyperdrive config for every shared company. | One database, many schemas. Still one noisy neighbour for CPU and storage. | A database and a Hyperdrive config per company. Fine for a few enterprise accounts, expensive for every small shop. |
| Migrations | One numbered list, applied once. | The same list, applied to every schema. Easy to miss one. | The same numbered list, applied to every database. `npm run migrate:all` does that. |
| Noisy neighbours | One company can load the shared database. Row-level security does not split CPU. | Same shared database. | The enterprise database has its own compute. |
| Backups | One backup covers every shared company. Restoring one company means extracting its rows. | One backup, then extract one schema. | The enterprise database is backed up and restored on its own. |
| Compliance | Strong enough for the shared tier when the policy is forced and the connector cannot bypass it. | Weaker operationally: the application must pick the schema. | Strongest boundary. Suits a company that requires its own database. |

## Decision

Most companies stay on the shared Neon database. Tables live in `sales` (and `staging` for the design comparison). Row-level security is enabled and forced. Each request sets `app.tenant_id` for that transaction only, with `set_config(..., true)`, then commits. The Worker connects as `stockroom_app`, which is not a superuser and does not have `BYPASSRLS`.

An enterprise company gets its own Neon database and its own Hyperdrive binding, `HYPERDRIVE_ENTERPRISE`, with query caching off. The registry is `public.tenants` on the shared database (`org_id`, `tier`, `binding_name`). No row means the shared tier. A dedicated row must name `HYPERDRIVE_ENTERPRISE` and a connection string that is present and different from the shared one. If that binding is missing or points at the same database, the request fails with "This company's database is not available." It is not sent to the shared database instead.

Tools never see the tier. They receive a connection string chosen by the router.

## Where company data is touched

The company id and user id come from the access token's session (`sid` plus `sub`). Membership and role are read again from D1 on every request. No tool, resource, or prompt argument accepts `org_id` or `user_id`.

| Place | How the company is applied |
| --- | --- |
| Sales tools (`describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `list_products`, `create_order`) | `forTenant` on the routed connection, and `org_id = $n` in the SQL. |
| `search_sales_policy`, `find_products` | Same transaction. The question is embedded here, then the query filters on `org_id` and measures cosine distance. A tool argument never supplies a company id. |
| `add_policy_document` | Owner or admin only. One transaction replaces that document and its passages. The insert selects the company already on the transaction. |
| `get_company_settings`, `update_company_settings` | Same transaction and RLS on `sales.company_settings`. The KV cache key is `tenantKey(ctx, "settings")`, which is `org:<orgId>:settings`. Update deletes that key. |
| `list_my_companies` | Lists memberships for the signed-in user only. The response has name, role, tier, and whether it is the current connection. It does not include company ids, and it does not change the token's company. |
| `invite_member`, `remove_member`, `close_company` | D1 writes for the company already on the session. Admin or owner for invite and remove. Owner, plus the exact company name, for close. |
| Resources `stockroom://orders/{orderId}`, `stockroom://notes/{noteId}`, `stockroom://settings` | The id in the URI is an order or note id, not a company id. The read uses the tenant context. Cache scope is private. |
| Prompt `company_brief` | Static instructions. It does not contain a company id. |
| KV | Only `tenantKey`. A bare key such as `settings` is never read for company data. |
| Logs | Tool failures log the tool name. They do not log the database error text, so a company id in a database message is not written out. |
| Queues and the sales-report Workflow | Every import message and every Workflow params object carries `TenantEnvelope` (`orgId`, `userId`, `requestId`). The import consumer and the publish step call `memberRole` again before they write. A report run id from another company is not found. |
| Durable Object names | `tenantObjectName` builds `org:<orgId>:user:<userId>`. `UserState` is one SQLite object per signed-in user. Tools never pass a company or user id into the name. |

## Invitations

The server does not send email. `invite_member` stores a pending invitation. The person accepts on `/accept-invite` while signed in. Acceptance works only when that account's email matches the invitation. New accounts are marked email-verified at creation because there is no mailer. A different email still cannot accept.

## Single sign-on

Step 4 signs people in with email and password and puts them in an organization. This step can also link one company's OIDC provider to that organization. The owner opens `/company-sso` in the browser and submits the issuer, domain, client id, and client secret. The secret is stored in the auth database. No MCP tool accepts it.

Staff who sign in with that provider id join that company as members. If a person belongs to two companies, the token still speaks for the one company chosen when they connected. `list_my_companies` tells them to disconnect and connect again to pick the other. A tool cannot switch it. The company picker only fills a session that does not have a company yet, so a second connect does not rewrite the first token's company.

## Test results

Command: `npm test` in this folder on 12 December 2026. Exit code 0. 11 files, 54 tests. `npm run typecheck` and `npm run eval:retrieval` also exited 0.

The isolation file covers a shared company and a dedicated company:

- The enterprise company is routed to the dedicated connection. The same string as the shared database, or a missing enterprise binding, throws and does not run business SQL on the shared database.
- Company A cannot read company B's order by guessing the order id or `stockroom://orders/9001`. Company B's order is the row on the dedicated database, not the decoy row left on the shared database.
- `select org_id, order_id from sales.orders` with no company `WHERE`, inside `forTenant`, returns only the current company's rows while row-level security is on.
- The same query against a fixture where row-level security is turned off returns the other company's row. `assertNoForeignRows` throws `cross-tenant rows returned`. That fixture lives under `test/tenancy/leak-check.ts`, not in `src/`.
- A KV value stored at `org:<other>:settings` or `org:<other>:note:hello`, and a value stored at the bare key `settings`, is not returned for this company.
- A removed member's token fails on the next resolve. A demoted admin is refused by `update_company_settings` before any write. Choosing a company the user does not belong to fails, and choosing again on a session that already has a company fails.
- Every company-tool schema rejects `org_id`, `user_id`, `organizationId`, and `companyId`.

`test/tenancy/protocol.test.ts` goes through the Worker's `/mcp` handler with an OAuth access token. The shared token's orders, settings, `stockroom://orders/8101`, `stockroom://notes/shelf`, and `stockroom://settings` stay on Shared Traders. The guessed order `stockroom://orders/9101` is not found and does not name Dedicated Buyer. The dedicated token's note is not returned to the shared token. `company_brief` does not contain the other company's id. A member promoted to admin can update settings, and after the role is set back to member the next update is refused and the currency stays EUR. Posting the other company's id to `/choose-company` does not change the session. No bearer is HTTP 401. After removal, the next call is HTTP 403. Extra `org_id` and `user_id` arguments are a tool error.

The search tests in this run also prove that a search for one company returns no passage from the other, that a member cannot call `add_policy_document`, and that every stored vector has 1024 numbers. The retrieval question set, using the test embedder, stays at found-in-top-3, abstention, and answerable-returned of 1.

These tests use PGlite for Postgres and `node:sqlite` for the auth tables. They do not use the live Neon or Cloudflare accounts. They do not exercise a live identity provider, and they do not go through the Worker's `prompt=login` wrapper.

## Live Neon check

No new Neon branch was created for this step. Local `.dev.vars` still points at the step 12 branches. Migration `0012_report_tasks.sql` adds `months` and `progress`, and allows `awaiting_confirmation` and `cancelled`. It is applied on the live database behind the reused Hyperdrive.

The connector role is `stockroom_app`, not a superuser and without `BYPASSRLS`. Hyperdrive query caching is disabled:

- Shared binding uses config `learn-mcp-step-11`, id `b59cf52fde8a483386b92ac8ea463521` (Neon branch `step-11`). The account is already at its Hyperdrive limit of 10, so this step reuses that config. Nothing was deleted.
- Enterprise config `learn-mcp-step-14-enterprise` was not created for the same reason. Dedicated companies fail closed with "This company's database is not available."

Auth database is the existing `learn-mcp-step-13-auth`, id `aafef524-8588-4766-b9c8-c30b33565296`. Creating `learn-mcp-step-14-auth` failed because the account is at its D1 database limit. Nothing was deleted. Settings KV `learn-mcp-step-14-settings`, id `a91461d28a7049f3a41abaa0a0134dd3`. Queues `learn-mcp-step-14-order-imports` and `learn-mcp-step-14-order-imports-dlq`. Workflow `learn-mcp-step-14-generate-sales-report` (`GenerateSalesReport`).

Migration `0011_reports.sql` adds `sales.reports` with forced row-level security. The primary key is the company plus the run id.

Shared Traders stays on the shared database. Dedicated Traders is the one registry row, tier `dedicated`, binding `HYPERDRIVE_ENTERPRISE`. Policies were loaded for Shared Traders, for both organizations named "My company", and for Dedicated Traders. Each company has three documents of four rules and six product embeddings. The shared discount limit is 15 percent. The dedicated limit is 8 percent. Debug organizations were left empty. I did not repeat the throwaway-tenant probe from step 7 on this branch.
