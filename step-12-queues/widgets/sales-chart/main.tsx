import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../shared/theme.css";
import { asRows, cell } from "../shared/data";
import { useWidget } from "../shared/host";
import { SalesChartView } from "../shared/views";

function SalesChart() {
  const [totals, setTotals] = useState<Record<string, unknown>>({});
  const [breakdown, setBreakdown] = useState<Record<string, unknown>[]>([]);
  const [by, setBy] = useState("product");
  const [ready, setReady] = useState(false);
  const { isConnected, error, toolError, theme } = useWidget("SalesChart", (result) => {
    const nextTotals = result.data.totals;
    setTotals(nextTotals && typeof nextTotals === "object" ? (nextTotals as Record<string, unknown>) : {});
    setBreakdown(asRows(result.data.breakdown, 12));
    setBy(cell(result.data.by) || "product");
    setReady(true);
  });
  const status = error || toolError ? "error" : !isConnected || !ready ? "loading" : breakdown.length === 0 ? "empty" : "ready";
  const message = error?.message || toolError || "No sales to chart for this company.";
  return <SalesChartView totals={totals} breakdown={breakdown} by={by} status={status} message={message} theme={theme} />;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<SalesChart />);
