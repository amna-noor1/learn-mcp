Live MCP URL: https://learn-mcp-step-05.amna-noor.workers.dev/mcp

# Step 05 Notes

## What I built
A Neon Postgres database with a sales schema, built by numbered migrations in `db/migrations/`. A small runner (`npm run migrate`) applies each file once, in order, and remembers which ones ran in `public.schema_migrations`. The connection string lives in `.dev.vars` locally and in a Wrangler secret (DATABASE_URL) on the deployed Worker, and git ignores `.dev.vars`.

On top of the database, the sign-in from step 4 (Better Auth with D1) protects /mcp, and three read-only tools read from Neon: describe_schema, answer_business_question and compare_designs.

## The flat spreadsheet and its anomalies
`staging.flat_sales` has one row per order line and repeats the customer's name, email and city and the product's name, category and price on every row.
- Update anomaly: Ayesha Khan appears with two cities (Karachi on 3 rows, Lahore on 2), because she moved and only the new rows changed.
- Insert anomaly: I could not add a product nobody had bought yet. The insert failed with a not-null error on `order_id`, because a product has no row of its own.
- Delete anomaly: deleting an order row also deletes everything it says about the customer and the products.

## First normal form (0002)
Rule: one value per cell, and a key that identifies each row.
Broken by: orders 1018 and 1019 had two products in one cell (for example "Desk Lamp, USB Hub"), with price and category mixed together.
Fix: `staging.sales_1nf`, one row per product per order, key (org_id, order_id, product_name). 23 rows.

## Second normal form (0003)
Rule: every column depends on the whole key.
Broken by: customer columns and the order date depend on the order only, and category and unit price depend on the product only. Only quantity depends on both.
Fix: `orders_2nf`, `products_2nf` and `order_items_2nf`. The total revenue was 158150.00 before and after.

## Third normal form (0004)
Rule: no column depends on another non-key column.
Broken by: the customer's city depends on the customer, not on the order, and the category name depends on the category.
Fix: the final tables in the `sales` schema: `categories`, `customers`, `products`, `orders`, `order_items`. Every table has `org_id` in its key, and every foreign key includes `org_id`, so a row can never point at another company's row. Constraints: NOT NULL, UNIQUE (email, product name, category name), CHECK (quantity > 0, price >= 0).
Result: Ayesha Khan has one row and one city. The total is still 158150.00.
After 3NF I also inserted a category (Accessories) with no products and no orders. That worked, so the insert anomaly is gone.

## A copy on purpose
`order_items.unit_price` repeats the product price. That breaks 3NF deliberately: the price at the time of the sale must not change when the catalog price changes later.

## Decisions I made
- Ayesha's city: I kept Lahore, because it comes from her newest order. In a real business I would ask the customer. The normalized design keeps only her current city, not the history of her moves. Keeping the history would need a dated address table.
- The model never writes SQL. answer_business_question takes only a question name from a fixed list of ten and a small row limit, and every query is a fixed, parameterized statement that I reviewed.

## ER diagram
```mermaid
erDiagram
  categories ||--o{ products : has
  customers ||--o{ orders : places
  orders ||--o{ order_items : contains
  products ||--o{ order_items : "sold as"
  categories { text org_id PK, int category_id PK, text name }
  customers { text org_id PK, int customer_id PK, text name, text email, text city }
  products { text org_id PK, int product_id PK, text name, int category_id FK, numeric unit_price }
  orders { text org_id PK, int order_id PK, int customer_id FK, date order_date }
  order_items { text org_id PK, int order_id PK, int product_id PK, int quantity, numeric unit_price }
```

## The tools
- describe_schema: reads the tables, columns and keys from the database catalogs (fixed queries). My first version put the columns only in structuredContent, and Claude could not see them, so it guessed. I added the columns and rules to the text as well, and the next answer was correct.
- answer_business_question: one of ten named questions, each a fixed parameterized query.
- compare_designs: runs the same question on the flat spreadsheet and on the normalized tables (customer_cities and revenue_by_category). It showed Ayesha in two cities in the spreadsheet and in one city in the normalized tables.

## Tenant isolation
Every query is scoped with `where org_id = $1`. The company comes from the sign-in database (the member table) for the signed-in user, never from a tool argument. The demo data is stored under org_id 'demo', and a seed script (`db/seed.mjs`) copies it into the signed-in company inside one transaction. It refuses to copy twice. Row-level security in the database comes in step 6, so for now the isolation depends on the server always adding org_id to the query.

## Checks I did by hand
- Row counts after each step (19 orders, 6 products, 23 items, 5 customers, 4 categories) and the total revenue 158150.00 after every normal form.
- Office Chair: 1 + 2 + 1 + 1 = 5 units, 5 x 18,500 = 92,500, which is what both Claude and ChatGPT showed.

## Screenshots
claude.png: Claude shows the schema from describe_schema. claude-2.png: Claude answers business questions. chatgpt.png: ChatGPT lists the top products from my server.

## What I did not do (honest list)
- The server opens one connection to Neon per tool call. Hyperdrive and pooling come in step 6.
- No automated tests yet, only manual checks.
- Migrations only go forward, there are no down steps.
- No row-level security yet (step 6).

- What I learned: I learned why a flat spreadsheet goes wrong. In my data Ayesha Khan showed two cities, because the same fact was typed on many rows. I then split the data in three steps (1NF, 2NF, 3NF) until each fact lived in one table, and the total revenue stayed 158150.00 the whole time, so nothing was lost. I also learned that every table in my design carries org_id in its keys, so one company's rows cannot point at another company's rows.
- What was hard and how I got past it: The hardest part was that describe_schema returned the columns only in structuredContent, so Claude could see only the table names and had to guess the rest. I found it by reading Claude's answer, put the columns and rules into the text as well, and redeployed, and then the answer was correct. I also made mistakes while setting up: a connection string and a secret ended up in a chat by accident, so I created new ones and replaced them, and I put a file in the wrong folder once and moved it. I used AI to help write the code and the SQL, and I checked the results myself with row counts, the total and the Office Chair numbers.
- What I will learn next on my own: I will learn how Postgres row-level security works in step 6, so the database itself keeps each company's data apart and the server does not have to remember to add org_id to every query.