// Which WhatsApp provider sends the bot's messages.
//
// WHATSAPP_PROVIDER = "wati" | "meta" | "twilio" picks one explicitly. When it is not set, the
// earlier behaviour applies: Twilio if its settings exist, otherwise Meta if its settings exist,
// otherwise nothing is sent for real (development simulator).
import { sendTwilioWhatsApp, twilioConfigured } from "../twilio.ts";
import { numberedBody } from "./options.ts";
import { metaConfigured, sendMetaMessage } from "./meta.ts";
import { sendWatiMessage, type OutboundMessage, type SendResult } from "./wati.ts";

export type ProviderName = "wati" | "meta" | "twilio";

export function activeProvider(): ProviderName | null {
  const chosen = process.env.WHATSAPP_PROVIDER?.trim().toLowerCase();
  if (chosen === "wati" || chosen === "meta" || chosen === "twilio") return chosen;
  if (chosen) console.warn(`Unknown WHATSAPP_PROVIDER "${chosen}"; falling back to the configured provider.`);
  if (twilioConfigured()) return "twilio";
  if (metaConfigured()) return "meta";
  return null;
}

export function sendWithProvider(provider: ProviderName, message: OutboundMessage): Promise<SendResult> {
  if (provider === "wati") return sendWatiMessage(message);
  if (provider === "meta") return sendMetaMessage(message);
  // Twilio sends options as numbered text, which the bot already understands.
  return sendTwilioWhatsApp(message.phone, numberedBody(message.body, message.options));
}
