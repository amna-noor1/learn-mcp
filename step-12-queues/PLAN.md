1. Rename Worker to learn-mcp-step-12; update wrangler, cloudflare.config, scripts, and package name.
2. Add sales.imports and sales.import_rows with forced RLS and stockroom_app grants.
3. Implement CSV validation, bulk_import_orders, get_import_status, queue producer, and idempotent consumer plus DLQ handler.
4. Wire tools and queue() in index.ts; extend membership.memberRole for background checks.
5. Add imports tests and sample-orders.csv; update check-org-filter for new tables.
6. Provision Neon step-12, D1, KV, queues, and shared Hyperdrive if under the 10-config limit.
7. Migrate, copy auth identity from step 11, seed shared companies, deploy, curl smoke checks.
8. Write NOTES.md and .dev.vars.example; run npm test, typecheck, and eval:retrieval.