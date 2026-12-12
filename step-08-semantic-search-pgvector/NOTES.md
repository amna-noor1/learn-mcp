Live MCP URL: https://learn-mcp-step-08.amna-noor.workers.dev/mcp

## What was built

Search by meaning for Stockroom sales policies and products. Passages and product descriptions live in Neon with pgvector, under the same forced row-level security as the rest of the sales tables. Questions and passages use the same model, `@cf/baai/bge-m3` (1024 numbers). If a vector is any other length, `embed()` throws.

Three tools:

- `search_sales_policy` returns the top 3 passages with the document, the line, and the similarity. The citation is in the text as well as the structured result. Below the threshold it returns `abstained: true` and tells the model to say the policies do not cover the question.
- `find_products` searches product sentences by meaning.
- `add_policy_document` is owner or admin only. One transaction replaces the old version of that document. Members get a clear refusal. An oversized document gets a clear error.

Shared Traders, both organizations named "My company", and Dedicated Traders each have discounts, returns, and credit (four numbered rules each) plus six product embeddings. Shared Traders and "My company" allow a returning customer up to 15 percent off. Dedicated Traders allows 8 percent. Debug organizations were left empty.

## How to run, test, and deploy

From this folder:

- `npm test` runs the org-filter, tool-input, and db-script checks, then Vitest. Tests use the deterministic embedder (`STOCKROOM_EMBEDDER=test`) and `remoteBindings: false`, so they need no network.
- `npm run eval:retrieval` is the same question set. Set `STOCKROOM_EMBEDDER=workers` and `WORKERS_AI_API_TOKEN` in the git-ignored `.dev.vars` to score the real model. Do not name that token `CLOUDFLARE_API_TOKEN`.
- `npm run embed` loads policies and product embeddings for each company. It reads the token from `.dev.vars`.
- `npm run explain:search` prints the plan for a policy search on the shared branch.
- `npm run dev` for a local Worker. `npm run deploy` publishes this Worker only.

On 12 December 2026, `npm test` exited 0: 7 files, 24 tests. `npm run eval:retrieval` exited 0 (test embedder, found-in-top-3 = 1, abstention = 1, answerable-returned = 1). `npx tsc --noEmit` exited 0. `npm run deploy` uploaded `learn-mcp-step-08` version `32f40b40-d85d-43b1-805e-b54699600ff6`. Curl with no token: GET `/mcp` 401, POST `/mcp` 401, both `/.well-known` documents 200 and they name only this step's URL.

## Company picker

Reconnecting opened Shared Traders and skipped "Which company is this connection for?" The account with three companies had sessions already set to Shared Traders, saved consents, and live refresh tokens. A refresh token skips the picker, and a stored consent can issue a code for a session that already has a company.

The code now shows the picker on every new connection when the account has more than one company, and the choice is stored on a new session. For my account only, in this step's D1 database only, I deleted the old sessions, tokens and consents. The memberships are still there. A test checks that the picker is shown when a company, a consent and `skipConsent` are already stored. I did not see the picker live in Claude, so this is proven by the automated test only.

## Design and security

The company comes from the verified token and is re-checked in the database. No tool takes a company id or SQL. Every business query keeps `org_id = $n` and runs inside `forTenant`, which sets `app.tenant_id` for that transaction only. Row-level security is forced, with `USING` and `WITH CHECK`. Dedicated Traders still uses its own database. A missing row and another company's row look the same to the caller.

Read-only tools set `readOnlyHint`. The role is checked before a document is embedded, so a member does not spend an AI call. Replacing a document deletes that company's old passages for that document id inside the same transaction.

## Retrieval scores and the threshold

`evals/retrieval.json` has 12 questions, 6 per company: 5 answerable and 1 off topic. Each answerable question names the expected document and line. Each off-topic question expects `abstain`.

Workers AI run (`mode=workers`), 11 December 2026:

- found-in-top-3 = 1
- abstention = 1
- answerable-returned = 1
- product codes: meaning 3/3 and words 3/3 (NB-A5, USB-HUB, CHAIR-01)

The test embedder run is inside `npm test`. That test fails if any of those three ratios drops below 1. It passed. `evals/baseline.json` stores 1, 1, and 1.

Chosen threshold for the real model: **0.45**. Off-topic best similarities were 0.4284 (shared, canteen menu) and 0.4316 (dedicated, wifi password). Answerable hits were about 0.72 to 0.84. 0.45 sits in that gap. The test embedder uses 0.2, because its vectors are not the real model.

Keyword search also found all three product codes, so meaning search already does that job. I did not add a hybrid query.

## EXPLAIN, the index, and cost

`EXPLAIN` on Shared Traders showed: Limit, then Sort by cosine distance, then a bitmap heap scan filtered by `org_id`, then a bitmap index scan on `policy_passages_pkey`. Estimated rows: 3. Cost about 11.

The HNSW indexes exist (`policy_passages_embedding_hnsw` and `products_description_embedding_hnsw`, `vector_cosine_ops`). The planner did not use them. At this size the company key returns a handful of rows and an exact sort is cheaper. HNSW starts to matter at tens or hundreds of thousands of passages. It is approximate.

Estimate, not measured. A `vector(1024)` is 4,096 bytes of float32. One thousand passages are about 4 MB of vectors. The HNSW graph is often a few times that, so a rough total is about 10 to 20 MB.

Workers AI publishes `@cf/baai/bge-m3` at $0.012 per million input tokens. One thousand short rules at about 50 tokens is about 50,000 tokens, about $0.0006, and inside the free daily allowance. A question costs the same per token.

## Live testing in Claude and ChatGPT

On 12 December 2026 I connected this server in Claude and in ChatGPT with one signed-in account. I asked the same three questions in both:

- "Can I give a returning customer 12% off?" Both answered yes, up to 15 percent, and cited the discounts document, line 1.
- "What is on the staff canteen menu this Friday?" Both said the policies do not cover it and did not guess.
- "Find something for writing notes." Both returned the Notebook A5 first, then the Gel Pen Set.

Screenshots: claude.png, claude-2.png, claude-3.png, chatgpt.png, chatgpt-2.png.

## What I did not do

- I did not record the defence video.
- I did not repeat the throwaway-tenant probe from step 7 on this branch.
- I did not add hybrid search. The real model already found the product codes by meaning.
- I tested live with one signed-in account on one company (Shared Traders). Company isolation is covered by the automated tests.
- This Worker's sign-in secret is new. An old session cookie will not work. Sign in again with the same account.
- The copied signing key in the auth database was created under the previous secret. On 11 December I deleted that key. The next connection creates a new one with this secret.

## Reflection

- I learned that a policy answer has to cite the document and the line, and that the model should say the policies do not cover a question when the match is too weak.
- The small table used the company key and an exact sort, not the vector index. I learned from the plan that an index only helps when the table is large.
- I will learn how to add hybrid search for exact words like product codes, and how to test as a second company.
