1. Copy step 07 into this folder (skip node_modules, .wrangler, NOTES, README, png, .dev.vars) and rename the Worker to learn-mcp-step-08.
2. Give this step its own D1, KV, Neon branch step-08 (from the step 07 data, both databases) and Hyperdrive. Do not migrate the step 07 databases.
3. Migration: pgvector, policy_documents, policy_passages, product descriptions, forced RLS, grants, HNSW. Apply with the step 07 migrate-all script on the new branches only.
4. embed() for @cf/baai/bge-m3 (exactly 1024 numbers) and a deterministic test embedder. Tests keep remote bindings off.
5. Load numbered sales policies for both companies, including the signed-in company, with npm run embed.
6. Tools: search_sales_policy (cite or abstain), find_products, add_policy_document (admin, one transaction).
7. Tests: cross-company search, member refusal, vector length. Question set in evals/retrieval.json. CI uses the test embedder.
8. Try keyword search on three product codes; add hybrid only if the real-model eval shows it helps.
9. EXPLAIN the search, record HNSW, storage and Workers AI cost, deploy, curl /mcp and the discovery URL.
10. NOTES.md and .dev.vars.example. No commit, no screenshots, no defence video.
