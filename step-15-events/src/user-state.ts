import { DurableObject } from "cloudflare:workers";
import { tenantObjectName } from "./tenant";

// One object per signed-in user. The name is org:<orgId>:user:<userId> from the
// verified token. A tool argument never chooses it, so two companies cannot share a draft.
export const WRITE_LIMIT = 20;
export const WINDOW_MS = 60_000;
export const DRAFT_STALE_MS = 24 * 60 * 60 * 1000;

export type DraftLine = {
  product_name: string;
  quantity: number;
};

export type SavedOrder = {
  order_id: number;
  order_date: string;
  customer_name: string;
  lines: Array<{ product_name: string; quantity: number; unit_price: string | number }>;
  total: string;
};

export type DraftRecord = {
  customer_name: string;
  order_date: string;
  lines: DraftLine[];
  updatedAt: number;
  idempotencyKey: string;
  reservedOrderId: number | null;
  submittedOrder: SavedOrder | null;
};

export type DraftView = {
  customer_name: string;
  order_date: string;
  lines: DraftLine[];
  reservedOrderId: number | null;
  submittedOrder: SavedOrder | null;
};

type RateWindow = {
  windowStart: number;
  count: number;
};

export type WriteSlot = {
  allowed: boolean;
  retryAfterSeconds: number;
  count: number;
};

export type EventSubscription = {
  event_type: "order.created" | "sales.threshold_reached";
  delivery: "poll" | "webhook";
  webhook_url?: string;
  webhook_secret?: string;
  subscription_id?: string;
  refresh_before?: string;
  created_at: number;
};

export type SalesThresholdState = {
  threshold: string;
  last_sent_month: string | null;
  last_sent_threshold: string | null;
};

export type UserStateNamespace = {
  idFromName(name: string): { toString(): string };
  get(id: { toString(): string }): UserState;
};

const DRAFT_KEY = "draft";
const RATE_KEY = "rate";
const EVENT_SUBSCRIPTIONS_KEY = "event-subscriptions";
const SALES_THRESHOLD_KEY = "sales-threshold";

function emptyDraft(now: number): DraftRecord {
  return {
    customer_name: "",
    order_date: "",
    lines: [],
    updatedAt: now,
    idempotencyKey: crypto.randomUUID(),
    reservedOrderId: null,
    submittedOrder: null,
  };
}

function viewOf(draft: DraftRecord | undefined): DraftView {
  if (!draft) {
    return { customer_name: "", order_date: "", lines: [], reservedOrderId: null, submittedOrder: null };
  }
  return {
    customer_name: draft.customer_name,
    order_date: draft.order_date,
    lines: draft.lines.map((line) => ({ product_name: line.product_name, quantity: line.quantity })),
    reservedOrderId: draft.reservedOrderId,
    submittedOrder: draft.submittedOrder,
  };
}

export function rateLimitMessage(retryAfterSeconds: number): string {
  const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
  return `The write limit is reached. You can try again in ${seconds} seconds. Retrying sooner will not work.`;
}

export function userStateStub(env: { USER_STATE: UserStateNamespace }, who: { orgId: string; userId: string }): UserState {
  const name = tenantObjectName(who);
  return env.USER_STATE.get(env.USER_STATE.idFromName(name));
}

export function companyStateStub(
  env: { USER_STATE: UserStateNamespace },
  orgId: string,
  userId: string,
): UserState {
  const name = tenantObjectName({ orgId, userId }, "company");
  return env.USER_STATE.get(env.USER_STATE.idFromName(name));
}

export async function takeWriteSlot(
  env: { USER_STATE: UserStateNamespace },
  who: { orgId: string; userId: string },
  now = Date.now(),
): Promise<{ ok: true } | { ok: false; message: string; retryAfterSeconds: number }> {
  const result = await userStateStub(env, who).consumeWrite(now);
  if (result.allowed) return { ok: true };
  return { ok: false, message: rateLimitMessage(result.retryAfterSeconds), retryAfterSeconds: result.retryAfterSeconds };
}

