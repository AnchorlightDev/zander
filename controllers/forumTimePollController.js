import db, { withPoolTransaction } from "./databaseController.js";
import {
  TP_STATUS,
  isValidZone,
  expandGridToUtcSlots,
  rankBestSlots,
} from "../lib/timePoll.mjs";

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, results) => {
      if (error) return reject(error);
      resolve(results || []);
    });
  });
}

// Mirror the avatar resolution used by the choice poll (forumPollController).
function avatarFor(row) {
  if (row.profilePicture_type === "GRAVATAR" && row.profilePicture_email) return null;
  if (row.uuid) return `https://crafthead.net/helm/${row.uuid}`;
  return "https://crafthead.net/helm/steve";
}

/**
 * Create a time poll for a discussion. `input.mode` is "grid" or "candidates".
 * Grid: a window authored in organizerTimeZone, expanded to absolute UTC slots.
 * Candidates: an explicit list of instants (ISO strings or Dates).
 */
export async function createTimePoll(discussionId, createdByUserId, input) {
  const {
    question,
    mode = "grid",
    rangeStartDate = null,
    rangeEndDate = null,
    dayStartMinute = null,
    dayEndMinute = null,
    slotMinutes = 30,
    organizerTimeZone,
    candidateInstants = [],
    allowMaybe = true,
    showRespondents = false,
    expiresAt = null,
  } = input;

  if (!isValidZone(organizerTimeZone)) throw new Error("Invalid organizer time zone.");

  let instants;
  if (mode === "candidates") {
    instants = [...new Set(candidateInstants.map((d) => new Date(d).getTime()))]
      .filter((t) => Number.isFinite(t))
      .sort((a, b) => a - b)
      .map((t) => new Date(t));
  } else {
    instants = expandGridToUtcSlots({
      rangeStartDate, rangeEndDate, dayStartMinute, dayEndMinute, slotMinutes, organizerTimeZone,
    });
  }
  if (!instants.length) throw new Error("No candidate times to store.");

  const result = await query(
    `INSERT INTO forumTimePolls
       (discussionId, question, mode, rangeStartDate, rangeEndDate, dayStartMinute,
        dayEndMinute, slotMinutes, organizerTimeZone, allowMaybe, showRespondents,
        expiresAt, createdByUserId)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      discussionId,
      question.trim(),
      mode === "candidates" ? "candidates" : "grid",
      mode === "grid" ? rangeStartDate : null,
      mode === "grid" ? rangeEndDate : null,
      mode === "grid" ? toMinutesOrNull(dayStartMinute) : null,
      mode === "grid" ? toMinutesOrNull(dayEndMinute) : null,
      Number(slotMinutes) || 30,
      organizerTimeZone,
      allowMaybe ? 1 : 0,
      showRespondents ? 1 : 0,
      expiresAt ? new Date(expiresAt) : null,
      createdByUserId,
    ]
  );

  const timePollId = result.insertId || result?.[0]?.insertId;

  for (let i = 0; i < instants.length; i++) {
    await query(
      `INSERT INTO forumTimePollSlots (timePollId, slotStartUtc, orderIndex) VALUES (?, ?, ?)`,
      [timePollId, instants[i], i]
    );
  }
  return timePollId;
}

function toMinutesOrNull(v) {
  if (typeof v === "number") return v;
  if (typeof v === "string" && /^\d{1,2}:\d{2}$/.test(v)) {
    const [h, m] = v.split(":").map(Number);
    return h * 60 + m;
  }
  return null;
}

/**
 * Full time-poll payload for the discussion view. Returns null when the
 * discussion has no time poll. Resolves per-slot respondent identities only
 * when showRespondents is enabled, same as the choice poll's showVoters.
 */
export async function getTimePollByDiscussionId(discussionId, viewerUserId = null) {
  const [poll] = await query(
    `SELECT timePollId, discussionId, question, mode, rangeStartDate, rangeEndDate,
            dayStartMinute, dayEndMinute, slotMinutes, organizerTimeZone,
            allowMaybe, showRespondents, expiresAt, createdByUserId, createdAt
       FROM forumTimePolls WHERE discussionId = ? LIMIT 1`,
    [discussionId]
  );
  if (!poll) return null;

  const timePollId = poll.timePollId;
  const now = new Date();
  const isOpen = !poll.expiresAt || new Date(poll.expiresAt) > now;

  const slotRows = await query(
    `SELECT slotId, slotStartUtc, orderIndex
       FROM forumTimePollSlots WHERE timePollId = ?
      ORDER BY orderIndex ASC, slotId ASC`,
    [timePollId]
  );

  const countRows = await query(
    `SELECT a.slotId,
            SUM(CASE WHEN a.status = 2 THEN 1 ELSE 0 END) AS yes,
            SUM(CASE WHEN a.status = 1 THEN 1 ELSE 0 END) AS maybe
       FROM forumTimePollAvailability a
       JOIN forumTimePollResponses r ON r.responseId = a.responseId
      WHERE r.timePollId = ?
      GROUP BY a.slotId`,
    [timePollId]
  );
  const counts = new Map();
  for (const row of countRows) {
    counts.set(row.slotId, { yes: Number(row.yes) || 0, maybe: Number(row.maybe) || 0 });
  }

  const [totalRow] = await query(
    `SELECT COUNT(*) AS n FROM forumTimePollResponses WHERE timePollId = ?`,
    [timePollId]
  );
  const totalRespondents = Number(totalRow?.n) || 0;

  // Viewer's own response + marks.
  let viewer = { hasResponded: false, zone: null, marks: {} };
  if (viewerUserId) {
    const [resp] = await query(
      `SELECT responseId, respondentTimeZone FROM forumTimePollResponses
        WHERE timePollId = ? AND userId = ? LIMIT 1`,
      [timePollId, viewerUserId]
    );
    if (resp) {
      const myMarks = await query(
        `SELECT slotId, status FROM forumTimePollAvailability WHERE responseId = ?`,
        [resp.responseId]
      );
      const marks = {};
      myMarks.forEach((m) => { marks[m.slotId] = Number(m.status); });
      viewer = { hasResponded: true, zone: resp.respondentTimeZone, marks };
    }
  }

  // Who responded (for the summary chips): username, avatar, their zone.
  const respondentRows = await query(
    `SELECT r.userId, r.respondentTimeZone, u.username, u.uuid,
            u.profilePicture_type, u.profilePicture_email
       FROM forumTimePollResponses r
       JOIN users u ON u.userId = r.userId
      WHERE r.timePollId = ?
      ORDER BY r.createdAt ASC`,
    [timePollId]
  );
  const respondents = respondentRows.map((row) => ({
    username: row.username,
    zone: row.respondentTimeZone,
    avatarUrl: avatarFor(row),
  }));

  // Per-slot respondent identities, only when the poll makes them public.
  const respondentsBySlot = {};
  if (poll.showRespondents) {
    const rows = await query(
      `SELECT a.slotId, a.status, u.username, u.uuid,
              u.profilePicture_type, u.profilePicture_email
         FROM forumTimePollAvailability a
         JOIN forumTimePollResponses r ON r.responseId = a.responseId
         JOIN users u ON u.userId = r.userId
        WHERE r.timePollId = ?
        ORDER BY a.slotId ASC, u.username ASC`,
      [timePollId]
    );
    for (const row of rows) {
      (respondentsBySlot[row.slotId] = respondentsBySlot[row.slotId] || []).push({
        username: row.username,
        avatarUrl: avatarFor(row),
        status: Number(row.status),
      });
    }
  }

  const slots = slotRows.map((s) => {
    const c = counts.get(s.slotId) || { yes: 0, maybe: 0 };
    return {
      slotId: s.slotId,
      startUtc: new Date(s.slotStartUtc).toISOString(),
      orderIndex: s.orderIndex,
      yes: c.yes,
      maybe: c.maybe,
    };
  });

  const best = rankBestSlots(slots, 3);

  return {
    timePollId,
    discussionId,
    question: poll.question,
    mode: poll.mode,
    slotMinutes: poll.slotMinutes,
    organizerTimeZone: poll.organizerTimeZone,
    allowMaybe: !!poll.allowMaybe,
    showRespondents: !!poll.showRespondents,
    expiresAt: poll.expiresAt || null,
    isOpen,
    slots,
    viewer,
    respondents,
    respondentsBySlot,
    totalRespondents,
    best,
    viewerCanRespond: isOpen && viewerUserId !== null,
  };
}

/**
 * Upsert a user's availability. `marks` is [{ slotId, status }] with status in
 * {1 maybe, 2 yes}; any slot not listed is treated as "not free". Atomic.
 */
export async function submitAvailability(timePollId, userId, respondentTimeZone, marks) {
  if (!isValidZone(respondentTimeZone)) throw new Error("A valid time zone is required.");

  const [poll] = await query(
    `SELECT timePollId, allowMaybe, expiresAt FROM forumTimePolls WHERE timePollId = ? LIMIT 1`,
    [timePollId]
  );
  if (!poll) throw new Error("Time poll not found.");
  if (poll.expiresAt && new Date(poll.expiresAt) <= new Date()) {
    throw new Error("This poll has closed.");
  }

  // Keep only slots that belong to this poll.
  const slotRows = await query(
    `SELECT slotId FROM forumTimePollSlots WHERE timePollId = ?`,
    [timePollId]
  );
  const validSlots = new Set(slotRows.map((r) => r.slotId));

  const clean = [];
  for (const m of Array.isArray(marks) ? marks : []) {
    const slotId = Number(m.slotId);
    let status = Number(m.status);
    if (!validSlots.has(slotId)) continue;
    if (status !== TP_STATUS.YES && status !== TP_STATUS.MAYBE) continue;
    if (status === TP_STATUS.MAYBE && !poll.allowMaybe) status = TP_STATUS.YES;
    clean.push({ slotId, status });
  }

  await withPoolTransaction(async (q) => {
    await q(
      `INSERT INTO forumTimePollResponses (timePollId, userId, respondentTimeZone)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE respondentTimeZone = VALUES(respondentTimeZone),
                               updatedAt = CURRENT_TIMESTAMP(3)`,
      [timePollId, userId, respondentTimeZone]
    );
    const rows = await q(
      `SELECT responseId FROM forumTimePollResponses WHERE timePollId = ? AND userId = ? LIMIT 1`,
      [timePollId, userId]
    );
    const responseId = rows[0]?.responseId;
    if (!responseId) throw new Error("Could not record response.");

    await q(`DELETE FROM forumTimePollAvailability WHERE responseId = ?`, [responseId]);
    for (const m of clean) {
      await q(
        `INSERT INTO forumTimePollAvailability (responseId, slotId, status) VALUES (?, ?, ?)`,
        [responseId, m.slotId, m.status]
      );
    }
  });
}

/**
 * Update the editable metadata of a time poll (question, the maybe and
 * show-respondents toggles, and the open/close state via expiresAt). The slot
 * grid is deliberately not editable here: changing it would orphan existing
 * availability, so a different set of times means a new poll. `expiresAt` is
 * only touched when the key is present (null reopens, a Date closes).
 */
export async function updateTimePollMeta(timePollId, fields = {}) {
  const sets = [];
  const params = [];
  if (typeof fields.question === "string" && fields.question.trim()) {
    sets.push("question = ?");
    params.push(fields.question.trim().slice(0, 500));
  }
  if (typeof fields.allowMaybe === "boolean") {
    sets.push("allowMaybe = ?");
    params.push(fields.allowMaybe ? 1 : 0);
  }
  if (typeof fields.showRespondents === "boolean") {
    sets.push("showRespondents = ?");
    params.push(fields.showRespondents ? 1 : 0);
  }
  if ("expiresAt" in fields) {
    sets.push("expiresAt = ?");
    params.push(fields.expiresAt ? new Date(fields.expiresAt) : null);
  }
  if (!sets.length) return;
  params.push(timePollId);
  await query(`UPDATE forumTimePolls SET ${sets.join(", ")} WHERE timePollId = ?`, params);
}

/**
 * Change the slot size (granularity) of a grid poll, e.g. 30 to 60 minutes.
 * This regenerates the slot grid from the poll's stored window, so it discards
 * every existing response and availability mark (the old slots no longer
 * exist). Only valid for grid polls. No-op if the size is unchanged.
 */
export async function changeTimePollSlotSize(timePollId, newSlotMinutes) {
  const minutes = Number(newSlotMinutes);
  if (![15, 30, 60].includes(minutes)) throw new Error("Invalid slot size.");

  const [poll] = await query(
    `SELECT timePollId, mode, rangeStartDate, rangeEndDate, dayStartMinute,
            dayEndMinute, slotMinutes, organizerTimeZone
       FROM forumTimePolls WHERE timePollId = ? LIMIT 1`,
    [timePollId]
  );
  if (!poll) throw new Error("Time poll not found.");
  if (poll.mode !== "grid") throw new Error("Slot size can only be changed on a grid poll.");
  if (Number(poll.slotMinutes) === minutes) return;

  const asDate = (v) => {
    const dt = new Date(v);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
  };
  const instants = expandGridToUtcSlots({
    rangeStartDate: asDate(poll.rangeStartDate),
    rangeEndDate: asDate(poll.rangeEndDate),
    dayStartMinute: poll.dayStartMinute,
    dayEndMinute: poll.dayEndMinute,
    slotMinutes: minutes,
    organizerTimeZone: poll.organizerTimeZone,
  });

  await withPoolTransaction(async (q) => {
    await q(`UPDATE forumTimePolls SET slotMinutes = ? WHERE timePollId = ?`, [minutes, timePollId]);
    // Clearing responses cascades to availability; then the old slots go.
    await q(`DELETE FROM forumTimePollResponses WHERE timePollId = ?`, [timePollId]);
    await q(`DELETE FROM forumTimePollSlots WHERE timePollId = ?`, [timePollId]);
    for (let i = 0; i < instants.length; i++) {
      await q(
        `INSERT INTO forumTimePollSlots (timePollId, slotStartUtc, orderIndex) VALUES (?, ?, ?)`,
        [timePollId, instants[i], i]
      );
    }
  });
}
