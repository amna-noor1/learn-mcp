-- Company registry and per-company settings.
-- The worker reads public.tenants from the shared database only, after setting
-- the company for this transaction. A missing row means the shared tier.
-- scripts/register-tenant.mjs inserts enterprise rows as the database owner.
-- stockroom_app can read its own row and cannot point a company at another database.

grant usage on schema public to stockroom_app;

create table public.tenants (
  org_id text primary key,
  tier text not null check (tier in ('shared', 'dedicated')),
  binding_name text not null check (binding_name in ('HYPERDRIVE', 'HYPERDRIVE_ENTERPRISE'))
);

alter table public.tenants enable row level security;
alter table public.tenants force row level security;
create policy tenant_isolation on public.tenants
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select on public.tenants to stockroom_app;

create table sales.company_settings (
  org_id text primary key,
  currency text not null default 'PKR' check (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start integer not null default 1 check (fiscal_year_start between 1 and 12),
  sales_threshold numeric(12,2) not null default 0 check (sales_threshold >= 0),
  updated_at timestamptz not null default now()
);

alter table sales.company_settings enable row level security;
alter table sales.company_settings force row level security;
create policy tenant_isolation on sales.company_settings
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update on sales.company_settings to stockroom_app;
