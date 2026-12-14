import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shortLabels, resolveOptionId } from "../src/lib/whatsapp/options.ts";
import { buildWatiRequest, parseWatiEvent, resolveWatiReply, watiOrigin, watiTarget } from "../src/lib/whatsapp/wati.ts";

const doctors = [
  { id: "doctor:a", title: "Dr. Saheesta Mohammad – Gynecology" },
  { id: "doctor:b", title: "Dr. Saheesta Mohammad – Obstetrics" },
  { id: "doctor:c", title: "Dr. Rajeev" },
];

describe("Option labels", () => {
  it("clips long titles and keeps every label distinct", () => {
    const labels = shortLabels(doctors, 20);
    assert.ok(labels.every((label) => label.length <= 20), JSON.stringify(labels));
    assert.equal(new Set(labels.map((label) => label.toLowerCase())).size, labels.length);
    assert.equal(labels[2], "Dr. Rajeev");
  });

  it("maps a tapped label, or the full title, back to its option", () => {
    const labels = shortLabels(doctors, 20);
    assert.equal(resolveOptionId(labels[1], doctors, 20), "doctor:b");
    assert.equal(resolveOptionId(labels[0].toUpperCase(), doctors, 20), "doctor:a");
    assert.equal(resolveOptionId("Dr. Rajeev", doctors, 20), "doctor:c");
    assert.equal(resolveOptionId("Someone else", doctors, 20), undefined);
  });
});

describe("WATI requests", () => {
  it("uses only the origin of the base URL and prefixes the channel", () => {
    assert.equal(watiOrigin("https://live-mt-server.wati.io/123456/"), "https://live-mt-server.wati.io");
    assert.equal(watiTarget("+91 98765 43210", "sandbox"), "sandbox:919876543210");
    assert.equal(watiTarget("919876543210", ""), "919876543210");
  });

  it("sends up to three options as buttons, matching the labels it resolves", () => {
    const request = buildWatiRequest({ phone: "919876543210", body: "Choose a doctor", options: doctors }, "sandbox");
    assert.equal(request.path, "/api/ext/v3/conversations/messages/interactive");
    assert.equal(request.body.type, "buttons");
    const buttons = (request.body.button_message as { buttons: { text: string }[] }).buttons;
    assert.equal(buttons.length, 3);
    assert.equal(resolveWatiReply(buttons[1].text, doctors), "doctor:b");
  });

  it("sends four to ten options as a list and more as numbered text", () => {
    const slots = Array.from({ length: 6 }, (_, index) => ({ id: `slot:${index}`, title: `${index + 9}:00 AM with Dr. Saheesta Mohammad` }));
    const list = buildWatiRequest({ phone: "919876543210", body: "Pick a time", options: slots });
    assert.equal(list.body.type, "list");
    const rows = (list.body.list_message as { sections: { rows: { title: string; description?: string }[] }[] }).sections[0].rows;
    assert.ok(rows.every((row) => row.title.length <= 24));
    assert.equal(rows[0].description, slots[0].title, "a clipped title keeps its full wording in the description");
    assert.equal(resolveWatiReply(rows[4].title, slots), "slot:4");

    const many = Array.from({ length: 12 }, (_, index) => ({ id: String(index), title: `Option ${index}` }));
    const text = buildWatiRequest({ phone: "919876543210", body: "Pick", options: many });
    assert.equal(text.path, "/api/ext/v3/conversations/messages/text");
    assert.match(String(text.body.text), /12\. Option 11/);
  });
});

describe("WATI webhooks", () => {
  const inbound = { eventType: "message", id: "w1", whatsappMessageId: "wamid.1", waId: "919876543210", senderName: "Asha", type: "text", text: "Hi", owner: false, channelPhoneNumber: "919441500000" };

  it("reads an inbound text message", () => {
    assert.deepEqual(parseWatiEvent(inbound), { kind: "inbound", messageId: "wamid.1", phone: "919876543210", text: "Hi", reply: null, type: "text", senderName: "Asha", channelPhone: "919441500000", sentAt: undefined });
  });

  it("reads when the patient sent the message, in seconds or milliseconds", () => {
    for (const timestamp of ["1796922102", 1796922102, 1796922102000]) {
      const event = parseWatiEvent({ ...inbound, timestamp });
      assert.equal(event.kind === "inbound" && event.sentAt?.valueOf(), 1796922102000);
    }
    const bad = parseWatiEvent({ ...inbound, timestamp: "soon" });
    assert.equal(bad.kind === "inbound" && bad.sentAt, undefined);
  });

  it("takes a tapped button or list row from its reply object", () => {
    const button = parseWatiEvent({ ...inbound, type: "interactive", text: null, interactiveButtonReply: { title: "Dr. Rajeev", id: "x" } });
    assert.equal(button.kind === "inbound" && button.reply, "Dr. Rajeev");
    const row = parseWatiEvent({ ...inbound, type: "interactive", listReply: { title: "10:00 AM", description: "" } });
    assert.equal(row.kind === "inbound" && row.text, "10:00 AM");
    const quick = parseWatiEvent({ ...inbound, type: "button", buttonReply: { text: "Yes", payload: "Yes" } });
    assert.equal(quick.kind === "inbound" && quick.reply, "Yes");
  });

  it("ignores the clinic's own messages and unknown events, and flags media", () => {
    assert.equal(parseWatiEvent({ ...inbound, owner: true }).kind, "ignored");
    assert.equal(parseWatiEvent({ eventType: "ctaUrlClicked" }).kind, "ignored");
    assert.equal(parseWatiEvent("nonsense").kind, "ignored");
    const image = parseWatiEvent({ ...inbound, type: "image", text: null });
    assert.equal(image.kind === "inbound" && image.text, "[unsupported message type]");
  });

  it("reads delivery updates, with or without the _v2 suffix", () => {
    assert.deepEqual(parseWatiEvent({ eventType: "sentMessageDELIVERED_v2", id: "m1", channelPhoneNumber: "919441500000" }), { kind: "status", messageId: "m1", status: "DELIVERED", errorCode: undefined, channelPhone: "919441500000" });
    assert.equal((parseWatiEvent({ eventType: "sentMessageREAD", id: "m1" }) as { status?: string }).status, "READ");
    assert.deepEqual(parseWatiEvent({ eventType: "sessionMessageFailed", id: "m2", failedCode: 131047 }), { kind: "status", messageId: "m2", status: "FAILED", errorCode: "131047", channelPhone: undefined });
  });
});
