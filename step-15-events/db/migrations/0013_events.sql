create table if not exists sales.events_outbox (
    org_id text not null,
    event_id uuid not null,
    event_type text not null,
    payload jsonb not null,
    created_at timestamptz not null default now(),
    primary key (org_id, event_id)
);

create index if not exists events_outbox_org_created_idx
    on sales.events_outbox (org_id, created_at desc);

alter table sales.events_outbox enable row level security;
drop policy if exists events_outbox_tenant_isolation on sales.events_outbox;
create policy events_outbox_tenant_isolation on sales.events_outbox
    using (org_id = current_setting('app.tenant_id', true))
    with check (org_id = current_setting('app.tenant_id', true));
grant select, insert on sales.events_outbox to stockroom_app;

create table if not exists sales.threshold_config (
    org_id text not null primary key,
    threshold text not null,
    updated_at timestamptz not null default now()
);

alter table sales.threshold_config enable row level security;
drop policy if exists threshold_config_tenant_isolation on sales.threshold_config;
create policy threshold_config_tenant_isolation on sales.threshold_config
    using (org_id = current_setting('app.tenant_id', true))
    with check (org_id = current_setting('app.tenant_id', true));
grant select, insert, update on sales.threshold_config to stockroom_app;

create table if not exists sales.threshold_state (
    org_id text not null,
    month text not null,
    threshold text not null,
    last_sent_at timestamptz not null default now(),
    primary key (org_id, month, threshold)
);

alter table sales.threshold_state add column if not exists threshold text;
alter table sales.threshold_state add column if not exists last_sent_at timestamptz;
update sales.threshold_state set threshold = '0' where threshold is null;
update sales.threshold_state set last_sent_at = now() where last_sent_at is null;
alter table sales.threshold_state alter column threshold set not null;
alter table sales.threshold_state alter column last_sent_at set not null;
alter table sales.threshold_state drop constraint if exists threshold_state_pkey;
alter table sales.threshold_state
    add constraint threshold_state_pkey primary key (org_id, month, threshold);

alter table sales.threshold_state enable row level security;
drop policy if exists threshold_state_tenant_isolation on sales.threshold_state;
create policy threshold_state_tenant_isolation on sales.threshold_state
    using (org_id = current_setting('app.tenant_id', true))
    with check (org_id = current_setting('app.tenant_id', true));
grant select, insert, update on sales.threshold_state to stockroom_app
