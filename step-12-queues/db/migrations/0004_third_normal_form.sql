-- Third normal form: each fact is stored once, in the table it describes.
-- These are the final tables. The staging tables stay so we can compare designs later.
create schema if not exists sales;

create table sales.categories (
  org_id      text not null,
  category_id integer generated always as identity,
  name        text not null,
  primary key (org_id, category_id),
  unique (org_id, name)
);

create table sales.customers (
  org_id      text not null,
  customer_id integer generated always as identity,
  name        text not null,
  email       text not null,
  city        text not null,
  primary key (org_id, customer_id),
  unique (org_id, email)
);

create table sales.products (
  org_id      text not null,
  product_id  integer generated always as identity,
  name        text not null,
  category_id integer not null,
  unit_price  numeric(10,2) not null check (unit_price >= 0),
  primary key (org_id, product_id),
  unique (org_id, name),
  foreign key (org_id, category_id) references sales.categories (org_id, category_id)
);

create table sales.orders (
  org_id      text not null,
  order_id    integer not null,
  customer_id integer not null,
  order_date  date not null,
  primary key (org_id, order_id),
  foreign key (org_id, customer_id) references sales.customers (org_id, customer_id)
);

-- unit_price is a copy on purpose: the price at the time of sale must not change
-- when the catalog price changes later.
create table sales.order_items (
  org_id     text not null,
  order_id   integer not null,
  product_id integer not null,
  quantity   integer not null check (quantity > 0),
  unit_price numeric(10,2) not null check (unit_price >= 0),
  primary key (org_id, order_id, product_id),
  foreign key (org_id, order_id) references sales.orders (org_id, order_id),
  foreign key (org_id, product_id) references sales.products (org_id, product_id)
);

insert into sales.categories (org_id, name)
select distinct org_id, category from staging.products_2nf;

-- One row per customer (matched by email). The city comes from the newest order.
insert into sales.customers (org_id, name, email, city)
select distinct on (org_id, customer_email) org_id, customer_name, customer_email, customer_city
from staging.orders_2nf
order by org_id, customer_email, order_date desc;

insert into sales.products (org_id, name, category_id, unit_price)
select p.org_id, p.product_name, c.category_id, p.unit_price
from staging.products_2nf p
join sales.categories c on c.org_id = p.org_id and c.name = p.category;

insert into sales.orders (org_id, order_id, customer_id, order_date)
select o.org_id, o.order_id, c.customer_id, o.order_date
from staging.orders_2nf o
join sales.customers c on c.org_id = o.org_id and c.email = o.customer_email;

insert into sales.order_items (org_id, order_id, product_id, quantity, unit_price)
select i.org_id, i.order_id, p.product_id, i.quantity, sp.unit_price
from staging.order_items_2nf i
join staging.products_2nf sp on sp.org_id = i.org_id and sp.product_name = i.product_name
join sales.products p on p.org_id = i.org_id and p.name = i.product_name;