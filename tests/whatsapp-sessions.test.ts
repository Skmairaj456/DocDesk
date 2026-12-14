import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clockLabel, nextTimes, sessionHours, sessionOfClock, sessionOfInstant } from "../src/lib/whatsapp/sessions.ts";

describe("WhatsApp booking sessions", () => {
  it("groups clock times into morning, afternoon and evening", () => {
    assert.equal(sessionOfClock("09:00"), "morning");
    assert.equal(sessionOfClock("12:30"), "morning");
    assert.equal(sessionOfClock("14:00"), "afternoon");
    assert.equal(sessionOfClock("16:30"), "afternoon");
    assert.equal(sessionOfClock("18:00"), "evening");
    assert.equal(sessionOfInstant(new Date("2026-11-09T12:30:00Z"), "Asia/Kolkata"), "evening"); // 6 PM IST
  });

  it("formats clock labels", () => {
    assert.equal(clockLabel("09:00"), "9 AM");
    assert.equal(clockLabel("13:30"), "1:30 PM");
    assert.equal(clockLabel("12:00"), "12 PM");
  });

  it("works out each session's hours from availability windows", () => {
    const windows = [
      { weekday: 1, startsAt: "09:00", endsAt: "13:00" },
      { weekday: 1, startsAt: "14:00", endsAt: "17:00" },
      { weekday: 1, startsAt: "18:00", endsAt: "20:00" },
    ];
    assert.deepEqual(sessionHours(windows), { morning: "9 AM – 1 PM", afternoon: "2 PM – 5 PM", evening: "6 PM – 8 PM" });
    assert.deepEqual(sessionHours([]), {});
  });

  it("splits one long window across the sessions it covers", () => {
    assert.deepEqual(sessionHours([{ weekday: 1, startsAt: "10:00", endsAt: "19:30" }]), {
      morning: "10 AM – 1 PM",
      afternoon: "1 PM – 6 PM",
      evening: "6 PM – 7:30 PM",
    });
  });
});

describe("Next free times", () => {
  const at = (iso: string) => ({ startsAt: new Date(`${iso}+05:30`) });
  const iso = (slots: { startsAt: Date }[]) => slots.map((slot) => slot.startsAt.toISOString());

  it("spreads the choices over sessions and days, and stops at six", () => {
    const day = (date: string) => ({ date, slots: ["09:00", "09:15", "09:30", "18:00", "18:15", "18:30"].map((time) => at(`${date}T${time}:00`)) });
    const picked = nextTimes([day("2026-12-15"), day("2026-12-16")], "Asia/Kolkata");
    assert.deepEqual(iso(picked), iso(["15T09:00", "15T09:15", "15T18:00", "15T18:15", "16T09:00", "16T09:15"].map((time) => at(`2026-12-${time}:00`))));
  });

  it("never offers the same time twice and copes with no free times", () => {
    const same = at("2026-12-15T09:00:00");
    assert.equal(nextTimes([{ date: "2026-12-15", slots: [same, { ...same }] }], "Asia/Kolkata").length, 1);
    assert.deepEqual(nextTimes([{ date: "2026-12-15", slots: [] }], "Asia/Kolkata"), []);
  });
});
