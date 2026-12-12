-- Per-company playbook. The text is data the skill quotes. It is never executed as SQL.
-- The company id is set on the transaction. A tool argument cannot choose it.

create table sales.company_playbook (
  org_id text primary key,
  sales_target text not null,
  product_terms text not null,
  sign_off_steps text not null,
  updated_at timestamptz not null default now()
);

alter table sales.company_playbook enable row level security;
alter table sales.company_playbook force row level security;
create policy tenant_isolation on sales.company_playbook
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update on sales.company_playbook to stockroom_app;
