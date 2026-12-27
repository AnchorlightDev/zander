/**
 * lib/twoFactor.mjs
 *
 * The logic behind two-step sign-in: authenticator app codes (TOTP, RFC 6238),
 * recovery codes, and who must complete a second step. No database access, so
 * it is unit-testable; storage lives in controllers/twoFactorController.js.
 */
import crypto from "crypto";
import { hasPermission as holdsNode } from "./discord/permissions.mjs";
import { hasStaffFlag } from "./permissions/staffFlag.mjs";

const STEP_SECONDS = 30;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_CODE_LENGTH = 16; // 80 bits, so a plain SHA-256 hash is enough

/** Whether two-step sign-in for staff is switched on. */
export const secondStepOn = (features) => features?.web?.staffTwoStep !== false;

/** Whether these permissions make a password alone too weak to sign in with. */
export function staffNeedSecondStep(permissions, features) {
  if (!secondStepOn(features)) return false;
  return hasStaffFlag(permissions) || holdsNode(permissions, "zander.web.dashboard");
}

/** The same at sign-in, where permissions that could not be read may belong to staff. */
export function staffMayNeedSecondStep(permissions, features) {
  if (!secondStepOn(features)) return false;
  return Boolean(permissions?.lookupFailed) || staffNeedSecondStep(permissions, features);
}

function toBase32(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return bits ? out + BASE32[(value << (5 - bits)) & 31] : out;
}

function fromBase32(text) {
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of text) {
    value = ((value << 5) | BASE32.indexOf(char)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateSecret() {
  return toBase32(crypto.randomBytes(20));
}

/** The 6-digit code an authenticator app shows during one 30 second step. */
export function codeForStep(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = crypto.createHmac("sha1", fromBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0xf;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/**
 * The step a code belongs to, or null when it is wrong. One step either side is
 * accepted, for phones whose clock is slightly off.
 */
export function matchingStep(secret, code, now = Date.now()) {
  if (!/^\d{6}$/.test(String(code))) return null;
  const current = Math.floor(now / 1000 / STEP_SECONDS);
  const given = Buffer.from(String(code));
  for (const step of [current, current - 1, current + 1]) {
    if (crypto.timingSafeEqual(Buffer.from(codeForStep(secret, step)), given)) return step;
  }
  return null;
}

/** The address behind the QR code that authenticator apps scan. */
export function setupUri(secret, username, siteName) {
  const label = `${encodeURIComponent(siteName)}:${encodeURIComponent(username)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(siteName)}`;
}

// ── Secrets at rest ─────────────────────────────────────────────────────────

function encryptionKey(master = process.env.sessionCookieSecret) {
  if (!master) throw new Error("sessionCookieSecret is not set.");
  return Buffer.from(crypto.hkdfSync("sha256", master, "", "zander two-step sign-in", 32));
}

export function encryptSecret(secret, master) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(master), iv);
  const sealed = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64");
}

/** Throws when the value was changed or sessionCookieSecret is different. */
export function decryptSecret(stored, master) {
  const raw = Buffer.from(stored, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(master), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

// ── Recovery codes ──────────────────────────────────────────────────────────

/** Fresh codes like ABCD-EFGH-IJKL-MNOP. Only their hashes are stored. */
export function generateRecoveryCodes() {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () =>
    toBase32(crypto.randomBytes(10)).slice(0, RECOVERY_CODE_LENGTH).match(/.{4}/g).join("-")
  );
}

/** Hash of a typed code, ignoring case, spaces and dashes. Null if malformed. */
export function hashRecoveryCode(code) {
  const clean = String(code ?? "").toUpperCase().replace(/[\s-]/g, "");
  if (!new RegExp(`^[A-Z2-7]{${RECOVERY_CODE_LENGTH}}$`).test(clean)) return null;
  return crypto.createHash("sha256").update(clean).digest("hex");
}
