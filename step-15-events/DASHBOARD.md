# Cloudflare Dashboard Checks

Open the Cloudflare dashboard and choose the account that owns `learn-mcp-step-15`.

## Queues

1. Open **Workers & Pages → Queues**.
2. Open `learn-mcp-step-15-events`.
3. Confirm the consumer script is `learn-mcp-step-15`, batch size 10, max retries 3, and dead-letter queue `learn-mcp-step-15-events-dlq`.
4. Open `learn-mcp-step-15-events-dlq` and confirm its consumer script is `learn-mcp-step-15`.
5. Watch the main queue's message count and the DLQ after a real order event.

## Workflow

1. Open **Workers & Pages → Workflows**.
2. Open `learn-mcp-step-15-generate-sales-report`.
3. Confirm the script is `learn-mcp-step-15` and the class is `GenerateSalesReport`.
4. Start a report through `generate_sales_report` or `start_sales_report`, then watch the run status and steps.
