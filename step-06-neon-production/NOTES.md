**Live MCP URL:** https://learn-mcp-step-06.amna-noor.workers.dev/mcp

## What I built

Stockroom's sales tools now run as the `stockroom_app` role through Cloudflare Hyperdrive.

The `forTenant` helper opens one transaction, sets `app.tenant_id` using the authenticated company's ID, executes the tool query, and commits the transaction.

Every business query includes an explicit `org_id = $1` filter. The company ID is never accepted from tool input.

### Available tools

The original tools are:

- `describe_schema`
- `answer_business_question`
- `compare_designs`

The new sales tools are:

1. `list_orders` — Lists orders with customer, product, date range, page size, and cursor filters.
2. `get_sales_summary` — Returns sales totals and breakdowns by product, month, or customer.
3. `create_order` — Creates an order for an authenticated owner, admin, or member.

### create_order details

The `create_order` tool uses customer and product names. No database IDs are needed.

Its input accepts:

- `customer_name` — Exact customer name, case-insensitive.
- `items` — An array containing `product_name` and `quantity`.
- `order_date` — Optional order date.

Customer and product lookups happen inside the same `forTenant` transaction and include explicit organization filters.

The tool:

- Rejects duplicate product names in one order.
- Rejects quantities below 1.
- Copies each product's current catalog price into `unit_price`.
- Returns `Customer was not found.` when the customer does not exist in the current organization.
- Returns `Product was not found.` when the product does not exist in the current organization.
- Uses the same not-found response whether a record is missing or belongs to another company.
- Saves nothing if a customer or product lookup fails.
- Returns readable text together with `structuredContent`.

Orders do not have a status column, so `list_orders` does not filter by status.

## How to run, test, and deploy

Run commands from the `step-06-neon-production` directory.

### Install dependencies

```bash
npm install
```

### Run tests

```bash
npm test
```

### Run locally

```bash
npm run dev
```

### Deploy

```bash
npm run deploy
```

The Hyperdrive configuration is stored in `wrangler.jsonc`. The production database connection is managed through Cloudflare Hyperdrive.

Never expose database connection strings or secrets in source files.

The following database commands are available when an intentional database operation is required:

```bash
npm run migrate
node db/setup-connector.mjs
node db/matrix.mjs <orgId>
```

These commands should only be run when intentionally changing or checking the database.

## Security checks

Three important security boundaries were tested:

1. `scripts/check-org-filter.mjs` checks that business queries run through `forTenant` and include explicit organization filters.
2. `node db/matrix.mjs` checks database row-level security policies.
3. The application uses the authenticated company's ID rather than accepting an organization ID from tool input.

A query outside `forTenant` or without an explicit organization filter can be detected by the source checker.

A weak RLS policy can be detected by the database matrix check.

The org-filter checker reads the application source code; it does not independently inspect database policies.

## Testing and verification

- `npm test` passed.
- The test output included: `org filter check passed`.
- The org-filter checker did not require changes for the name-based `create_order` update.
- The MCP server was connected and tested through Claude.
- `list_orders` was tested successfully.
- `get_sales_summary` was tested successfully.
- `create_order` was tested successfully through Claude.
- An order was successfully created using the customer's name and product name without requiring database IDs.
- The newly created order was verified in the latest orders list.
- The tool returned readable text and `structuredContent`.
- ChatGPT connection and MCP tool testing completed successfully.
- ChatGPT screenshots were saved successfully.

### ChatGPT screenshots

The following screenshots have been saved:

- `chatgpt`
- `chatgpt-2`
- `chatgpt-3`
- `chatgpt-4`
- `chatgpt-5`
- `chatgpt-6`
- `chatgpt-7`

## Limitations

Development and production share the same Neon project. There is no separate development branch, so migration changes and test writes can affect the live database.

The database matrix checks RLS policies but does not execute the TypeScript sales tools.

The org-filter checker reads the application source code and does not open the database.

Orders do not currently have a status column.

## Reflection

I learned how to use Neon, Cloudflare Hyperdrive, and tenant-based transactions to keep company data separated.

The challenging part was making sure every database query followed the organization security rules while allowing the tools to work without exposing database IDs.

Next, I want to learn how to improve multi-tenant security and build more advanced production-ready MCP tools.

## Practice Questions

Practice: 1 B, 2 C, 3 A, 4 B, 5 B, 6 A, 7 C, 8 D, 9 C, 10 B