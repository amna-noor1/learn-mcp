-- The design-comparison tables are not granted to stockroom_app.
-- Force row-level security anyway, so a later grant cannot skip the company.

alter table staging.sales_1nf enable row level security;
alter table staging.sales_1nf force row level security;
create policy tenant_isolation on staging.sales_1nf
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table staging.orders_2nf enable row level security;
alter table staging.orders_2nf force row level security;
create policy tenant_isolation on staging.orders_2nf
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table staging.products_2nf enable row level security;
alter table staging.products_2nf force row level security;
create policy tenant_isolation on staging.products_2nf
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table staging.order_items_2nf enable row level security;
alter table staging.order_items_2nf force row level security;
create policy tenant_isolation on staging.order_items_2nf
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
