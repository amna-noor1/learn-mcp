import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type Connector } from "./db";
import { EVENT_LIST_URI } from "./app-widgets";
import {
  companyStateStub,
  takeWriteSlot,
  type EventSubscription,
  type UserStateNamespace,
} from "./user-state";
import type { RequestTenant, TenantEnvelope } from "./tenant";

export const EVENTS_QUEUE = "learn-mcp-step-15-events";
export const EVENTS_DLQ = "learn-mcp-step-15-events-dlq";

export type EventQueueBinding = {
  send(body: EventQueueMessage): Promise<void>;
};

export type EventPublishEnv = {
  EVENTS_QUEUE?: EventQueueBinding;
  USER_STATE?: UserStateNamespace;
};

export type EventEnv = {
  EVENTS_QUEUE: EventQueueBinding;
  USER_STATE: UserStateNamespace;
};

export type EventQueueMessage = {
  kind: "event";
  event: EventOccurrence;
  attempt: number;
};

export type EventQueueBatch = {
  queue: string;
  messages: Array<{
    body: EventQueueMessage;
    ack(): void;
    retry(): void;
  }>;
};

const ok = (text: string, structured: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text }],
  structuredContent: structured,
});

const fail = (text: string, structured?: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text }],
  structuredContent: structured ?? { error: text },
  isError: true as const,
});

const limited = (message: string, retryAfterSeconds: number) => fail(message, {
  error: message,
  retry_after_seconds: retryAfterSeconds,
  limit: 20,
});

const TenantMetaSchema = z.custom<{ tenant: TenantEnvelope }>((value) => {
  if (!value || typeof value !== "object" || !("tenant" in value)) return false;
  const tenant = (value as { tenant?: unknown }).tenant;
  return Boolean(
    tenant &&
    typeof tenant === "object" &&
    "orgId" in tenant &&
    "userId" in tenant &&
    "requestId" in tenant,
  );
});

export const EventOccurrenceSchema = z.object({
  eventId: z.string().uuid(),
  name: z.enum(["order.created", "sales.threshold_reached"]),
  timestamp: z.string().datetime(),
  data: z.union([
    z.object({
      order_id: z.number().int().positive(),
      total: z.string(),
      customer_name: z.string().min(1).max(200),
    }),
    z.object({
      month: z.string().regex(/^\d{4}-\d{2}$/),
      total: z.string(),
      threshold: z.string(),
    }),
  ]),
  cursor: z.string().nullable(),
  _meta: TenantMetaSchema.optional(),
});

export type EventOccurrence = z.infer<typeof EventOccurrenceSchema>;

function compactRecentEvent(event: unknown): Record<string, string | number> | null {
  const parsed = EventOccurrenceSchema.safeParse(event);
  if (!parsed.success) {
    return null;
  }

  const value = parsed.data;
  if (value.name === "order.created" && "order_id" in value.data) {
    return {
      event_type: value.name,
      event_id: value.eventId,
      order_id: value.data.order_id,
      total: value.data.total,
      customer_name: value.data.customer_name,
    };
  }
  if (value.name !== "sales.threshold_reached" || !("month" in value.data)) return null;
  return {
    event_type: value.name,
    event_id: value.eventId,
    month: value.data.month,
    total: value.data.total,
    threshold: value.data.threshold,
  };
}

