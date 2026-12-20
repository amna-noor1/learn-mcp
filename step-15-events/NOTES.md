Live testing

I connected https://learn-mcp-step-15.amna-noor.workers.dev/mcp in Claude and tested the events by hand.

- list_recent_events returned 0 events at first. After create_order (order 1046) it returned 1 event, order.created.
- I set the sales threshold to 0 PKR and created order 1047. list_recent_events then showed 3 events, including one sales.threshold_reached (month 2026-12, total 46500.00, threshold 0).
- I created order 1048. The count went from 3 to 4, which is one new order.created. The sales.threshold_reached event did not repeat for the same month and threshold.
- I created order 1049 with the order form. After the list_recent_events fix, the text result lists every event with its type, event ID and only the allowed fields: 4 order.created events (orders 1046 to 1049) and 1 sales.threshold_reached. No phone, address or other personal data is in the payloads.
- A wrong run id (00000000-0000-4000-8000-000000000000) returned "Report was not found for this company."
- Before the fix, list_recent_events returned only a count to the model, so Claude could not read the events. I fixed this so the text result now contains a compact list.
- I connected the same server in ChatGPT and called list_recent_events with limit 10. It listed the same 5 events with their types, event IDs and allowed fields (4 order.created and 1 sales.threshold_reached), and a wrong run id returned "Report was not found for this company."
- Live threshold set back to the default of 10,000 PKR after testing. I checked it with get_sales_threshold in Claude.

Not tested by hand: a second company (company isolation is covered by the automated tests only) and the Events methods events/list, events/poll and events/subscribe, because Claude does not support the Events extension and ChatGPT supports webhook delivery only.

Screenshots in this folder: claude.png to claude-13.png and chatgpt.png to chatgpt-7.png.

Practice: 1 B, 2 A, 3 D, 4 C, 5 B, 6 A, 7 D, 8 C, 9 B, 10 D

Reflection

I learned that an event should carry only small, useful fields and a unique event ID, and that the outbox pattern writes the event in the same transaction as the order, so an event is never lost and a rolled-back order never sends one.
The hard part was that the live database did not have the events table, so list_recent_events failed with "relation does not exist", and the model could only see a count of events; I found the migration had not been applied to the live database and fixed both by applying it there and returning a short list in the text result.
Next I will learn security hardening in step 16, and I will test Events again when Claude or ChatGPT support more delivery modes.



