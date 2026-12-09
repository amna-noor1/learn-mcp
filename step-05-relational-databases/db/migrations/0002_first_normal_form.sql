-- First normal form: one value per cell, and a key that identifies each row.
create table staging.sales_1nf (
  org_id         text not null default 'demo',
  order_id       integer not null,
  order_date     date not null,
  customer_name  text not null,
  customer_email text not null,
  customer_city  text not null,
  product_name   text not null,
  category       text not null,
  unit_price     numeric(10,2) not null,
  quantity       integer not null,
  primary key (org_id, order_id, product_name)
);

-- Rows that already hold one product per cell are copied as they are.
insert into staging.sales_1nf
  (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
select org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
from staging.flat_sales
where product_name not like '%,%';

-- Order 1018 held two products in one cell: split it into two rows.
insert into staging.sales_1nf
  (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
select org_id, order_id, order_date, customer_name, customer_email, customer_city, 'Notebook A5', 'Stationery', 450.00, quantity
from staging.flat_sales where order_id = 1018;

insert into staging.sales_1nf
  (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
select org_id, order_id, order_date, customer_name, customer_email, customer_city, 'Gel Pen Set', 'Stationery', 300.00, quantity
from staging.flat_sales where order_id = 1018;

-- Order 1019 held two products in one cell: split it into two rows.
insert into staging.sales_1nf
  (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
select org_id, order_id, order_date, customer_name, customer_email, customer_city, 'Desk Lamp', 'Home Office', 2800.00, quantity
from staging.flat_sales where order_id = 1019;

insert into staging.sales_1nf
  (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
select org_id, order_id, order_date, customer_name, customer_email, customer_city, 'USB Hub', 'Electronics', 3500.00, quantity
from staging.flat_sales where order_id = 1019;