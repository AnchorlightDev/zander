// Pure, DB-free logic for forum time polls, so it can be unit-tested in
// isolation (same idea as lib/apiKeys.js). The controller layers the
// database access on top of these helpers.
import { DateTime, IANAZone } from "luxon";

export const TP_STATUS = { NONE: 0, MAYBE: 1, YES: 2 };
export const TP_MAX_SLOTS = 1000;           // guard against a 1-minute month
export const TP_MIN_SLOT_MINUTES = 15;

export function isValidZone(zone) {
  return typeof zone === "string" && zone.length > 0 && IANAZone.isValidZone(zone);
}

function toMinutes(value) {
  // Accepts "HH:MM" or a number of minutes from midnight.
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^\d{1,2}:\d{2}$/.test(value)) {
    const [h, m] = value.split(":").map(Number);
    return h * 60 + m;
  }
  return NaN;
}

/**
 * Expand a grid definition into an ordered list of absolute UTC instants.
 * The window is authored in `organizerTimeZone`; luxon converts each local
 * wall-clock slot to UTC, which keeps it correct across DST boundaries.
 * Returns an array of Date objects (UTC). Invalid local times (the spring-
 * forward gap) are skipped.
 */
export function expandGridToUtcSlots({
  rangeStartDate,
  rangeEndDate,
  dayStartMinute,
  dayEndMinute,
  slotMinutes,
  organizerTimeZone,
}) {
  const startMin = toMinutes(dayStartMinute);
  const endMin = toMinutes(dayEndMinute);
  const step = Number(slotMinutes);

  if (!isValidZone(organizerTimeZone)) throw new Error("Invalid organizer time zone.");
  if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) {
    throw new Error("Invalid daily window.");
  }
  if (!Number.isFinite(step) || step < TP_MIN_SLOT_MINUTES) {
    throw new Error("Invalid slot size.");
  }

  const firstDay = DateTime.fromISO(String(rangeStartDate), { zone: organizerTimeZone }).startOf("day");
  const lastDay = DateTime.fromISO(String(rangeEndDate), { zone: organizerTimeZone }).startOf("day");
  if (!firstDay.isValid || !lastDay.isValid || lastDay < firstDay) {
    throw new Error("Invalid date range.");
  }

  const slots = [];
  for (let day = firstDay; day <= lastDay; day = day.plus({ days: 1 })) {
    for (let m = startMin; m < endMin; m += step) {
      const local = day.plus({ minutes: m });
      // luxon marks a non-existent local time (DST gap) as invalid; skip it.
      if (!local.isValid) continue;
      slots.push(local.toUTC().toJSDate());
      if (slots.length > TP_MAX_SLOTS) {
        throw new Error("This window produces too many slots. Widen the slot size or shorten the range.");
      }
    }
  }
  if (slots.length === 0) throw new Error("This window produces no slots.");
  return slots;
}

/** Count how many slots a grid would produce without building them. */
export function countGridSlots(input) {
  try {
    return expandGridToUtcSlots(input).length;
  } catch {
    return 0;
  }
}

/** Weighted score for one slot given its yes / maybe counts. */
export function slotScore(yes, maybe) {
  return Number(yes) + 0.5 * Number(maybe);
}

/**
 * Rank slots by availability. `slots` is [{ slotId, startUtc, yes, maybe }].
 * Returns the top `limit`, best first, ties broken by earliest instant.
 */
export function rankBestSlots(slots, limit = 3) {
  return [...slots]
    .map((s) => ({ ...s, score: slotScore(s.yes, s.maybe) }))
    .sort((a, b) => b.score - a.score || new Date(a.startUtc) - new Date(b.startUtc))
    .slice(0, limit);
}

export function validateTimePollInput({
  question,
  mode = "grid",
  rangeStartDate,
  rangeEndDate,
  dayStartMinute,
  dayEndMinute,
  slotMinutes,
  organizerTimeZone,
  candidateInstants,
  expiresAt,
}) {
  const errors = [];

  const q = (question || "").trim();
  if (!q) errors.push("Poll question is required.");
  else if (q.length > 500) errors.push("Poll question must be 500 characters or fewer.");

  if (!isValidZone(organizerTimeZone)) errors.push("A valid time zone is required.");

  if (mode === "grid") {
    try {
      const n = expandGridToUtcSlots({
        rangeStartDate, rangeEndDate, dayStartMinute, dayEndMinute, slotMinutes, organizerTimeZone,
      }).length;
      if (n < 1) errors.push("The time window produces no slots.");
    } catch (e) {
      errors.push(e.message);
    }
  } else if (mode === "candidates") {
    if (!Array.isArray(candidateInstants) || candidateInstants.length < 2) {
      errors.push("At least two candidate times are required.");
    } else if (candidateInstants.length > TP_MAX_SLOTS) {
      errors.push("Too many candidate times.");
    } else if (candidateInstants.some((d) => isNaN(new Date(d).getTime()))) {
      errors.push("One or more candidate times are invalid.");
    }
  } else {
    errors.push("Unknown time poll mode.");
  }

  if (expiresAt) {
    const e = new Date(expiresAt);
    if (isNaN(e.getTime())) errors.push("Invalid poll closing date.");
  }

  return errors;
}
