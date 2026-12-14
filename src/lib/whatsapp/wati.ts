// WATI (wati.io) WhatsApp provider, V3 API: https://docs.wati.io/reference/introduction
//
// Settings:
//   WATI_BASE_URL        API endpoint from WATI. A legacy ".../<tenantId>" URL is fine: only its origin is used.
//   WATI_API_TOKEN       API token (sent as "Authorization: Bearer <token>").
//   WATI_CHANNEL         Optional channel prefix for the target, e.g. "sandbox" → "sandbox:9198…".
//   WATI_WEBHOOK_SECRET  Random secret that must appear in the webhook URL (WATI does not sign webhooks).
//   WATI_PHONE_NUMBER    Optional: the clinic's WATI number; webhooks for any other number are rejected.

import { clip, numberedBody, resolveOptionId, shortLabels, type Option } from "./options.ts";

export type SendResult = { ok: true; externalId: string } | { ok: false; retryable: boolean; code: string };
export type OutboundMessage = { phone: string; body: string; options: Option[] | null };

// WhatsApp limits for interactive messages, also enforced by WATI.
const BUTTON_LABEL_MAX = 20;
const ROW_TITLE_MAX = 24;
const ROW_DESCRIPTION_MAX = 72;
const BODY_MAX = 1024;
const TEXT_MAX = 4096;
const MAX_BUTTONS = 3;
const MAX_ROWS = 10;

export function watiConfigured() {
  return Boolean(process.env.WATI_BASE_URL && process.env.WATI_API_TOKEN);
}

export function watiOrigin(baseUrl: string) {
  return new URL(baseUrl.trim()).origin;
}

export function watiTarget(phone: string, channel = process.env.WATI_CHANNEL) {
  const digits = phone.replace(/\D/g, "");
  return channel?.trim() ? `${channel.trim()}:${digits}` : digits;
}

// The label length a tapped option was sent with: buttons for up to three options, a list for more.
export function watiLabelMax(optionCount: number) {
  return optionCount <= MAX_BUTTONS ? BUTTON_LABEL_MAX : ROW_TITLE_MAX;
}

export function resolveWatiReply(reply: string, options: Option[]) {
  return resolveOptionId(reply, options, watiLabelMax(options.length));
}

type Request = { path: string; body: Record<string, unknown> };

function textRequest(target: string, message: OutboundMessage): Request {
  return { path: "/api/ext/v3/conversations/messages/text", body: { target, text: clip(numberedBody(message.body, message.options), TEXT_MAX) } };
}

// The request for a message: reply buttons for 1–3 options, a list for 4–10, numbered text otherwise.
export function buildWatiRequest(message: OutboundMessage, channel?: string): Request {
  const target = watiTarget(message.phone, channel);
  const options = message.options ?? [];
  const path = "/api/ext/v3/conversations/messages/interactive";
  if (options.length > 0 && options.length <= MAX_BUTTONS) {
    const labels = shortLabels(options, BUTTON_LABEL_MAX);
    return { path, body: { target, type: "buttons", button_message: { body: clip(message.body, BODY_MAX), buttons: labels.map((text) => ({ text })) } } };
  }
  if (options.length > MAX_BUTTONS && options.length <= MAX_ROWS) {
    const labels = shortLabels(options, ROW_TITLE_MAX);
    const rows = options.map((option, index) => {
      // A clipped title keeps its full wording in the row description.
      const description = option.description ?? (labels[index] !== option.title.trim() ? option.title : undefined);
      return { title: labels[index], ...(description ? { description: clip(description, ROW_DESCRIPTION_MAX) } : {}) };
    });
    return { path, body: { target, type: "list", list_message: { body: clip(message.body, BODY_MAX), button_text: "Choose", sections: [{ title: "Options", rows }] } } };
  }
  return textRequest(target, message);
}

async function post(request: Request): Promise<SendResult> {
  try {
    const response = await fetch(`${watiOrigin(process.env.WATI_BASE_URL!)}${request.path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.WATI_API_TOKEN!.replace(/^Bearer\s+/i, "")}`, "Content-Type": "application/json" },
      body: JSON.stringify(request.body),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const json = (await response.json().catch(() => null)) as { message?: { id?: string } } | null;
      const id = json?.message?.id;
      return id ? { ok: true, externalId: id } : { ok: false, retryable: false, code: "WATI_NO_MESSAGE_ID" };
    }
    return { ok: false, retryable: response.status === 429 || response.status >= 500, code: `WATI_HTTP_${response.status}` };
  } catch {
    return { ok: false, retryable: true, code: "NETWORK" };
  }
}

