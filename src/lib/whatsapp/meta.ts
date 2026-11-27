// Meta WhatsApp Cloud API provider.
import { clip, numberedBody } from "./options.ts";
import type { OutboundMessage, SendResult } from "./wati.ts";

export function metaConfigured() {
  return Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

export async function sendMetaMessage(message: OutboundMessage): Promise<SendResult> {
  if (!metaConfigured()) return { ok: false, retryable: false, code: "META_NOT_CONFIGURED" };
  const version = process.env.WHATSAPP_API_VERSION ?? "v21.0";
  const url = `https://graph.facebook.com/${version}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
  const options = message.options ?? [];
  let content: Record<string, unknown>;
  if (options.length > 0 && options.length <= 3) {
    content = {
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: clip(message.body, 1024) },
        action: { buttons: options.map((o) => ({ type: "reply", reply: { id: o.id.slice(0, 256), title: clip(o.title, 20) } })) },
      },
    };
  } else if (options.length > 3 && options.length <= 10) {
    content = {
      type: "interactive",
      interactive: {
        type: "list",
        body: { text: clip(message.body, 1024) },
        action: {
          button: "Choose",
          sections: [{ title: "Options", rows: options.map((o) => ({ id: o.id.slice(0, 200), title: clip(o.title, 24), description: o.description ? clip(o.description, 72) : undefined })) }],
        },
      },
    };
  } else {
    content = { type: "text", text: { body: clip(numberedBody(message.body, message.options), 4096) } };
  }
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: message.phone, ...content }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const json = (await response.json()) as { messages?: { id: string }[] };
      const id = json.messages?.[0]?.id;
      return id ? { ok: true, externalId: id } : { ok: false, retryable: true, code: "NO_MESSAGE_ID" };
    }
    return { ok: false, retryable: response.status === 429 || response.status >= 500, code: `HTTP_${response.status}` };
  } catch {
    return { ok: false, retryable: true, code: "NETWORK" };
  }
}
