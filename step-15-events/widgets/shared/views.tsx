import type { ReactNode } from "react";
import { cell, money, rowAmount, rowLabel, type BreakdownRow, type OrderRow, type ProductRow } from "./data";

export type ThemeName = "light" | "dark";
export type ViewStatus = "loading" | "ready" | "error" | "empty";

const ORDER_CAP = 20;
const BAR_CAP = 12;

function Screen({
  title,
  theme,
  children,
}: {
  title: string;
  theme: ThemeName;
  children: ReactNode;
}) {
  return (
    <section className={theme === "dark" ? "screen theme-dark" : "screen theme-light"}>
      <h1>{title}</h1>
      {children}
    </section>
  );
}

function StatusLine({ status, message }: { status: ViewStatus; message: string }) {
  if (status === "loading") return <p className="status">Loading…</p>;
  if (status === "error") return <p className="status error" role="alert">{message || "Something went wrong."}</p>;
  if (status === "empty") return <p className="status">{message || "Nothing to show for this company."}</p>;
  return null;
}

export function OrdersTableView({
  orders,
  status,
  message,
  theme,
}: {
  orders: OrderRow[];
  status: ViewStatus;
  message: string;
  theme: ThemeName;
}) {
  const rows = orders.slice(0, ORDER_CAP);
  return (
    <Screen title="Orders" theme={theme}>
      <StatusLine status={status} message={message} />
      {status === "ready" ? (
        <table>
          <thead>
            <tr>
              <th>Order</th>
              <th>Date</th>
              <th>Customer</th>
              <th>Total (PKR)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((order, index) => (
              <tr key={cell(order.order_id) || String(index)}>
                <td>{cell(order.order_id)}</td>
                <td>{cell(order.order_date)}</td>
                <td>{cell(order.customer)}</td>
                <td>{money(order.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {orders.length > ORDER_CAP ? <p>Showing the first {ORDER_CAP} orders. Ask for the next page.</p> : null}
    </Screen>
  );
}

export function SalesChartView({
  totals,
  breakdown,
  by,
  status,
  message,
  theme,
}: {
  totals: Record<string, unknown>;
  breakdown: Record<string, unknown>[];
  by: string;
  status: ViewStatus;
  message: string;
  theme: ThemeName;
}) {
  const bars = breakdown.slice(0, BAR_CAP);
  const peak = Math.max(...bars.map((row) => rowAmount(row)), 1);
  return (
    <Screen title="Sales" theme={theme}>
      <StatusLine status={status} message={message} />
      {status === "ready" ? (
        <>
          <p>
            {cell(totals.orders)} orders, {cell(totals.units)} units, {money(totals.revenue)} PKR. By {by}.
          </p>
          <ul className="bars">
            {bars.map((row, index) => {
              const label = rowLabel(row);
              const amount = rowAmount(row);
              const width = Math.max(2, Math.round((amount / peak) * 100));
              return (
                <li key={`${label}-${index}`}>
                  <span>{label}</span>
                  <span className="bar" style={{ width: `${width}%` }} />
                  <span>{money(row.revenue ?? row.units)}</span>
                </li>
              );
            })}
          </ul>
          {breakdown.length > BAR_CAP ? <p>Showing the first {BAR_CAP} bars.</p> : null}
        </>
      ) : null}
    </Screen>
  );
}

export function OrderFormView({
  products,
  status,
  message,
  theme,
  customerName,
  productName,
  quantity,
  orderDate,
  onCustomerName,
  onProductName,
  onQuantity,
  onOrderDate,
  onSubmit,
}: {
  products: ProductRow[];
  status: ViewStatus;
  message: string;
  theme: ThemeName;
  customerName: string;
  productName: string;
  quantity: string;
  orderDate: string;
  onCustomerName: (value: string) => void;
  onProductName: (value: string) => void;
  onQuantity: (value: string) => void;
  onOrderDate: (value: string) => void;
  onSubmit: () => void;
}) {
  return (
    <Screen title="New order" theme={theme}>
      {status === "loading" || status === "error" ? <StatusLine status={status} message={message} /> : null}
      {message && status === "ready" ? <p>{message}</p> : null}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <label>
          Customer name
          <input value={customerName} maxLength={200} onChange={(event) => onCustomerName(event.target.value)} />
        </label>
        <label>
          Product
          <select value={productName} onChange={(event) => onProductName(event.target.value)}>
            <option value="">Choose a product</option>
            {products.slice(0, 50).map((product) => {
              const name = cell(product.name);
              return (
                <option key={cell(product.product_id) || name} value={name}>
                  {name} ({money(product.unit_price)} PKR)
                </option>
              );
            })}
          </select>
        </label>
        <label>
          Quantity
          <input value={quantity} inputMode="numeric" onChange={(event) => onQuantity(event.target.value)} />
        </label>
        <label>
          Order date (optional)
          <input value={orderDate} placeholder="YYYY-MM-DD" onChange={(event) => onOrderDate(event.target.value)} />
        </label>
        <button type="submit">Create order</button>
      </form>
    </Screen>
  );
}

export type TaskSummary = {
  year?: unknown;
  order_count?: unknown;
  revenue?: unknown;
  by_month?: BreakdownRow[];
  by_product?: BreakdownRow[];
  by_customer?: BreakdownRow[];
};

export function TaskStatusView({
  taskId,
  taskStatus,
  progress,
  message,
  summary,
  status,
  theme,
}: {
  taskId: string;
  taskStatus: string;
  progress: number;
  message: string;
  summary: TaskSummary | null;
  status: ViewStatus;
  theme: ThemeName;
}) {
  const width = Math.max(0, Math.min(100, progress));
  const rows = [
    ...(summary?.by_month ?? []).map((row) => ({ label: rowLabel(row), amount: rowAmount(row) })),
    ...(summary?.by_product ?? []).map((row) => ({ label: rowLabel(row), amount: rowAmount(row) })),
    ...(summary?.by_customer ?? []).map((row) => ({ label: rowLabel(row), amount: rowAmount(row) })),
  ].slice(0, BAR_CAP);
  return (
    <Screen title="Report task" theme={theme}>
      <StatusLine status={status} message={message} />
      <p>{cell(taskId)}</p>
      <p>{cell(taskStatus)}</p>
      <p>{cell(message)}</p>
      <p className="bar" style={{ width: `${width}%` }}>{width}%</p>
      {summary ? (
        <p>
          {cell(summary.year)} · {cell(summary.order_count)} orders · {cell(summary.revenue)}
        </p>
      ) : null}
      {rows.length > 0 ? (
        <ul className="bars">
          {rows.map((row, index) => (
            <li key={row.label || String(index)}>
              <span>{row.label}</span>
              <span>{row.amount}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Screen>
  );
}
