-- Search by meaning stays in this database, under the same forced row-level security.
-- bge-m3 returns 1,024 numbers. The column width has to match the model.
create extension if not exists vector;

create table sales.policy_documents (
  org_id      text not null,
  document_id text not null,
  title       text not null,
  body        text not null,
  updated_at  timestamptz not null default now(),
  primary key (org_id, document_id)
);

create table sales.policy_passages (
  org_id      text not null,
  document_id text not null,
  line        integer not null check (line > 0),
  content     text not null,
  embedding   vector(1024) not null,
  primary key (org_id, document_id, line),
  foreign key (org_id, document_id) references sales.policy_documents (org_id, document_id)
);

alter table sales.products add column description text;
alter table sales.products add column description_embedding vector(1024);

-- One plain sentence per sample product, including a product code that search by words can hit.
update sales.products set description = case name
  when 'Notebook A5' then 'A small lined notebook, product code NB-A5, for everyday notes.'
  when 'Gel Pen Set' then 'A set of gel pens, product code PEN-GEL, for writing on paper.'
  when 'Desk Lamp' then 'A desk lamp, product code LAMP-01, that lights a workspace.'
  when 'USB Hub' then 'A USB hub, product code USB-HUB, for connecting several devices to one computer.'
  when 'Wireless Mouse' then 'A wireless computer mouse, product code MOUSE-WL, for pointing on a screen.'
  when 'Office Chair' then 'An office chair, product code CHAIR-01, for sitting at a desk.'
  else description
end;

alter table sales.policy_documents enable row level security;
alter table sales.policy_documents force row level security;
create policy tenant_isolation on sales.policy_documents
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table sales.policy_passages enable row level security;
alter table sales.policy_passages force row level security;
create policy tenant_isolation on sales.policy_passages
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, delete on sales.policy_documents to stockroom_app;
grant select, insert, delete on sales.policy_passages to stockroom_app;
grant update (description_embedding) on sales.products to stockroom_app;

-- HNSW finds near neighbours quickly once a company has many passages.
-- At a few dozen rows the planner may still choose a sequential scan, which is exact and fast.
create index policy_passages_embedding_hnsw
  on sales.policy_passages
  using hnsw (embedding vector_cosine_ops);

create index products_description_embedding_hnsw
  on sales.products
  using hnsw (description_embedding vector_cosine_ops);
