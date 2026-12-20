import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Connector } from "./db";
import { nextOrderId, placeOrder } from "./orders";
import type { RequestTenant } from "./tenant";
import { takeWriteSlot, userStateStub, type SavedOrder, type UserStateNamespace } from "./user-state";
import type { EventPublishEnv } from "./events";

const writerRoles = new Set(["owner", "admin", "member"]);

const ok = (text: string, structured: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text }],
  structuredContent: structured,
});

const fail = (text: string, structured?: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text }],
  structuredContent: structured ?? { error: text },
  isError: true as const,
});

function limited(message: string, retryAfterSeconds: number) {
  return fail(message, { error: message, retry_after_seconds: retryAfterSeconds, limit: 20 });
}

function orderText(order: SavedOrder, created: boolean): string {
  const verb = created ? "Created" : "Already saved";
  return `${verb} order ${order.order_id} on ${order.order_date} for ${order.customer_name} with ${order.lines.length} line(s). Total ${order.total} PKR.`;
}

function draftText(view: { customer_name: string; order_date: string; lines: Array<{ product_name: string; quantity: number }> }): string {
  if (!view.customer_name && view.lines.length === 0) return `The draft is empty. ${JSON.stringify(view)}`;
  return `Draft for ${view.customer_name || "(no customer)"} on ${view.order_date || "(no date)"} with ${view.lines.length} line(s). ${JSON.stringify(view)}`;
}

export async function submitDraft(
  env: { USER_STATE: UserStateNamespace } & EventPublishEnv,
  who: RequestTenant,
  open?: Connector,
): Promise<ReturnType<typeof ok> | ReturnType<typeof fail>> {
  const slot = await takeWriteSlot(env, who);
  if (!slot.ok) return limited(slot.message, slot.retryAfterSeconds);
  if (!writerRoles.has(who.role)) return fail("You cannot create orders for this company.");
  const stub = userStateStub(env, who);
  const draft = await stub.viewDraft();
  if (draft.submittedOrder && draft.lines.length === 0) {
    return ok(orderText(draft.submittedOrder, false), { ...draft.submittedOrder, created: false });
  }
  if (!draft.customer_name || draft.lines.length === 0) {
    return fail("The draft is empty. Add a customer and at least one product before submitting.");
  }
  let orderId = draft.reservedOrderId;
  if (!orderId) {
    const candidate = await nextOrderId(who, open);
    const reserved = await stub.reserveOrderId(candidate);
    if (reserved.submittedOrder && reserved.lines.length === 0) {
      return ok(orderText(reserved.submittedOrder, false), { ...reserved.submittedOrder, created: false });
    }
    orderId = reserved.reservedOrderId ?? candidate;
  }
  const placed = await placeOrder(who, {
    customer_name: draft.customer_name,
    order_date: draft.order_date || undefined,
    items: draft.lines,
    order_id: orderId,
  }, open, env);
  if (!placed.ok) {
    if (placed.error === "Could not create the order. Please try again.") await stub.clearReservation();
    return fail(placed.error);
  }
  try {
    await stub.completeSubmit(placed.order);
  } catch {
    return fail("The order was saved, but the draft was not cleared. Please try again. Retrying will not create a second order.");
  }
  return ok(orderText(placed.order, placed.created), { ...placed.order, created: placed.created });
}

export function registerDraftTools(
  server: McpServer,
  env: { USER_STATE: UserStateNamespace } & EventPublishEnv,
  who: RequestTenant,
  open?: Connector,
): void {
  server.registerTool(
    "add_to_draft",
    {
      description:
        "Add one line to my draft order, or set the customer and date on it. Use this when I am building an order over several messages and I am not ready to save it yet. The draft is kept for me until I submit it, clear it, or leave it untouched for a day. Do not send a company id or a price. The company is the signed-in one. product_name is stored as text. quantity is a whole number from 1 to 1000.",
      inputSchema: z.object({
        customer_name: z.string().min(1).max(200).optional().describe("Customer name to store on the draft. Exact text, any case."),
        order_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Order date, YYYY-MM-DD. Omit to leave the draft date unchanged."),
        product_name: z.string().min(1).max(200).optional().describe("Product name to add. Stored as text. The catalog is checked when the draft is submitted."),
        quantity: z.number().int().min(1).max(1000).optional().describe("How many of that product to add."),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (input) => {
      const slot = await takeWriteSlot(env, who);
      if (!slot.ok) return limited(slot.message, slot.retryAfterSeconds);
      if (!writerRoles.has(who.role)) return fail("You cannot change a draft for this company.");
      const hasLine = Boolean(input.product_name) || input.quantity !== undefined;
      if (hasLine && (!input.product_name || !input.quantity)) return fail("Send both product_name and quantity to add a line.");
      if (!input.customer_name && !input.order_date && !input.product_name) return fail("Send a customer, a date, or a product to add to the draft.");
      if (input.order_date && !/^\d{4}-\d{2}-\d{2}$/.test(input.order_date)) return fail("order_date is not a real date. Use YYYY-MM-DD.");
      try {
        const view = await userStateStub(env, who).addToDraft(input);
        return ok(draftText(view), view);
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (message.startsWith("Quantity")) return fail(message);
        console.error("add_to_draft failed");
        return fail("Could not update the draft. Please try again.");
      }
    },
  );

  server.registerTool(
    "view_draft",
    {
      description:
        "Show my draft order: the customer, the date, and each product line. Use this when I ask what is on the draft or before I submit it. It does not create an order and it does not change the draft. Do not send a company id. The draft belongs to the signed-in user in the signed-in company.",
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const view = await userStateStub(env, who).viewDraft();
        return ok(draftText(view), view);
      } catch {
        console.error("view_draft failed");
        return fail("Could not read the draft. Please try again.");
      }
    },
  );

  server.registerTool(
    "clear_draft",
    {
      description:
        "Delete my draft order. Use this when I want to start over and throw away the lines I have not submitted. It does not delete an order that was already saved. Do not send a company id.",
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async () => {
      const slot = await takeWriteSlot(env, who);
      if (!slot.ok) return limited(slot.message, slot.retryAfterSeconds);
      if (!writerRoles.has(who.role)) return fail("You cannot change a draft for this company.");
      try {
        const view = await userStateStub(env, who).clearDraft();
        return ok(`The draft is cleared. ${JSON.stringify(view)}`, view);
      } catch {
        console.error("clear_draft failed");
        return fail("Could not clear the draft. Please try again.");
      }
    },
  );

  server.registerTool(
    "submit_draft",
    {
      description:
        "Save my draft as one order for my company, then clear the draft. Use this when I ask to submit, place, or confirm the draft I have been building. Do not send a customer, a product, a price, or a company id: the draft already has the lines, and the company is the signed-in one. The role is checked again. If the order was saved but the draft was not cleared, call this again: it will not create a second order.",
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      try {
        return await submitDraft(env, who, open);
      } catch {
        console.error("submit_draft failed");
        return fail("Could not submit the draft. Please try again. Retrying will not create a second order if the first save succeeded.");
      }
    },
  );
}
