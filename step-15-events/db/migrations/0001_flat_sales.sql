-- The messy spreadsheet: one row per order line, customer and product details repeated on every row.
create schema if not exists staging;

create table staging.flat_sales (
  row_no         bigint generated always as identity primary key,
  org_id         text not null default 'demo',
  order_id       integer not null,
  order_date     date not null,
  customer_name  text not null,
  customer_email text not null,
  customer_city  text not null,
  product_name   text not null,
  category       text not null,
  unit_price     numeric(10,2) not null,
  quantity       integer not null
);

insert into staging.flat_sales
  (order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
values
  (1001, '2026-01-12', 'Ayesha Khan',   'ayesha@example.com', 'Karachi',   'Notebook A5',    'Stationery',  450.00, 4),
  (1001, '2026-01-12', 'Ayesha Khan',   'ayesha@example.com', 'Karachi',   'Gel Pen Set',    'Stationery',  300.00, 2),
  (1002, '2026-01-28', 'Bilal Ahmed',   'bilal@example.com',  'Lahore',    'Desk Lamp',      'Home Office', 2800.00, 1),
  (1003, '2026-02-09', 'Sara Malik',    'sara@example.com',   'Islamabad', 'USB Hub',        'Electronics', 3500.00, 2),
  (1003, '2026-02-09', 'Sara Malik',    'sara@example.com',   'Islamabad', 'Wireless Mouse', 'Electronics', 2200.00, 2),
  (1004, '2026-02-21', 'Omar Siddiqui', 'omar@example.com',   'Karachi',   'Office Chair',   'Furniture',   18500.00, 1),
  (1005, '2026-03-05', 'Hina Raza',     'hina@example.com',   'Multan',    'Notebook A5',    'Stationery',  450.00, 10),
  (1006, '2026-03-19', 'Ayesha Khan',   'ayesha@example.com', 'Karachi',   'Wireless Mouse', 'Electronics', 2200.00, 1),
  (1007, '2026-04-02', 'Bilal Ahmed',   'bilal@example.com',  'Lahore',    'Office Chair',   'Furniture',   18500.00, 2),
  (1008, '2026-04-16', 'Sara Malik',    'sara@example.com',   'Islamabad', 'Desk Lamp',      'Home Office', 2800.00, 1),
  (1009, '2026-05-07', 'Omar Siddiqui', 'omar@example.com',   'Karachi',   'USB Hub',        'Electronics', 3500.00, 1),
  (1010, '2026-05-23', 'Ayesha Khan',   'ayesha@example.com', 'Lahore',    'Desk Lamp',      'Home Office', 2800.00, 2),
  (1011, '2026-06-10', 'Hina Raza',     'hina@example.com',   'Multan',    'Wireless Mouse', 'Electronics', 2200.00, 3),
  (1012, '2026-06-25', 'Bilal Ahmed',   'bilal@example.com',  'Lahore',    'Notebook A5',    'Stationery',  450.00, 6),
  (1013, '2026-07-08', 'Sara Malik',    'sara@example.com',   'Islamabad', 'Office Chair',   'Furniture',   18500.00, 1),
  (1014, '2026-08-13', 'Ayesha Khan',   'ayesha@example.com', 'Lahore',    'USB Hub',        'Electronics', 3500.00, 1),
  (1015, '2026-09-11', 'Bilal Ahmed',   'bilal@example.com',  'Lahore',    'Gel Pen Set',    'Stationery',  300.00, 12),
  (1016, '2026-10-08', 'Omar Siddiqui', 'omar@example.com',   'Karachi',   'Office Chair',   'Furniture',   18500.00, 1),
  (1017, '2026-11-04', 'Hina Raza',     'hina@example.com',   'Multan',    'USB Hub',        'Electronics', 3500.00, 2),
  -- Two rows break first normal form on purpose: several products in one cell.
  (1018, '2026-03-27', 'Omar Siddiqui', 'omar@example.com',   'Karachi',   'Notebook A5, Gel Pen Set', 'Stationery',               750.00,  1),
  (1019, '2026-08-05', 'Hina Raza',     'hina@example.com',   'Multan',    'Desk Lamp, USB Hub',       'Home Office, Electronics', 6300.00, 1);