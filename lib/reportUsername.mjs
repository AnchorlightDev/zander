/**
 * Validation for the player named in a report.
 *
 * In-game, website and forum reports name a Minecraft player, so the name must
 * be a legal Minecraft username and belong to someone who has joined the
 * network. Discord reports name a Discord account picked from Discord's own
 * user picker, so only a basic sanity check applies there.
 */

/**
 * Java Edition usernames: 3 to 16 letters, digits or underscores. Bedrock
 * players are stored with a leading dot, which must be accepted or their
 * posts cannot be reported at all.
 */
export const MINECRAFT_USERNAME_PATTERN = /^\.?[A-Za-z0-9_]{3,16}$/;

/** Platforms whose reported user is a Minecraft player. */
export const MINECRAFT_REPORT_PLATFORMS = new Set(["INGAME", "WEB", "FORUM"]);

/**
 * Checks the shape of a reported username for a platform.
 *
 * @param {unknown} rawUsername
 * @param {unknown} rawPlatform
 * @returns {{ ok: true, username: string, needsLookup: boolean } | { ok: false, message: string }}
 */
export function checkReportedUsername(rawUsername, rawPlatform) {
  const username = typeof rawUsername === "string" ? rawUsername.trim() : "";
  const platform = typeof rawPlatform === "string" ? rawPlatform.trim().toUpperCase() : "";

  if (!username) {
    return { ok: false, message: "Enter the username of the player you are reporting." };
  }

  if (MINECRAFT_REPORT_PLATFORMS.has(platform)) {
    if (!MINECRAFT_USERNAME_PATTERN.test(username)) {
      return {
        ok: false,
        message: `"${username.slice(0, 32)}" is not a valid Minecraft username. Usernames are 3 to 16 letters, numbers or underscores.`,
      };
    }
    return { ok: true, username, needsLookup: true };
  }

  // Discord (and anything else): the name came from a picker or a message
  // author, so only bound it to Discord's limit.
  if (username.length > 32) {
    return { ok: false, message: "That username is too long." };
  }
  return { ok: true, username, needsLookup: false };
}

/**
 * Whether a reporter is naming themselves. Minecraft usernames are
 * case-insensitive, so compare that way.
 *
 * @param {unknown} reporter
 * @param {unknown} reported
 */
export function isSelfReport(reporter, reported) {
  if (typeof reporter !== "string" || typeof reported !== "string") return false;
  return reporter.trim().toLowerCase() === reported.trim().toLowerCase();
}
