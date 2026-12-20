import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OrdersTableView, OrderFormView, SalesChartView, TaskStatusView } from "../../widgets/shared/views";

const HOSTILE = "<img src=x onerror=alert(1)>";

describe("widget text", () => {
  it("renders a hostile customer name as text", () => {
    const html = renderToStaticMarkup(
      <OrdersTableView
        orders={[{ order_id: 1, order_date: "2026-12-01", customer: HOSTILE, total: 10 }]}
        status="ready"
        message=""
        theme="light"
      />,
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain("theme-light");
  });

  it("renders a hostile product name as text on the form and the chart", () => {
    const chart = renderToStaticMarkup(
      <SalesChartView
        totals={{ orders: 1, units: 1, revenue: 10 }}
        breakdown={[{ product: HOSTILE, revenue: 10 }]}
        by="product"
        status="ready"
        message=""
        theme="dark"
      />,
    );
    expect(chart).not.toContain("<img");
    expect(chart).toContain("&lt;img");
    expect(chart).toContain("theme-dark");

    const form = renderToStaticMarkup(
      <OrderFormView
        products={[{ product_id: 1, name: HOSTILE, unit_price: 10, category: "Stationery" }]}
        status="ready"
        message=""
        theme="light"
        customerName=""
        productName=""
        quantity="1"
        orderDate=""
        onCustomerName={() => undefined}
        onProductName={() => undefined}
        onQuantity={() => undefined}
        onOrderDate={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(form).not.toContain("<img");
    expect(form).toContain("&lt;img");
  });

  it("renders hostile report text as plain text", () => {
    const html = renderToStaticMarkup(
      <TaskStatusView
        taskId="11111111-1111-4111-8111-111111111111"
        taskStatus="completed"
        progress={100}
        message={HOSTILE}
        summary={{ year: 2026, order_count: 1, revenue: "10.00", by_product: [{ product: HOSTILE, revenue: "10.00" }] }}
        status="ready"
        theme="light"
      />,
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain("100%");
  });

  it("keeps widget source free of innerHTML and client-specific APIs", () => {
    const root = path.resolve("widgets");
    const files: string[] = [];
    function walk(dir: string) {
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        if (fs.statSync(full).isDirectory()) walk(full);
        else if (/\.(tsx|ts|css|html)$/.test(name)) files.push(full);
      }
    }
    walk(root);
    const source = files.map((file) => fs.readFileSync(file, "utf8")).join("\n");
    expect(source).not.toMatch(/innerHTML/);
    expect(source).not.toMatch(/window\.openai/);
    expect(source).not.toMatch(/dangerouslySetInnerHTML/);
    const form = fs.readFileSync(path.resolve("widgets/order-form/main.tsx"), "utf8");
    expect(form).toContain('name: "create_order"');
    expect(form).toContain("callServerTool");
    expect(form).not.toMatch(/org_id|orgId|organizationId/);
  });
});
