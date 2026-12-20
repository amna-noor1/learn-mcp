-- Year-end sales reports. One row per Workflow run.
-- The primary key is the company plus the run id, so a retried step updates
-- the same row instead of inserting a second copy.
-- The company id is set on the transaction. A tool argument cannot choose it.

create table sales.reports (
  org_id text not null,
  run_id text not null,
  user_id text not null,
  year int not null,
  status text not null,
  current_step text not null,
  summary jsonb,
  approver_user_id text,
  refusal_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  primary key (org_id, run_id),
  constraint reports_status_check check (
    status in ('queued', 'running', 'awaiting_approval', 'published', 'refused', 'timed_out', 'failed')
  )
);

alter table sales.reports enable row level security;
alter table sales.reports force row level security;
create policy tenant_isolation on sales.reports
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update on sales.reports to stockroom_app;
