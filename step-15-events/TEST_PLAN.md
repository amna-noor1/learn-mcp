# Step 15 Event Test Plan

Use the live connector URL: `https://learn-mcp-step-15.amna-noor.workers.dev/mcp`.

## Claude prompt

Paste this in Claude after connecting the server:

```text
Create an order for Ayesha Khan with one Notebook A5, quantity 1.
Then call list_recent_events with limit 10 and tell me the latest order.created event.
```

Expected: one order is created, `list_recent_events` returns an `order.created` occurrence with only `order_id`, `total`, and `customer_name`.

## ChatGPT prompt

Paste this in ChatGPT after connecting the server:

```text
Set the sales threshold to 0 PKR. Create an order for Ayesha Khan with one Notebook A5, quantity 1. Then call list_recent_events and report the sales.threshold_reached event.
```

Expected: the order creates `order.created`; the monthly total crosses 0, so `sales.threshold_reached` is written once for the current month and threshold.

## Threshold does not repeat

In the same chat, send:

```text
Create another order for Ayesha Khan with one Notebook A5, quantity 1. Call list_recent_events and count sales.threshold_reached events for the current month and threshold. It must still be one.
```

Expected: a second order creates another `order.created`, but no second `sales.threshold_reached` for the same month and threshold.

## Wrong company

Connect the server as company A and create an order. Then connect as company B and call `list_recent_events`.

Expected: company B sees no company A event. It sees only events for its own company.

## Wrong ID

Call `get_report_status` with a made-up report id:

```text
Call get_report_status with report_id "not-a-real-report-id" and tell me the error.
```

Expected: the server returns the same not-found answer as an unknown id, and does not expose another company's data.

## Subscription check

For a client that supports Events, call `events/list`, then `events/poll` with `cursor: null`. For webhook, call `events/subscribe` with a valid HTTPS URL and a `whsec_` secret. Do not use a private or loopback URL.

Expected: `events/list` describes both event types; a first poll returns no events and a fresh cursor; later polls return the same event occurrences as `list_recent_events`.
