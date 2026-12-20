import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { eventListHtml, orderFormHtml, ordersTableHtml, salesChartHtml, taskStatusHtml } from "./generated/widget-html";

export const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form.html";
export const TASK_STATUS_URI = "ui://stockroom/task-status.html";
export const EVENT_LIST_URI = "ui://stockroom/event-list.html";

const widgets = [
  {
    name: "Orders table",
    uri: ORDERS_TABLE_URI,
    description:
      "Orders table for the signed-in company. Use it when the user wants to see a list of orders. The page shows only the rows the list_orders tool returned.",
    html: ordersTableHtml,
  },
  {
    name: "Sales chart",
    uri: SALES_CHART_URI,
    description:
      "Sales chart for the signed-in company. Use it when the user wants totals or a chart. The page shows only the summary the get_sales_summary tool returned.",
    html: salesChartHtml,
  },
  {
    name: "Order form",
    uri: ORDER_FORM_URI,
    description:
      "Order form for the signed-in company. The form calls create_order through the host. It cannot name a company. The server uses the signed-in company and checks the role again.",
    html: orderFormHtml,
  },
  {
    name: "Report task",
    uri: TASK_STATUS_URI,
    description:
      "Task status for a sales report. Shows the step progress, then the short finished summary. It renders text only.",
    html: taskStatusHtml,
  },
  {
    name: "Event list",
    uri: EVENT_LIST_URI,
    description:
      "Recent Events for the signed-in company. It renders event text only.",
    html: eventListHtml,
  },
];

export function registerWidgetResources(server: McpServer): void {
  for (const widget of widgets) {
    registerAppResource(server, widget.name, widget.uri, { description: widget.description }, async () => ({
      contents: [
        {
          uri: widget.uri,
          mimeType: RESOURCE_MIME_TYPE,
          text: widget.html,
        },
      ],
    }));
  }
}
