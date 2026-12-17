import { describe, it, expect } from "vitest";
import {
  expandGridToUtcSlots,
  countGridSlots,
  rankBestSlots,
  slotScore,
  validateTimePollInput,
  isValidZone,
  TP_MAX_SLOTS,
} from "../../lib/timePoll.mjs";

describe("isValidZone", () => {
  it("accepts IANA zones and rejects junk", () => {
    expect(isValidZone("Australia/Sydney")).toBe(true);
    expect(isValidZone("UTC")).toBe(true);
    expect(isValidZone("Mars/Olympus")).toBe(false);
    expect(isValidZone("")).toBe(false);
    expect(isValidZone(null)).toBe(false);
  });
});

describe("expandGridToUtcSlots", () => {
  it("expands a Sydney evening window to absolute UTC instants", () => {
    const slots = expandGridToUtcSlots({
      rangeStartDate: "2026-12-13",
      rangeEndDate: "2026-12-15",
      dayStartMinute: "18:00",
      dayEndMinute: "22:00",
      slotMinutes: 30,
      organizerTimeZone: "Australia/Sydney",
    });
    // 3 days x 8 half-hours.
    expect(slots.length).toBe(24);
    // 18:00 AEDT (UTC+11) == 07:00 UTC.
    expect(slots[0].toISOString()).toBe("2026-12-13T07:00:00.000Z");
    expect(slots[slots.length - 1].toISOString()).toBe("2026-12-15T10:30:00.000Z");
  });

  it("accepts minute-of-day numbers as well as HH:MM", () => {
    const a = expandGridToUtcSlots({
      rangeStartDate: "2026-12-13", rangeEndDate: "2026-12-13",
      dayStartMinute: 540, dayEndMinute: 660, slotMinutes: 60, organizerTimeZone: "UTC",
    });
    expect(a.length).toBe(2);
    expect(a[0].toISOString()).toBe("2026-12-13T09:00:00.000Z");
  });

  it("produces correct UTC either side of a DST change", () => {
    // Sydney leaves DST at 03:00 on 2027-04-04 (clocks back to 02:00).
    const before = expandGridToUtcSlots({
      rangeStartDate: "2027-04-03", rangeEndDate: "2027-04-03",
      dayStartMinute: "12:00", dayEndMinute: "13:00", slotMinutes: 60, organizerTimeZone: "Australia/Sydney",
    });
    const after = expandGridToUtcSlots({
      rangeStartDate: "2027-04-05", rangeEndDate: "2027-04-05",
      dayStartMinute: "12:00", dayEndMinute: "13:00", slotMinutes: 60, organizerTimeZone: "Australia/Sydney",
    });
    // 12:00 AEDT (UTC+11) -> 01:00 UTC ; 12:00 AEST (UTC+10) -> 02:00 UTC.
    expect(before[0].toISOString()).toBe("2027-04-03T01:00:00.000Z");
    expect(after[0].toISOString()).toBe("2027-04-05T02:00:00.000Z");
  });

  it("rejects an invalid window and an over-large grid", () => {
    expect(() => expandGridToUtcSlots({
      rangeStartDate: "2026-12-13", rangeEndDate: "2026-12-13",
      dayStartMinute: "22:00", dayEndMinute: "18:00", slotMinutes: 30, organizerTimeZone: "UTC",
    })).toThrow();
    expect(() => expandGridToUtcSlots({
      rangeStartDate: "2026-01-01", rangeEndDate: "2026-12-31",
      dayStartMinute: "00:00", dayEndMinute: "23:45", slotMinutes: 15, organizerTimeZone: "UTC",
    })).toThrow(/too many slots/);
  });

  it("countGridSlots returns 0 for invalid input instead of throwing", () => {
    expect(countGridSlots({ organizerTimeZone: "Nope/Nope" })).toBe(0);
  });
});

describe("scoring", () => {
  it("weights maybe as half a yes", () => {
    expect(slotScore(4, 2)).toBe(5);
    expect(slotScore(0, 0)).toBe(0);
  });

  it("ranks by score then earliest instant", () => {
    const slots = [
      { slotId: 1, startUtc: "2026-12-13T07:00:00Z", yes: 2, maybe: 0 },
      { slotId: 2, startUtc: "2026-12-14T09:30:00Z", yes: 4, maybe: 2 },
      { slotId: 3, startUtc: "2026-12-13T09:30:00Z", yes: 5, maybe: 0 },
      { slotId: 4, startUtc: "2026-12-15T09:30:00Z", yes: 5, maybe: 0 },
    ];
    const best = rankBestSlots(slots, 3);
    // #2, #3 and #4 all score 5; the tie breaks by earliest instant:
    // #3 (13th) before #2 (14th) before #4 (15th).
    expect(best.map((b) => b.slotId)).toEqual([3, 2, 4]);
  });
});

describe("validateTimePollInput", () => {
  it("passes a well-formed grid poll", () => {
    expect(validateTimePollInput({
      question: "When?", mode: "grid",
      rangeStartDate: "2026-12-13", rangeEndDate: "2026-12-15",
      dayStartMinute: "18:00", dayEndMinute: "22:00", slotMinutes: 30,
      organizerTimeZone: "Australia/Sydney",
    })).toEqual([]);
  });

  it("flags a missing question and bad zone", () => {
    const errs = validateTimePollInput({ question: "", mode: "grid", organizerTimeZone: "x" });
    expect(errs.length).toBeGreaterThan(0);
  });

  it("requires at least two candidate times in candidate mode", () => {
    const errs = validateTimePollInput({
      question: "When?", mode: "candidates",
      organizerTimeZone: "UTC", candidateInstants: ["2026-12-13T07:00:00Z"],
    });
    expect(errs.some((e) => /two candidate/.test(e))).toBe(true);
  });
});

it("TP_MAX_SLOTS is a sane ceiling", () => {
  expect(TP_MAX_SLOTS).toBeGreaterThan(100);
});
