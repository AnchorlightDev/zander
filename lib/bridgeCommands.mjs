/**
 * lib/bridgeCommands.mjs
 *
 * Command and metadata handling shared by every path that queues
 * `executorTasks`: the bridge API (api/routes/bridge.js) and the scheduler /
 * MCP executor (lib/scheduler/executor.mjs). Keeping one copy means a routine
 * step's `{player}`-style placeholders resolve the same way however the
 * routine was started.
 */

/** Trim and strip leading slashes, so "/say hi" and "  /say hi" both queue "say hi". */
export function normalizeCommand(command) {
  if (typeof command !== "string") return "";
  return command.trim().replace(/^\/+/, "").trim();
}

/** A plain object, or null for anything else (arrays, strings, null). */
export function toMetadataObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value;
}

/** Shallow-merge metadata objects left to right; null when nothing merged. */
export function mergeMetadata(...sources) {
  const merged = {};
  let hasEntries = false;
  for (const source of sources) {
    const metadata = toMetadataObject(source);
    if (!metadata) continue;
    for (const [key, value] of Object.entries(metadata)) {
      merged[key] = value;
      hasEntries = true;
    }
  }
  return hasEntries ? merged : null;
}

function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replace {{key}} and {key} placeholders in `command` from the merged metadata. */
export function applyMetadataPlaceholders(command, ...metadataSources) {
  let resolved = typeof command === "string" ? command : "";

  const mergedMetadata = mergeMetadata(...metadataSources);
  if (!mergedMetadata) return resolved;

  for (const [key, value] of Object.entries(mergedMetadata)) {
    if (value === undefined || value === null) continue;
    const replacement = typeof value === "string" ? value : String(value);
    const escapedKey = escapeRegExp(key);
    // Double-brace syntax: {{key}} or {{ key }}
    resolved = resolved.replace(new RegExp(`{{\\s*${escapedKey}\\s*}}`, "gi"), replacement);
    // Single-brace syntax: {key}, only when not part of a double-brace sequence
    resolved = resolved.replace(new RegExp(`(?<!\\{)\\{\\s*${escapedKey}\\s*\\}(?!\\})`, "gi"), replacement);
  }

  return resolved;
}

/** JSON.parse that returns null instead of throwing. */
export function safeJsonParse(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
