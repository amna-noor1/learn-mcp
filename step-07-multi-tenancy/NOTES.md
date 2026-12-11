Live MCP URL: https://learn-mcp-step-07.amna-noor.workers.dev/mcp

## Overview

Step 07 is Stockroom's multi-tenant sales MCP server on one Cloudflare Worker, `learn-mcp-step-07`. The company comes from the signed-in session. Membership and role are checked again on each request. Tools do not take a company id or a user id.

Most companies share one Neon database. Row-level security limits each transaction to that company. An enterprise company can use its own Neon database. The Worker reaches both databases through Hyperdrive, with query caching off. The registry is `public.tenants` on the shared database. No row means the shared database. Dedicated Traders is the one registered enterprise company, and it uses the `HYPERDRIVE_ENTERPRISE` binding.

## Companies

### Shared Traders

- Organization id: `Uza6OeEHWNTmvJYroX7dFTgveosZA5BI`
- Tier: shared
- Database: the shared Neon database
- Registry: no `public.tenants` row, so requests stay on the shared database

### Dedicated Traders

- Organization id: `JpnfPwPaeNL1xC45ckp9yqSnDdHI4RLP`
- Tier: dedicated
- Database: the separate enterprise Neon database
- Registry: one row on the shared database, tier `dedicated`, binding `HYPERDRIVE_ENTERPRISE`

The signed-in Claude account is an owner of both companies, and also of the auto-created `My company`. `My company` is not a sales company. The connector does not switch companies. A new connection is chosen at sign-in.

## Database isolation

Sample sales data was seeded once for each company, and only into that company's database.

| Database | Shared Traders | Dedicated Traders |
| --- | --- | --- |
| Shared | 5 customers, 6 products, 19 orders | 0 customers, 0 products, 0 orders |
| Dedicated | 0 customers, 0 products, 0 orders | 5 customers, 6 products, 19 orders |

Each company therefore has its rows only in its own database. The demo company's existing rows were left alone.

## Automated tests

Run on 11 December 2026 from `step-07-multi-tenancy`.

`npm test` exited 0. The script checks passed (`self-test passed`, `org filter check passed`, `tool input check passed`, `db script checks passed`), then Vitest reported:

```text
Test Files  5 passed (5)
     Tests  14 passed (14)
  Start at  15:54:20
  Duration  31.25s
```

`npm run typecheck` (`tsc --noEmit`) exited 0 and printed no TypeScript errors.

These tests use PGlite and a local sqlite stand-in for the auth database. They cover a shared company and a dedicated company, including a cross-company read being refused. They do not call the live Neon databases.

## Claude connector

Claude Desktop connected to `learn-mcp-step-07` on 11 December 2026. The session was Shared Traders. Three screenshots are in this folder:

- `claude.png` — `List my companies`. The account is owner of Dedicated Traders (dedicated), My company (shared), and Shared Traders (shared). Shared Traders is the current connection.
- `claude-2.png` — `Show my latest 5 orders` for Shared Traders. The five orders are 1017 (Hina Raza, PKR 7,000), 1016 (Omar Siddiqui, PKR 18,500), 1015 (Bilal Ahmed, PKR 3,600), 1014 (Ayesha Khan, PKR 3,500), and 1019 (Hina Raza, PKR 6,300).
- `claude-3.png` — `Give me a sales summary by product` for Shared Traders. Totals: 19 orders, 59 units, PKR 158,150.

## ChatGPT connector

ChatGPT MCP testing was completed after the Claude Desktop tests.

The live MCP URL used was:

`https://learn-mcp-step-07.amna-noor.workers.dev/mcp`

The test prompt used was:

`Show my latest 5 orders and give me a sales summary by product.`

Five ChatGPT screenshots were saved in this folder:

- `chatgpt.png`
- `chatgpt-2.png`
- `chatgpt-3.png`
- `chatgpt-4.png`
- `chatgpt-5.png`

These screenshots document the ChatGPT connection and testing. The exact output details are not separately listed here.

## Deployment

- Worker: `learn-mcp-step-07`
- Live URL: https://learn-mcp-step-07.amna-noor.workers.dev/mcp
- Published on 11 December 2026 with `npm run deploy` from this folder
- Current version id: `8d3cb621-dd2f-4263-b7a0-09c746909e09`
- The latest review did not deploy again. `/setup-companies` was already disabled.

A Wrangler dry-run on 11 December 2026 (`wrangler deploy --dry-run`, Wrangler 4.171.0) compiled the Worker and exited without uploading. Upload size was 6731.51 KiB (gzip 1189.29 KiB). Bindings were the settings KV namespace, D1 `learn-mcp-step-07-auth`, Hyperdrive `HYPERDRIVE`, and Hyperdrive `HYPERDRIVE_ENTERPRISE`.

Checked live, with no token:

- GET and POST `/setup-companies` return HTTP 404, body `Not found`
- GET and POST `/mcp` return HTTP 401

## Security

The temporary `/setup-companies` page is gone. The route returns 404 for GET and POST. The company on a token is the one chosen when that session was created. A tool cannot switch it. Shared and dedicated data stay in different databases, and the shared database also enforces row-level security. This file has no secrets, tokens, or database connection strings.

## Limitations

- Claude testing above is one signed-in user, connected to Shared Traders. The screenshots do not show Dedicated Traders' orders, a second user in another company, or a refused cross-company request. The automated suite covers that refusal. A live second-user invite and removal has not been tried.
- ChatGPT testing is documented in the five screenshots, but the exact output details are not separately recorded in this file.
- The automated tests do not run against the live Neon databases.

## Reflection

- **What I learned:** I learned how one MCP server can serve many companies, with shared tables protected by row-level security and a separate database for an enterprise company.
- **What was difficult:** Claude could sign in and still fail to finish connecting, because the chosen company was not saved on the new session before consent. The Worker logs showed `/mcp` returning 403. Saving the company before consent fixed it.
- **What I will learn next:** I will learn how to invite another person to a company and how removal takes effect on the next call.
