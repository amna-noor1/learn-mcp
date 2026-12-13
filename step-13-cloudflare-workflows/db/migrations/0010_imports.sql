-- Bulk order imports. The company id is set on the transaction.
-- A tool argument, a CSV cell, and a queue message cannot choose it.

create table sales.imports (
  org_id text not null,
  import_id text not null,
  user_id text not null,
  status text not null,
  total_rows int not null,
  rows_done int not null default 0,
  rows_failed int not null default 0,
  refused_reason text,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  primary key (org_id, import_id),
  constraint imports_status_check check (status in ('queued', 'processing', 'finished', 'refused'))
);

create table sales.import_rows (
  org_id text not null,
  import_id text not null,
  row_number int not null,
  status text not null,
  reason text,
  primary key (org_id, import_id, row_number),
  constraint import_rows_status_check check (status in ('pending', 'success', 'failed')),
  foreign key (org_id, import_id) references sales.imports (org_id, import_id) on delete cascade
);

alter table sales.imports enable row level security;
alter table sales.imports force row level security;
create policy tenant_isolation on sales.imports
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table sales.import_rows enable row level security;
alter table sales.import_rows force row level security;
create policy tenant_isolation on sales.import_rows
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update on sales.imports to stockroom_app;
grant select, insert, update on sales.import_rows to stockroom_app;