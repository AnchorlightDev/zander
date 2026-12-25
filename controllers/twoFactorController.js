/**
 * controllers/twoFactorController.js
 *
 * Storage for two-step sign-in: authenticator secrets, recovery codes and
 * emailed sign-in codes. The code logic itself is in lib/twoFactor.mjs.
 */
import bcrypt from "bcrypt";
import db, { withPoolTransaction } from "./databaseController.js";
import { verifyStoredCode } from "./sessionController.js";
import {
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  hashRecoveryCode,
  matchingStep,
} from "../lib/twoFactor.mjs";

function runQuery(sql, params) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, results) => (error ? reject(error) : resolve(results)));
  });
}

/** { enabledAt, recoveryCodesLeft } when an authenticator app is set up, else null. */
export async function getTwoFactor(userId) {
  const [row] = await runQuery(
    `SELECT t.enabledAt,
            (SELECT COUNT(*) FROM userRecoveryCodes r WHERE r.userId = t.userId) AS recoveryCodesLeft
       FROM userTwoFactor t WHERE t.userId = ?`,
    [userId]
  );
  return row ? { enabledAt: row.enabledAt, recoveryCodesLeft: Number(row.recoveryCodesLeft) } : null;
}

async function saveNewRecoveryCodes(q, userId) {
  const codes = generateRecoveryCodes();
  await q(`DELETE FROM userRecoveryCodes WHERE userId = ?`, [userId]);
  for (const code of codes) {
    await q(`INSERT INTO userRecoveryCodes (userId, codeHash) VALUES (?, ?)`, [userId, hashRecoveryCode(code)]);
  }
  return codes;
}

/**
 * Turn on the authenticator app. `step` is the step of the code that proved the
 * app works, so that code cannot be used again. Returns the recovery codes,
 * which cannot be read back later.
 */
export function enableTwoFactor(userId, secret, step) {
  return withPoolTransaction(async (q) => {
    await q(`INSERT INTO userTwoFactor (userId, secret, lastUsedStep) VALUES (?, ?, ?)`, [
      userId,
      encryptSecret(secret),
      step,
    ]);
    return saveNewRecoveryCodes(q, userId);
  });
}

export function replaceRecoveryCodes(userId) {
  return withPoolTransaction((q) => saveNewRecoveryCodes(q, userId));
}

/** Returns whether there was anything to turn off. */
export function disableTwoFactor(userId) {
  return withPoolTransaction(async (q) => {
    await q(`DELETE FROM userRecoveryCodes WHERE userId = ?`, [userId]);
    const result = await q(`DELETE FROM userTwoFactor WHERE userId = ?`, [userId]);
    return result.affectedRows > 0;
  });
}

/** Check a code from the app. Each code is accepted once, even in a race. */
export async function verifyAppCode(userId, code) {
  const [row] = await runQuery(`SELECT secret FROM userTwoFactor WHERE userId = ?`, [userId]);
  if (!row) return false;

  let secret;
  try {
    secret = decryptSecret(row.secret);
  } catch (error) {
    // sessionCookieSecret changed since setup. Recovery codes still work.
    console.error(`[two-step] Cannot read the authenticator secret of user ${userId}: ${error.message}`);
    return false;
  }

  const step = matchingStep(secret, code);
  if (step === null) return false;
  const claim = await runQuery(`UPDATE userTwoFactor SET lastUsedStep = ? WHERE userId = ? AND lastUsedStep < ?`, [
    step,
    userId,
    step,
  ]);
  return claim.affectedRows === 1;
}

/** Use up a recovery code. */
export async function consumeRecoveryCode(userId, code) {
  const codeHash = hashRecoveryCode(code);
  if (!codeHash) return false;
  const result = await runQuery(`DELETE FROM userRecoveryCodes WHERE userId = ? AND codeHash = ?`, [userId, codeHash]);
  return result.affectedRows === 1;
}

/** Store the latest emailed sign-in code, replacing any earlier one. */
export async function createLoginCode(userId, code, expiresAt) {
  const codeHash = await bcrypt.hash(code, 10);
  return withPoolTransaction(async (q) => {
    await q(`DELETE FROM userLoginCodes WHERE userId = ?`, [userId]);
    await q(`INSERT INTO userLoginCodes (userId, codeHash, expiresAt) VALUES (?, ?, ?)`, [userId, codeHash, expiresAt]);
  });
}

export async function verifyLoginCode(userId, code) {
  return (await verifyStoredCode("userLoginCodes", "loginCodeId", userId, code)).valid;
}
