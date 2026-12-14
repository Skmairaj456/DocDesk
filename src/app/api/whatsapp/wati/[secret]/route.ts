import { MessageStatus, Prisma } from "@prisma/client";
import { after } from "next/server";
import { safeEqualString } from "@/lib/whatsapp-signature.mjs";
import { withWorker } from "@/lib/tenant-db";
import { ingestInbound, processConversation } from "@/lib/whatsapp/events";
import { dispatchOutbox } from "@/lib/whatsapp/outbox";
import type { Option } from "@/lib/whatsapp/options";
import { parseWatiEvent, resolveWatiReply, type WatiDeliveryStatus } from "@/lib/whatsapp/wati";

// WATI webhook: https://<site>/api/whatsapp/wati/<WATI_WEBHOOK_SECRET>
// WATI does not sign webhooks, so the secret in the URL is what proves a request came from our
// WATI subscription. WATI retries on any non-2xx response, so every write is idempotent.

const maxBytes = 262_144;

const deliveryUpdate: Record<WatiDeliveryStatus, { status: MessageStatus; from: MessageStatus[] }> = {
  SENT: { status: MessageStatus.SENT, from: [MessageStatus.QUEUED, MessageStatus.SENT] },
  DELIVERED: { status: MessageStatus.DELIVERED, from: [MessageStatus.QUEUED, MessageStatus.SENT, MessageStatus.DELIVERED] },
  READ: { status: MessageStatus.READ, from: [MessageStatus.QUEUED, MessageStatus.SENT, MessageStatus.DELIVERED, MessageStatus.READ] },
  FAILED: { status: MessageStatus.FAILED, from: [MessageStatus.QUEUED, MessageStatus.SENT, MessageStatus.FAILED] },
};

export async function POST(request: Request, ctx: RouteContext<"/api/whatsapp/wati/[secret]">) {
  const expectedSecret = process.env.WATI_WEBHOOK_SECRET;
  const clinicId = process.env.WHATSAPP_CLINIC_ID;
  if (!expectedSecret || expectedSecret.length < 24 || !clinicId) {
    return Response.json({ error: "WATI webhook processing is not configured." }, { status: 503 });
  }
  const { secret } = await ctx.params;
  if (!safeEqualString(secret, expectedSecret)) return Response.json({ error: "Not found." }, { status: 404 });

  const raw = await request.text();
  if (raw.length > maxBytes) return Response.json({ error: "Payload is too large." }, { status: 413 });
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }

  const event = parseWatiEvent(json);
  const clinicNumber = process.env.WATI_PHONE_NUMBER?.replace(/\D/g, "");
  if (event.kind !== "ignored" && clinicNumber && event.channelPhone && event.channelPhone !== clinicNumber) {
    return Response.json({ error: "Message was not sent to this clinic's number." }, { status: 403 });
  }

  if (event.kind === "ignored") return Response.json({ ok: true, ignored: event.reason });

  if (event.kind === "status") {
    const update = deliveryUpdate[event.status];
    try {
      await withWorker(async (tx) => {
        await tx.webhookEvent.create({
          data: { clinicId, externalEventKey: `wati-status:${event.messageId}:${event.status}`, eventType: `DELIVERY_${event.status}`, processedAt: new Date() },
        });
        await tx.whatsAppMessage.updateMany({
          where: { externalId: event.messageId, status: { in: update.from } },
          data: { status: update.status, errorCode: event.errorCode ?? null },
        });
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
        console.error("Unable to update WATI delivery state", error);
        return Response.json({ error: "Unable to store delivery state; retry." }, { status: 500 });
      }
    }
    return Response.json({ ok: true });
  }

  // A tapped button or list row arrives as its label; map it back to the option that was offered.
  let optionId: string | undefined;
  if (event.reply) {
    const lastMenu = await withWorker((tx) => tx.whatsAppMessage.findFirst({
      where: { direction: "OUTBOUND", interactive: { not: Prisma.DbNull }, conversation: { clinicId, phone: event.phone } },
      orderBy: { seq: "desc" },
      select: { interactive: true },
    }));
    const options = Array.isArray(lastMenu?.interactive) ? (lastMenu.interactive as Option[]) : [];
    optionId = resolveWatiReply(event.reply, options);
  } else if (event.type !== "text") {
    // Field names of WATI's reply objects are not documented; log the shape (never the content)
    // so a tap that is not recognised can be traced.
    const shape = json && typeof json === "object" ? Object.keys(json as object).filter((key) => (json as Record<string, unknown>)[key] != null) : [];
    console.info("WATI inbound message without a recognised reply", { type: event.type, fields: shape });
  }

  try {
    const result = await ingestInbound({
      clinicId,
      phone: event.phone,
      eventKey: `wati:${event.messageId}`,
      text: event.text,
      optionId,
      displayName: event.senderName,
      externalId: `wati-in:${event.messageId}`,
      sentAt: event.sentAt,
    });
    if (!result.duplicate && result.conversationId) {
      const conversationId = result.conversationId;
      after(async () => {
        await processConversation(conversationId).catch((error) => console.error("WhatsApp processing failed", error));
        await dispatchOutbox().catch((error) => console.error("WhatsApp dispatch failed", error));
      });
    }
  } catch (error) {
    console.error("Unable to store inbound WATI message", error);
    return Response.json({ error: "Unable to store message; retry." }, { status: 500 });
  }
  return Response.json({ ok: true });
}
