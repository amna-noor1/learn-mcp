import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../shared/theme.css";
import { asRows, type OrderRow } from "../shared/data";
import { useWidget } from "../shared/host";
import { OrdersTableView } from "../shared/views";

function OrdersTable() {
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [ready, setReady] = useState(false);
  const { isConnected, error, toolError, theme } = useWidget("OrdersTable", (result) => {
    setOrders(asRows(result.data.orders, 20));
    setReady(true);
  });
  const status = error || toolError ? "error" : !isConnected || !ready ? "loading" : orders.length === 0 ? "empty" : "ready";
  const message = error?.message || toolError || "No orders for this company.";
  return <OrdersTableView orders={orders} status={status} message={message} theme={theme} />;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<OrdersTable />);
