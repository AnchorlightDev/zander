/**
 * lib/appealTitle.mjs
 *
 * Appeal tickets are titled `Appeal #<punishmentId> - <type> - <date>`.
 * LiteBans numbers bans, mutes, kicks and warnings separately, so a player can
 * have both ban 1 and mute 1: match on the type and the whole number.
 */

/** What tells one in-game punishment from another, such as "ban-12". */
export function appealKey(punishment) {
  return `${punishment.type}-${punishment.punishmentId}`;
}

/** The key of the punishment an appeal ticket is about, or null. */
export function appealKeyFromTitle(title) {
  const match = String(title || "").match(/Appeal #(\S+) - (\w+) - /);
  return match ? `${match[2]}-${match[1]}` : null;
}

/** Ticket ids of a player's open appeals, by punishment key. */
export function openAppealsByKey(tickets) {
  const open = {};
  for (const ticket of tickets || []) {
    const key = ticket.status === "closed" ? null : appealKeyFromTitle(ticket.title);
    if (key) open[key] = ticket.ticketId;
  }
  return open;
}
