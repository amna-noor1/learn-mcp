// Shared skill. No company names, targets, or figures. The test checks this
// string matches the versioned SKILL.md beside it.
export const MONTHLY_SALES_REVIEW = `---
name: monthly-sales-review
description: Prepare a short monthly sales review for the signed-in company. Use when someone asks for a monthly review, last month, or a narrative with recommendations.
---

# Monthly sales review

This skill holds no company figures. Read every number from the signed-in company's tools.

1. Call get_sales_summary so the host can show the SalesChart widget. Use it for totals and the breakdown.
2. Call list_orders for the same period, one page at a time, so the host can show the OrdersTable widget.
3. Write a short narrative: what the totals say, which orders stand out, and two recommendations.
4. Use only tools that are already limited to the signed-in company. Do not ask for a company id and do not invent numbers.
`;
