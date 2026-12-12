Copy step 10 into this folder (skip secrets, notes, README, and build output) and rename it to learn-mcp-step-11 with its own D1, KV, Hyperdrive, and Neon branch step-11 from step-10.
Keep the stateless createMcpHandler. Add a UserState Durable Object named only with tenantObjectName (org:<orgId>:user:<userId>).
Bind it with new_sqlite_classes and export the class from the Worker entry.
Draft tools add_to_draft, view_draft, clear_draft, and submit_draft store the draft on that object. submit_draft reuses create_order, then clears the draft, and a reserved order id makes a retry save once.
Every write tool (those four, create_order, update_company_playbook) takes a slot in a 20-per-minute counter inside the object. The error names the wait and says retrying sooner will not work.
An alarm deletes a draft untouched for 24 hours and does not set another alarm when the draft is already gone.
Tests use a different user or object name each time: cross-tenant names, draft survival, one-time submit, simultaneous rate limit, alarm, hostile text, and a member's own company.
Deploy, curl the public routes, seed empty shared companies, and write NOTES.md from what actually ran.
