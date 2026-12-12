// Tool results always include text. structuredContent is the same data for the widget.
export type WidgetResult = {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown> | null;
};

export type OrderRow = {
  order_id?: unknown;
  order_date?: unknown;
  customer?: unknown;
  total?: unknown;
};

export type BreakdownRow = Record<string, unknown>;

export type ProductRow = {
  product_id?: unknown;
  name?: unknown;
  unit_price?: unknown;
  category?: unknown;
};

export function readWidgetResult(result: WidgetResult): {
  text: string;
  data: Record<string, unknown>;
  isError: boolean;
} {
  const text = result.content?.find((block) => block.type === "text")?.text ?? "";
  const data =
    result.structuredContent && typeof result.structuredContent === "object"
      ? result.structuredContent
      : {};
  return { text, data, isError: result.isError === true };
}

export function asRows(value: unknown, limit: number): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((row) => row && typeof row === "object").slice(0, limit) as Record<string, unknown>[];
}

export function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

export function money(value: unknown): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return cell(value);
  return amount.toFixed(2);
}

export function rowLabel(row: BreakdownRow): string {
  return cell(row.product ?? row.month ?? row.customer ?? row.category ?? row.name);
}

export function rowAmount(row: BreakdownRow): number {
  const revenue = Number(row.revenue);
  if (Number.isFinite(revenue)) return revenue;
  const units = Number(row.units);
  if (Number.isFinite(units)) return units;
  return 0;
}
