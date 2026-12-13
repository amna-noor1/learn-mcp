-- Task progress for sales reports. Safe to run once. The status check
-- grows to cover a large-report confirmation and a cancelled run.
-- A later step never publishes a row that is already cancelled.

alter table sales.reports add column if not exists months integer not null default 12;
alter table sales.reports add column if not exists progress integer not null default 0;

alter table sales.reports drop constraint if exists reports_status_check;
alter table sales.reports add constraint reports_status_check check (
  status in (
    'queued',
    'running',
    'awaiting_confirmation',
    'awaiting_approval',
    'published',
    'refused',
    'timed_out',
    'failed',
    'cancelled'
  )
);
