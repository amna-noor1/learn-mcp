-- Second normal form: every fact depends on the whole key of its own table.

-- Facts about an order (they depend on order_id only).
create table staging.orders_2nf (
  org_id         text not null,
  order_id       integer not null,
  order_date     date not null,
  customer_name  text not null,
  customer_email text not null,
  customer_city  text not null,
  primary key (org_id, order_id)
);

-- Facts about a product (they depend on product_name only).
create table staging.products_2nf (
  org_id       text not null,
  product_name text not null,
  category     text not null,
  unit_price   numeric(10,2) not null,
  primary key (org_id, product_name)
);

-- Only the quantity depends on the whole key: which order, which product.
create table staging.order_items_2nf (
  org_id       text not null,
  order_id     integer not null,
  product_name text not null,
  quantity     integer not null check (quantity > 0),
  primary key (org_id, order_id, product_name),
  foreign key (org_id, order_id) references staging.orders_2nf (org_id, order_id),
  foreign key (org_id, product_name) references staging.products_2nf (org_id, product_name)
);

insert into staging.orders_2nf (org_id, order_id, order_date, customer_name, customer_email, customer_city)
select distinct org_id, order_id, order_date, customer_name, customer_email, customer_city
from staging.sales_1nf;

insert into staging.products_2nf (org_id, product_name, category, unit_price)
select distinct org_id, product_name, category, unit_price
from staging.sales_1nf;

insert into staging.order_items_2nf (org_id, order_id, product_name, quantity)
select org_id, order_id, product_name, quantity
from staging.sales_1nf;