const EVENT_TYPES = [
  {
    name: "order.created",
    title: "Order created",
    description: "A new order was created for this company.",
    delivery: ["poll", "webhook"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: {
      type: "object",
      required: ["order_id", "total", "customer_name"],
      properties: {
        order_id: { type: "integer", minimum: 1 },
        total: { type: "string" },
        customer_name: { type: "string", minLength: 1, maxLength: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "sales.threshold_reached",
    title: "Sales threshold reached",
    description: "A monthly sales total crossed the configured threshold.",
    delivery: ["poll", "webhook"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: {
      type: "object",
      required: ["month", "total", "threshold"],
      properties: {
        month: { type: "string", pattern: "^\\d{4}-\\d{2}$" },
        total: { type: "string" },
        threshold: { type: "string" },
      },
      additionalProperties: false,
    },
  },
] as const;

function eventMeta(envelope: TenantEnvelope): { tenant: TenantEnvelope } {
  return { tenant: envelope };
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  return (
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 0
  );
}

export function validateWebhookUrl(url: string): { ok: true } | { ok: false; reason: string } {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return { ok: false, reason: "Webhook URL must use HTTPS." };
    if (parsed.username || parsed.password) return { ok: false, reason: "Webhook URL cannot contain credentials." };
    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === "localhost" ||
      hostname === "::1" ||
      hostname.includes(":") ||
      hostname.endsWith(".local") ||
      hostname.endsWith(".internal") ||
      hostname.endsWith(".localhost") ||
      hostname.endsWith(".home") ||
      hostname.endsWith(".lan") ||
      isPrivateIpv4(hostname)
    ) {
      return { ok: false, reason: "Webhook URL cannot point to a private or local address." };
    }
    const redirectParam = [...parsed.searchParams.keys()].find((key) =>
      ["redirect", "redirect_uri", "return_to"].includes(key.toLowerCase()),
    );
    if (redirectParam) return { ok: false, reason: "Webhook URL cannot contain a redirect parameter." };
    return { ok: true };
  } catch {
    return { ok: false, reason: "Invalid webhook URL." };
  }
}

function parseWebhookSecret(secret: string): Uint8Array | null {
  if (!secret.startsWith("whsec_")) return null;
  try {
    const binary = atob(secret.slice(6));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return bytes.length >= 24 && bytes.length <= 64 ? bytes : null;
  } catch {
    return null;
  }
}

async function webhookSignature(secret: string, eventId: string, timestamp: string, body: string): Promise<string> {
  const keyBytes = parseWebhookSecret(secret);
  if (!keyBytes) throw new Error("Invalid webhook secret");
  const key = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(keyBytes).buffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${eventId}.${timestamp}.${body}`));
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(signature)))}`;
}

async function subscriptionId(orgId: string, url: string, name: string, args: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${orgId}:${url}:${name}:${args}`));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

export async function subscribeToEvent(
  env: EventEnv,
  who: RequestTenant,
  eventType: "order.created" | "sales.threshold_reached",
  delivery: "poll" | "webhook",
  webhookUrl?: string,
  webhookSecret?: string,
): Promise<ReturnType<typeof ok> | ReturnType<typeof fail>> {
  const slot = await takeWriteSlot(env, who);
  if (!slot.ok) return limited(slot.message, slot.retryAfterSeconds);
  if (delivery === "webhook") {
    if (!webhookUrl || !webhookSecret) return fail("Webhook delivery requires webhook_url and webhook_secret.");
    const validation = validateWebhookUrl(webhookUrl);
    if (!validation.ok) return fail(validation.reason);
    if (!parseWebhookSecret(webhookSecret)) return fail("webhook_secret must be whsec_ plus 24-64 base64 bytes.");
  }
  const stub = companyStateStub(env, who.orgId, who.userId);
  const subscription: EventSubscription = {
    event_type: eventType,
    delivery,
    webhook_url: delivery === "webhook" ? webhookUrl : undefined,
    webhook_secret: delivery === "webhook" ? webhookSecret : undefined,
    created_at: Date.now(),
  };
  await stub.addEventSubscription(subscription);
  return ok(`Subscribed to ${eventType} with ${delivery} delivery.`, { event_type: eventType, delivery });
}

export async function unsubscribeFromEvent(
  env: EventEnv,
  who: RequestTenant,
  eventType: "order.created" | "sales.threshold_reached",
  webhookUrl?: string,
): Promise<ReturnType<typeof ok> | ReturnType<typeof fail>> {
  const slot = await takeWriteSlot(env, who);
  if (!slot.ok) return limited(slot.message, slot.retryAfterSeconds);
  await companyStateStub(env, who.orgId, who.userId).removeEventSubscription(eventType, webhookUrl);
  return ok(`Unsubscribed from ${eventType}.`, { event_type: eventType });
}

export async function listSubscriptions(env: EventEnv, who: RequestTenant) {
  const subscriptions = await companyStateStub(env, who.orgId, who.userId).getEventSubscriptions();
  return ok(`Current subscriptions: ${subscriptions.length}.`, { subscriptions });
}

export async function setSalesThreshold(
  env: EventEnv,
  who: RequestTenant,
  threshold: string,
  open?: Connector,
) {
  const slot = await takeWriteSlot(env, who);
  if (!slot.ok) return limited(slot.message, slot.retryAfterSeconds);
  if (!/^\d+(\.\d{1,2})?$/.test(threshold)) return fail("Threshold must be a positive number with up to 2 decimal places.");
  await forTenant(who.connectionString, who.orgId, async (db) => {
    await db.query(
      `insert into sales.threshold_config (org_id, threshold)
       values ($1, $2)
       on conflict (org_id) do update set threshold = $2, updated_at = now()`,
      [who.orgId, threshold],
    );
  }, open);
  await companyStateStub(env, who.orgId, who.userId).setSalesThreshold(threshold);
  return ok(`Sales threshold set to ${threshold} PKR.`, { threshold });
}

export async function getSalesThreshold(env: EventEnv, who: RequestTenant) {
  const state = await companyStateStub(env, who.orgId, who.userId).getSalesThresholdState();
  return ok(`Current threshold: ${state.threshold} PKR.`, state);
}

export async function listRecentEvents(
  env: EventEnv,
  who: RequestTenant,
  limit = 20,
  open?: Connector,
) {
  const events = await forTenant(who.connectionString, who.orgId, async (db) => {
    const result = await db.query(
      `select payload
       from sales.events_outbox
       where org_id = $1
       order by created_at desc
       limit $2`,
      [who.orgId, limit],
    );
    return result.rows.map((row) => row.payload);
  }, open);
  const compact = events.map(compactRecentEvent).filter((event) => event !== null);
  const text = `Found ${events.length} recent event(s) for this company.\n${JSON.stringify(compact)}`;
  return ok(text, { events });
}

export async function writeEventOutbox(
  db: { query(text: string, params?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }> },
  orgId: string,
  event: EventOccurrence,
): Promise<boolean> {
  const result = await db.query(
    `insert into sales.events_outbox (org_id, event_id, event_type, payload, created_at)
     values ($1, $2, $3, $4::jsonb, $5::timestamptz)
     on conflict (org_id, event_id) do nothing
     returning event_id`,
    [orgId, event.eventId, event.name, JSON.stringify(event), event.timestamp],
  );
  return result.rows.length === 1;
}

export async function writeOrderCreatedEvent(
  db: { query(text: string, params?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }> },
  orgId: string,
  envelope: TenantEnvelope,
  orderId: number,
  total: string,
  customerName: string,
): Promise<EventOccurrence> {
  const event: EventOccurrence = {
    eventId: crypto.randomUUID(),
    name: "order.created",
    timestamp: new Date().toISOString(),
    data: { order_id: orderId, total, customer_name: customerName },
    cursor: null,
    _meta: eventMeta(envelope),
  };
  await writeEventOutbox(db, orgId, event);
  return event;
}

export async function checkAndWriteThresholdEvent(
  db: { query(text: string, params?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }> },
  orgId: string,
  envelope: TenantEnvelope,
  month: string,
  total: string,
  threshold: string,
): Promise<EventOccurrence | null> {
  const state = await db.query(
    `insert into sales.threshold_state (org_id, month, threshold, last_sent_at)
     values ($1, $2, $3, now())
     on conflict (org_id, month, threshold) do nothing
     returning threshold`,
    [orgId, month, threshold],
  );
  if (state.rows.length === 0 || Number(total) < Number(threshold)) return null;
  const event: EventOccurrence = {
    eventId: crypto.randomUUID(),
    name: "sales.threshold_reached",
    timestamp: new Date().toISOString(),
    data: { month, total, threshold },
    cursor: null,
    _meta: eventMeta(envelope),
  };
  const inserted = await writeEventOutbox(db, orgId, event);
  return inserted ? event : null;
}

export async function handleEventDelivery(batch: EventQueueBatch, env: EventEnv): Promise<void> {
  for (const message of batch.messages) {
    try {
      const body = message.body;
      if (!body || body.kind !== "event") {
        message.ack();
        continue;
      }
      const event = EventOccurrenceSchema.parse(body.event);
      const tenant = event._meta?.tenant;
      if (!tenant) {
        message.ack();
        continue;
      }
      const subscriptions = await companyStateStub(env, tenant.orgId, tenant.userId).getEventSubscriptions();
      const matching = subscriptions.filter((subscription) => subscription.event_type === event.name);
      for (const subscription of matching) {
        if (subscription.delivery !== "webhook" || !subscription.webhook_url || !subscription.webhook_secret) continue;
        const validation = validateWebhookUrl(subscription.webhook_url);
        if (!validation.ok) throw new Error(validation.reason);
        const payload = JSON.stringify(event);
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const signature = await webhookSignature(subscription.webhook_secret, event.eventId, timestamp, payload);
        const response = await fetch(subscription.webhook_url, {
          method: "POST",
          redirect: "manual",
          headers: {
            "content-type": "application/json",
            "X-MCP-Subscription-Id": subscription.subscription_id ?? "",
            "Standard-Webhooks-Id": event.eventId,
            "Standard-Webhooks-Timestamp": timestamp,
            "Standard-Webhooks-Signature": signature,
          },
          body: payload,
        });
        if (response.status < 200 || response.status >= 300) throw new Error(`Webhook returned ${response.status}`);
      }
      message.ack();
    } catch (error) {
      console.error("event delivery failed", error instanceof Error ? error.message : error);
      if (message.body.attempt >= 3) message.ack();
      else message.retry();
    }
  }
}

export async function handleEventDlq(batch: EventQueueBatch): Promise<void> {
  for (const message of batch.messages) {
    console.error("event moved to DLQ", message.body?.event?.eventId);
    message.ack();
  }
}

export function registerEventTools(
  server: McpServer,
  env: EventEnv,
  who: RequestTenant,
  open?: Connector,
): void {
  server.registerTool(
    "subscribe_to_event",
    {
      description: "Subscribe this company to order.created or sales.threshold_reached. Poll is the fallback; webhook requires HTTPS, a valid whsec_ secret, and no private address.",
      inputSchema: z.object({
        event_type: z.enum(["order.created", "sales.threshold_reached"]),
        delivery: z.enum(["poll", "webhook"]),
        webhook_url: z.string().url().optional(),
        webhook_secret: z.string().optional(),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ event_type, delivery, webhook_url, webhook_secret }) =>
      subscribeToEvent(env, who, event_type, delivery, webhook_url, webhook_secret),
  );

  server.registerTool(
    "unsubscribe_from_event",
    {
      description: "Unsubscribe this company from an event type.",
      inputSchema: z.object({
        event_type: z.enum(["order.created", "sales.threshold_reached"]),
        webhook_url: z.string().url().optional(),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ event_type, webhook_url }) => unsubscribeFromEvent(env, who, event_type, webhook_url),
  );

  server.registerTool(
    "list_event_subscriptions",
    {
      description: "List event subscriptions for this company.",
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: true },
    },
    async () => listSubscriptions(env, who),
  );

  server.registerTool(
    "set_sales_threshold",
    {
      description: "Set the monthly sales threshold. The threshold event fires once for each threshold per month.",
      inputSchema: z.object({
        threshold: z.string().regex(/^\d+(\.\d{1,2})?$/),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ threshold }) => setSalesThreshold(env, who, threshold, open),
  );

  server.registerTool(
    "get_sales_threshold",
    {
      description: "Get the current monthly sales threshold and last sent month.",
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: true },
    },
    async () => getSalesThreshold(env, who),
  );

  server.registerTool(
    "list_recent_events",
    {
      description: "Fallback for clients without Events support. Returns recent events for this company only.",
      _meta: { ui: { resourceUri: EVENT_LIST_URI } },
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).optional(),
      }).strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => listRecentEvents(env, who, limit ?? 20, open),
  );
}

export function registerEventProtocol(
  server: McpServer,
  env: EventEnv,
  who: RequestTenant,
  open?: Connector,
): void {
  server.server.setRequestHandler(
    "events/list",
    { params: z.object({ cursor: z.string().optional() }).optional() },
    async () => ({ resultType: "complete", events: EVENT_TYPES }),
  );

  server.server.setRequestHandler(
    "events/poll",
    {
      params: z.object({
        name: z.enum(["order.created", "sales.threshold_reached"]),
        arguments: z.record(z.string(), z.unknown()).optional(),
        cursor: z.string().nullable(),
        maxAgeMs: z.number().int().positive().optional(),
        maxEvents: z.number().int().positive().max(50).optional(),
      }),
    },
    async ({ name, cursor, maxEvents }) => {
      if (cursor === null) {
        return {
          resultType: "complete",
          events: [],
          cursor: new Date().toISOString(),
          truncated: false,
          hasMore: false,
          nextPollMs: 5000,
        };
      }
      const events = await forTenant(who.connectionString, who.orgId, async (db) => {
        const result = await db.query(
          `select payload from sales.events_outbox
           where org_id = $1 and event_type = $2 and created_at > $3::timestamptz
           order by created_at asc limit $4`,
          [who.orgId, name, cursor, (maxEvents ?? 20) + 1],
        );
        return result.rows.map((row) => row.payload as EventOccurrence);
      }, open);
      const page = events.slice(0, maxEvents ?? 20);
      const last = page.at(-1);
      return {
        resultType: "complete",
        events: page,
        cursor: last?.timestamp ?? cursor,
        truncated: false,
        hasMore: events.length > page.length,
        nextPollMs: 5000,
      };
    },
  );

  server.server.setRequestHandler(
    "events/subscribe",
    {
      params: z.object({
        name: z.enum(["order.created", "sales.threshold_reached"]),
        arguments: z.record(z.string(), z.unknown()).optional(),
        delivery: z.object({
          mode: z.literal("webhook"),
          url: z.string().url(),
          secret: z.string(),
        }),
        cursor: z.string().nullable(),
        maxAgeMs: z.number().int().positive().optional(),
        ttlMs: z.number().int().positive().nullable().optional(),
      }),
    },
    async ({ name, delivery, ttlMs }) => {
      const validation = validateWebhookUrl(delivery.url);
      if (!validation.ok) throw new Error(validation.reason);
      if (!parseWebhookSecret(delivery.secret)) throw new Error("Invalid webhook secret");
      const id = await subscriptionId(who.orgId, delivery.url, name, "{}");
      const refreshBefore = ttlMs === null ? null : new Date(Date.now() + Math.min(ttlMs ?? 3600000, 86400000)).toISOString();
      await companyStateStub(env, who.orgId, who.userId).addEventSubscription({
        event_type: name,
        delivery: "webhook",
        webhook_url: delivery.url,
        webhook_secret: delivery.secret,
        subscription_id: id,
        refresh_before: refreshBefore ?? undefined,
        created_at: Date.now(),
      });
      return {
        resultType: "complete",
        id,
        refreshBefore,
        cursor: new Date().toISOString(),
        truncated: false,
      };
    },
  );

  server.server.setRequestHandler(
    "events/unsubscribe",
    {
      params: z.object({
        name: z.enum(["order.created", "sales.threshold_reached"]),
        arguments: z.record(z.string(), z.unknown()).optional(),
        delivery: z.object({ url: z.string().url() }),
      }),
    },
    async ({ name, delivery }) => {
      await companyStateStub(env, who.orgId, who.userId).removeEventSubscription(name, delivery.url);
      return { resultType: "complete" };
    },
  );
}