export async function sendWatiMessage(message: OutboundMessage): Promise<SendResult> {
  if (!watiConfigured()) return { ok: false, retryable: false, code: "WATI_NOT_CONFIGURED" };
  const request = buildWatiRequest(message);
  const result = await post(request);
  // A 400 on buttons or a list means WATI refused that message type (the sandbox sends text only),
  // and nothing was sent; fall back to the same options as numbered text.
  if (!result.ok && result.code === "WATI_HTTP_400" && request.path.endsWith("/interactive")) {
    return post(textRequest(watiTarget(message.phone), message));
  }
  return result;
}

// ---- Webhooks ----

export type WatiDeliveryStatus = "SENT" | "DELIVERED" | "READ" | "FAILED";

export type WatiEvent =
  | { kind: "inbound"; messageId: string; phone: string; text: string; reply: string | null; type: string; senderName?: string; channelPhone?: string; sentAt?: Date }
  | { kind: "status"; messageId: string; status: WatiDeliveryStatus; errorCode?: string; channelPhone?: string }
  | { kind: "ignored"; reason: string };

const STATUS_EVENTS: Record<string, WatiDeliveryStatus> = {
  sessionMessageSent: "SENT",
  templateMessageSent: "SENT",
  sentMessageDELIVERED: "DELIVERED",
  sentMessageREAD: "READ",
  sessionMessageFailed: "FAILED",
  templateMessageFailed: "FAILED",
};

function str(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number") return String(value);
  return undefined;
}

// When the patient sent the message (Unix time, in seconds or milliseconds).
function sentTime(value: unknown): Date | undefined {
  const number = Number(str(value));
  if (!Number.isFinite(number) || number <= 0) return undefined;
  const date = new Date(number < 1e12 ? number * 1000 : number);
  return Number.isNaN(date.valueOf()) ? undefined : date;
}

// The label of a tapped button or list row. WATI's docs name these objects but not their fields,
// so accept the field names WhatsApp and WATI use elsewhere.
function replyLabel(payload: Record<string, unknown>): string | null {
  for (const key of ["interactiveButtonReply", "listReply", "buttonReply"]) {
    const reply = payload[key];
    if (reply && typeof reply === "object") {
      const fields = reply as Record<string, unknown>;
      const label = str(fields.title) ?? str(fields.text) ?? str(fields.payload);
      if (label) return label;
    }
  }
  return null;
}

export function parseWatiEvent(input: unknown): WatiEvent {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { kind: "ignored", reason: "not an object" };
  const payload = input as Record<string, unknown>;
  const eventType = (str(payload.eventType) ?? "").replace(/_v2$/, "");
  const channelPhone = str(payload.channelPhoneNumber)?.replace(/\D/g, "");

  const status = STATUS_EVENTS[eventType];
  if (status) {
    const messageId = str(payload.id);
    if (!messageId) return { kind: "ignored", reason: "status without id" };
    return { kind: "status", messageId, status, errorCode: str(payload.failedCode), channelPhone };
  }

  if (eventType !== "message" && eventType !== "newContactMessageReceived") return { kind: "ignored", reason: `event ${eventType || "unknown"}` };
  if (payload.owner === true) return { kind: "ignored", reason: "outbound copy" };
  const messageId = str(payload.whatsappMessageId) ?? str(payload.id);
  const phone = (str(payload.waId) ?? "").replace(/\D/g, "");
  if (!messageId || !/^\d{8,16}$/.test(phone)) return { kind: "ignored", reason: "missing id or sender" };

  const type = str(payload.type) ?? "text";
  const reply = replyLabel(payload);
  let text: string;
  if (reply) text = reply;
  else if (type === "text" || type === "interactive" || type === "button") text = str(payload.text) ?? "";
  else text = "[unsupported message type]";
  return { kind: "inbound", messageId, phone, text: text.slice(0, 4096), reply, type, senderName: str(payload.senderName)?.slice(0, 80), channelPhone, sentAt: sentTime(payload.timestamp) };
}
