-- The Worker connects as stockroom_app. No password in this file:
-- db/setup-connector.mjs sets one later and keeps it out of git.
-- Create the role in SQL. A role made in the Neon console joins neon_superuser
-- and can bypass row-level security, which would skip every policy below.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'stockroom_app') then
    create role stockroom_app
      login
      nosuperuser
      nocreatedb
      nocreaterole
      nobypassrls;
  end if;
end
$$;

-- Without CONNECT the new role cannot open a session on this database.
do $$
begin
  execute format('grant connect on database %I to stockroom_app', current_database());
end
$$;

grant usage on schema sales to stockroom_app;
grant usage on schema staging to stockroom_app;

-- Start from no table rights, then add only what the tools need.
revoke all on all tables in schema sales from stockroom_app;
revoke all on all tables in schema staging from stockroom_app;

grant select on sales.categories, sales.customers, sales.products, sales.orders, sales.order_items to stockroom_app;
grant select on staging.flat_sales to stockroom_app;
grant insert on sales.orders, sales.order_items to stockroom_app;

-- No sequence grant: orders and order_items do not use identity columns.
-- No UPDATE, DELETE, TRUNCATE or DDL. The other staging tables stay unreachable.

-- FORCE applies the policy to the table owner as well as to stockroom_app.
-- The second argument of current_setting is missing_ok: an unset company is NULL
-- and matches no row, so a query with no company set sees nothing.
alter table sales.categories enable row level security;
alter table sales.categories force row level security;
create policy tenant_isolation on sales.categories
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table sales.customers enable row level security;
alter table sales.customers force row level security;
create policy tenant_isolation on sales.customers
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table sales.products enable row level security;
alter table sales.products force row level security;
create policy tenant_isolation on sales.products
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table sales.orders enable row level security;
alter table sales.orders force row level security;
create policy tenant_isolation on sales.orders
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table sales.order_items enable row level security;
alter table sales.order_items force row level security;
create policy tenant_isolation on sales.order_items
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table staging.flat_sales enable row level security;
alter table staging.flat_sales force row level security;
create policy tenant_isolation on staging.flat_sales
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
