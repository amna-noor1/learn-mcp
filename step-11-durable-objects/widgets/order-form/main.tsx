import type { App } from "@modelcontextprotocol/ext-apps";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import "../shared/theme.css";
import { asRows, cell, readWidgetResult, type ProductRow, type WidgetResult } from "../shared/data";
import { useWidget } from "../shared/host";
import { OrderFormView } from "../shared/views";

function productsFrom(data: Record<string, unknown>): ProductRow[] {
  return asRows(data.products, 50);
}

async function loadProducts(app: App) {
  const result = await app.callServerTool({ name: "list_products", arguments: {} });
  return productsFrom(readWidgetResult(result as WidgetResult).data);
}

function OrderForm() {
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [customerName, setCustomerName] = useState("");
  const [productName, setProductName] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [orderDate, setOrderDate] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const { app, isConnected, error, toolError, theme } = useWidget("OrderForm", (result) => {
    const rows = productsFrom(result.data);
    if (rows.length > 0) setProducts(rows);
    if (result.data.status === "needs_input") setNote("Choose a customer and a product. Nothing has been created yet.");
    else if (result.data.order_id) setNote(result.text);
  });

  async function submit() {
    if (!app) return;
    const parsedQuantity = Number(quantity);
    if (!customerName.trim() || !productName || !Number.isInteger(parsedQuantity) || parsedQuantity < 1) {
      setFormError("Enter a customer, choose a product, and use a quantity of at least 1.");
      return;
    }
    setBusy(true);
    setFormError("");
    try {
      const arguments_: Record<string, unknown> = {
        customer_name: customerName.trim(),
        items: [{ product_name: productName, quantity: parsedQuantity }],
      };
      if (orderDate.trim()) arguments_.order_date = orderDate.trim();
      const result = await app.callServerTool({ name: "create_order", arguments: arguments_ });
      const parsed = readWidgetResult(result as WidgetResult);
      if (parsed.isError) setFormError(parsed.text || "Could not create the order.");
      else setNote(parsed.text);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Could not create the order.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!app || !isConnected) return;
    let cancelled = false;
    loadProducts(app)
      .then((rows) => {
        if (cancelled) return;
        setProducts((current) => (current.length > 0 ? current : rows));
      })
      .catch((cause: unknown) => {
        if (!cancelled) setFormError(cause instanceof Error ? cause.message : "Could not load products.");
      });
    return () => {
      cancelled = true;
    };
  }, [app, isConnected]);

  const status = error || toolError || formError ? "error" : !isConnected || busy ? "loading" : "ready";
  const message = error?.message || toolError || formError || note;
  return (
    <OrderFormView
      products={products}
      status={status}
      message={message}
      theme={theme}
      customerName={customerName}
      productName={productName}
      quantity={quantity}
      orderDate={orderDate}
      onCustomerName={setCustomerName}
      onProductName={setProductName}
      onQuantity={setQuantity}
      onOrderDate={setOrderDate}
      onSubmit={() => void submit()}
    />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<OrderForm />);