export class UserState extends DurableObject {
  async consumeWrite(now: number): Promise<WriteSlot> {
    // The whole read-and-increment stays in one storage transaction, so two
    // calls that arrive together cannot both read the same count.
    return this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<RateWindow>(RATE_KEY);
      if (!current || now - current.windowStart >= WINDOW_MS) {
        const fresh = { windowStart: now, count: 1 };
        await txn.put(RATE_KEY, fresh);
        return { allowed: true, retryAfterSeconds: 0, count: 1 };
      }
      if (current.count >= WRITE_LIMIT) {
        const retryAfterSeconds = Math.max(1, Math.ceil((current.windowStart + WINDOW_MS - now) / 1000));
        return { allowed: false, retryAfterSeconds, count: current.count };
      }
      const next = { windowStart: current.windowStart, count: current.count + 1 };
      await txn.put(RATE_KEY, next);
      return { allowed: true, retryAfterSeconds: 0, count: next.count };
    });
  }

  async viewDraft(): Promise<DraftView> {
    const draft = await this.ctx.storage.get<DraftRecord>(DRAFT_KEY);
    return viewOf(draft);
  }

  async addToDraft(input: { customer_name?: string; order_date?: string; product_name?: string; quantity?: number }, now = Date.now()): Promise<DraftView> {
    const draft = await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<DraftRecord>(DRAFT_KEY);
      const starting = !current || (current.lines.length === 0 && current.submittedOrder)
        ? emptyDraft(now)
        : current;
      const next: DraftRecord = {
        ...starting,
        lines: starting.lines.map((line) => ({ ...line })),
        updatedAt: now,
      };
      if (input.customer_name) next.customer_name = input.customer_name;
      if (input.order_date) next.order_date = input.order_date;
      if (input.product_name && input.quantity) {
        const existing = next.lines.find((line) => line.product_name === input.product_name);
        const quantity = input.quantity;
        if (existing && existing.quantity + quantity > 1000) throw new Error("Quantity must be at most 1000.");
        if (existing) existing.quantity += quantity;
        else next.lines.push({ product_name: input.product_name, quantity });
      }
      await txn.put(DRAFT_KEY, next);
      return next;
    });
    await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_STALE_MS);
    return viewOf(draft);
  }

  async clearDraft(): Promise<DraftView> {
    await this.ctx.storage.transaction(async (txn) => {
      await txn.delete(DRAFT_KEY);
    });
    await this.ctx.storage.deleteAlarm();
    return viewOf(undefined);
  }

  async reserveOrderId(candidate: number): Promise<DraftView> {
    const draft = await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<DraftRecord>(DRAFT_KEY);
      if (!current) return undefined;
      if (current.reservedOrderId) return current;
      const next = { ...current, reservedOrderId: candidate };
      await txn.put(DRAFT_KEY, next);
      return next;
    });
    return viewOf(draft);
  }

  async clearReservation(): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<DraftRecord>(DRAFT_KEY);
      if (!current || current.submittedOrder) return;
      await txn.put(DRAFT_KEY, { ...current, reservedOrderId: null });
    });
  }

  async completeSubmit(order: SavedOrder): Promise<DraftView> {
    const draft = await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<DraftRecord>(DRAFT_KEY);
      const next: DraftRecord = {
        ...(current ?? emptyDraft(Date.now())),
        lines: [],
        customer_name: "",
        order_date: "",
        reservedOrderId: order.order_id,
        submittedOrder: order,
        updatedAt: Date.now(),
      };
      await txn.put(DRAFT_KEY, next);
      return next;
    });
    await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_STALE_MS);
    return viewOf(draft);
  }

  async addEventSubscription(subscription: EventSubscription): Promise<EventSubscription[]> {
    return this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<EventSubscription[]>(EVENT_SUBSCRIPTIONS_KEY) ?? [];
      const next = current.filter((item) =>
        item.event_type !== subscription.event_type ||
        item.delivery !== subscription.delivery ||
        item.webhook_url !== subscription.webhook_url,
      );
      next.push(subscription);
      await txn.put(EVENT_SUBSCRIPTIONS_KEY, next);
      return next;
    });
  }

  async removeEventSubscription(eventType: EventSubscription["event_type"], webhookUrl?: string): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<EventSubscription[]>(EVENT_SUBSCRIPTIONS_KEY) ?? [];
      const next = current.filter((item) =>
        item.event_type !== eventType ||
        (webhookUrl !== undefined && item.webhook_url !== webhookUrl),
      );
      await txn.put(EVENT_SUBSCRIPTIONS_KEY, next);
    });
  }

  async getEventSubscriptions(): Promise<EventSubscription[]> {
    return await this.ctx.storage.get<EventSubscription[]>(EVENT_SUBSCRIPTIONS_KEY) ?? [];
  }

  async setSalesThreshold(threshold: string): Promise<SalesThresholdState> {
    return this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<SalesThresholdState>(SALES_THRESHOLD_KEY);
      const next = {
        threshold,
        last_sent_month: current?.last_sent_month ?? null,
        last_sent_threshold: current?.last_sent_threshold ?? null,
      };
      await txn.put(SALES_THRESHOLD_KEY, next);
      return next;
    });
  }

  async markThresholdSent(month: string, threshold: string): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<SalesThresholdState>(SALES_THRESHOLD_KEY);
      await txn.put(SALES_THRESHOLD_KEY, {
        threshold: current?.threshold ?? threshold,
        last_sent_month: month,
        last_sent_threshold: threshold,
      });
    });
  }

  async getSalesThresholdState(): Promise<SalesThresholdState> {
    return await this.ctx.storage.get<SalesThresholdState>(SALES_THRESHOLD_KEY) ??
      { threshold: "0", last_sent_month: null, last_sent_threshold: null };
  }

  // Cloudflare calls this when the alarm is due, even if no request is in flight.
  // With no draft left, it does not set another alarm, so an idle object is not woken forever.
  async alarm(now = Date.now()): Promise<void> {
    const draft = await this.ctx.storage.get<DraftRecord>(DRAFT_KEY);
    if (!draft || draft.lines.length === 0) {
      if (draft && draft.submittedOrder && now - draft.updatedAt < DRAFT_STALE_MS) {
        await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_STALE_MS);
        return;
      }
      if (draft) await this.ctx.storage.delete(DRAFT_KEY);
      await this.ctx.storage.deleteAlarm();
      return;
    }
    if (now - draft.updatedAt >= DRAFT_STALE_MS) {
      await this.ctx.storage.delete(DRAFT_KEY);
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_STALE_MS);
  }
}
