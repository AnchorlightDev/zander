/**
 * lib/punishmentStatus.mjs
 *
 * SQL that works out where a punishment stands: "active", "expired", "lifted",
 * or "none" for a kick, which is over as soon as it happens.
 */

// LiteBans clears `active` both when staff lift a punishment and when it runs
// out. It names the remover "#expired" in the second case. Needs an `ended`
// column saying whether the end time has passed.
export const LITEBANS_STATUS = `
  CASE
    WHEN type = 'kick' THEN 'none'
    WHEN active = 1 THEN IF(ended, 'expired', 'active')
    WHEN removed_by_uuid LIKE '#expired%' OR (removed_by_uuid IS NULL AND ended) THEN 'expired'
    ELSE 'lifted'
  END`;

// For discord_punishments, aliased as dp.
export const DISCORD_STATUS = `
  CASE
    WHEN dp.type = 'DISCORD_KICK' THEN 'none'
    WHEN dp.status IN ('LIFTED', 'APPEALED') THEN 'lifted'
    WHEN dp.status = 'EXPIRED' OR dp.expires_at <= UTC_TIMESTAMP() THEN 'expired'
    ELSE 'active'
  END`;

/** LiteBans' `until` in unix milliseconds as a date, or null when permanent. */
export const litebansEnd = (until) => (Number(until) > 0 ? new Date(Number(until)) : null);
