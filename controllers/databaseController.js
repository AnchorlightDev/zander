/**
 * databaseController.js
 *
 * Provides two database interfaces:
 *
 *   1. `prisma`  – PrismaClient for typed model queries on first-party tables.
 *                  Import as: import { prisma } from "./databaseController.js"
 *
 *   2. `db`      – Backward-compatible pool shim using mysql2 under the hood.
 *                  Keeps existing callback-style controller code working without
 *                  modification.  Import as: import db from "./databaseController.js"
 *
 * LuckPerms, QuickShop and LiteBans live in external databases and are queried
 * directly through luckpermsDb, quickshopDb and punishmentsDb -- there are no
 * cross-database views.
 */

import { PrismaClient } from "@prisma/client";
import mysql2 from "mysql2";
import dotenv from "dotenv";
dotenv.config();

// ---------------------------------------------------------------------------
// Parse connection URLs
// ---------------------------------------------------------------------------

const dbUrl = new URL(process.env.DATABASE_URL);
const lpUrl = new URL(process.env.LUCKPERMS_URL);
const qsUrl = new URL(process.env.QUICKSHOP_URL);
const pnUrl = new URL(process.env.PUNISHMENTS_URL);

// ---------------------------------------------------------------------------
// Prisma client (primary interface for new code)
// ---------------------------------------------------------------------------

const prismaBase = new PrismaClient({
  log: process.env.DEBUG === "true" ? ["query", "info", "warn", "error"] : ["warn", "error"],
  datasources: {
    db: {
      url: process.env.DATABASE_URL + (process.env.DATABASE_URL.includes("?") ? "&" : "?") + "connection_limit=5&pool_timeout=10&connect_timeout=10",
    },
  },
});

// Mutating operations that can be blocked by table/row locks.
// Wrap them with a hard deadline so a stalled MySQL lock never hangs
// the HTTP request indefinitely — the route's catch block will
// receive the timeout error and send a redirect instead.
const WRITE_OPS = new Set([
  "create", "createMany", "createManyAndReturn",
  "update", "updateMany", "updateManyAndReturn",
  "upsert",
  "delete", "deleteMany",
]);
// The timer cannot cancel the statement: a write still running when it fires
// can commit afterwards. Keep it above InnoDB's default innodb_lock_wait_timeout
// (50 s) so an ordinary row-lock wait is aborted (and rolled back) by MySQL
// itself, and this deadline only catches waits MySQL would never end, such as
// a metadata lock held by a migration.
const WRITE_TIMEOUT_MS = 60_000;

export const prisma = prismaBase.$extends({
  query: {
    $allModels: {
      async $allOperations({ operation, model, args, query }) {
        if (!WRITE_OPS.has(operation)) return query(args);
        let timer;
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(Object.assign(new Error(
              `Database ${operation} on ${model} did not finish within ${WRITE_TIMEOUT_MS / 1000} s. ` +
              "It may still complete, so check whether the change was saved before trying again."
            ), { code: "ZANDER_WRITE_TIMEOUT" })),
            WRITE_TIMEOUT_MS
          );
        });
        try {
          return await Promise.race([query(args), timeout]);
        } finally {
          // Without this every successful write leaves a live 30 s timer behind.
          clearTimeout(timer);
        }
      },
    },
  },
});

// ---------------------------------------------------------------------------
// Deadlock retry
// ---------------------------------------------------------------------------

/** MySQL errors that mean "this transaction lost a lock race — just retry it". */
const RETRYABLE_LOCK_ERRORS = new Set(["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"]);

/**
 * Run `fn` and retry it if InnoDB rolls it back for a deadlock or lock-wait
 * timeout.  InnoDB picks a victim and rolls its transaction back entirely, so
 * a retry is safe — but ONLY when `fn` opens and commits its own transaction
 * and holds no state from a previous attempt.  Never wrap a partially applied
 * transaction, and never wrap work with non-DB side effects (Discord messages,
 * outbound HTTP), which would be repeated on each attempt.
 *
 * Backs off with jitter so two deadlocking callers don't collide again.
 *
 * @param {() => Promise<T>} fn         Self-contained transactional work.
 * @param {{ attempts?: number, baseDelayMs?: number, label?: string }} [opts]
 * @returns {Promise<T>}
 * @template T
 */
export async function withDeadlockRetry(fn, opts = {}) {
  const { attempts = 3, baseDelayMs = 50, label = "transaction" } = opts;
  let lastErr;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!RETRYABLE_LOCK_ERRORS.has(err?.code) || attempt === attempts) throw err;
      lastErr = err;
      const delay = baseDelayMs * 2 ** (attempt - 1) * (0.5 + Math.random());
      console.warn(
        `[db] ${err.code} on ${label} (attempt ${attempt}/${attempts}), ` +
        `retrying in ${Math.round(delay)}ms`
      );
      await new Promise((r) => setTimeout(r, delay));
    }
  }

  throw lastErr;
}

/**
 * Run `fn` inside one transaction on a single pooled mysql2 connection.
 * `fn` receives `q(sql, params)`, which resolves to the result rows (or the
 * OkPacket for writes). Commits when `fn` resolves, rolls back when it throws.
 *
 * @param {(q: (sql: string, params?: any[]) => Promise<any>) => Promise<T>} fn
 * @param {import("mysql2").Pool} [targetPool] Defaults to the primary pool.
 * @returns {Promise<T>}
 * @template T
 */
export async function withPoolTransaction(fn, targetPool = pool) {
  const conn = await targetPool.promise().getConnection();
  try {
    await conn.beginTransaction();
    const q = async (sql, params = []) => (await conn.query(sql, params))[0];
    const result = await fn(q);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      // The original error is the useful one.
    }
    throw err;
  } finally {
    conn.release();
  }
}

// ---------------------------------------------------------------------------
// Health tracking
// ---------------------------------------------------------------------------

let dbHealthy = null;

// Tests load this file with no database to reach. They switch the start-up
// checks off (vitest.config.mjs), so no connection is attempted and no error
// is logged after a test file has already finished.
const startupChecks = process.env.DB_STARTUP_CHECKS !== "off";

/** Open one connection at start-up, so a wrong address shows in the log straight away. */
function checkAtStartup(targetPool, done) {
  if (startupChecks) targetPool.getConnection(done);
}

export function isDbHealthy() {
  return dbHealthy;
}

// ---------------------------------------------------------------------------
// mysql2 pool (backward-compatible shim — keeps existing controller code working)
// ---------------------------------------------------------------------------

const pool = mysql2.createPool({
  connectionLimit: 10,
  host: dbUrl.hostname,
  port: parseInt(dbUrl.port) || 3306,
  user: decodeURIComponent(dbUrl.username),
  password: decodeURIComponent(dbUrl.password),
  database: dbUrl.pathname.slice(1),
  charset: "utf8mb4",
  // Stacked statements are never used by this app. Leaving them enabled would
  // turn any future string-built query into a stacked-statement injection.
  multipleStatements: false,
  connectTimeout: 10000,
  waitForConnections: true,
  timezone: "Z",
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  // Close connections idle for a minute. A connection left unused longer can be
  // dropped by the server or a firewall without the pool noticing, and the
  // next query then hangs on it -- a blank page until the visitor refreshes.
  maxIdle: 2,
  idleTimeout: 60000,
});

// Ensure utf8mb4 on every connection and update health status.
pool.on("connection", function (connection) {
  if (dbHealthy !== true) {
    dbHealthy = true;
    console.info("[DB] Database is reachable.");
  }
  connection.query("SET NAMES 'utf8mb4' COLLATE 'utf8mb4_unicode_ci'");
  // `timezone: "Z"` makes mysql2 write and read DATETIMEs as UTC, so NOW(),
  // CURDATE() and column/trigger defaults must be UTC too, or comparisons such
  // as `publishAt <= NOW()` drift by the server's offset.
  connection.query("SET time_zone = '+00:00'");
});

pool.on("error", (err) => {
  console.error(`[ERROR] [DB] Pool Error: ${err.message}`);
  if (["PROTOCOL_CONNECTION_LOST", "ECONNREFUSED", "EHOSTUNREACH", "ETIMEDOUT", "ENOTFOUND", "ECONNRESET"].includes(err.code)) {
    dbHealthy = false;
  }
});

// Initial connection probe
checkAtStartup(pool, function (err, connection) {
  if (err) {
    dbHealthy = false;
    console.error(`[ERROR] [DB] There was an error connecting:\n ${err.stack}`);
    return;
  }
  dbHealthy = true;
  console.info(`[DB] Database pool connection is successful.`);
  connection.release();
});

// Periodic health check — keeps dbHealthy accurate after mid-session DB drops.
const HEALTH_CHECK_INTERVAL_MS = 10_000;
if (startupChecks) setInterval(() => {
  pool.getConnection((err, connection) => {
    if (err) {
      if (dbHealthy !== false) {
        dbHealthy = false;
        console.error("[DB] Health check failed — database is unreachable:", err.message);
      }
      return;
    }
    if (dbHealthy !== true) {
      dbHealthy = true;
      console.info("[DB] Health check passed — database is reachable.");
    }
    connection.release();
  });
}, HEALTH_CHECK_INTERVAL_MS);

// ---------------------------------------------------------------------------
// LuckPerms pool — separate MySQL instance
// ---------------------------------------------------------------------------

const luckpermsPool = mysql2.createPool({
  connectionLimit: 5,
  host: lpUrl.hostname,
  port: parseInt(lpUrl.port) || 3306,
  user: decodeURIComponent(lpUrl.username),
  password: decodeURIComponent(lpUrl.password),
  database: lpUrl.pathname.slice(1),
  charset: "utf8mb4",
  connectTimeout: 10000,
  waitForConnections: true,
  timezone: "Z",
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  // Close connections idle for a minute. A connection left unused longer can be
  // dropped by the server or a firewall without the pool noticing, and the
  // next query then hangs on it -- a blank page until the visitor refreshes.
  maxIdle: 2,
  idleTimeout: 60000,
});

luckpermsPool.on("connection", function (connection) {
  console.info("[DB] LuckPerms pool connection established.");
  connection.query("SET NAMES 'utf8mb4' COLLATE 'utf8mb4_unicode_ci'");
});

luckpermsPool.on("error", (err) => {
  console.error(`[ERROR] [DB] LuckPerms Pool Error: ${err.message}`);
});

checkAtStartup(luckpermsPool, function (err, connection) {
  if (err) {
    console.error(`[ERROR] [DB] LuckPerms connection failed:\n ${err.stack}`);
    return;
  }
  console.info("[DB] LuckPerms pool connection is successful.");
  connection.release();
});

export const luckpermsDb = luckpermsPool;

// ---------------------------------------------------------------------------
// QuickShop pool — separate MySQL instance (shop directory database)
// ---------------------------------------------------------------------------

const quickshopPool = mysql2.createPool({
  connectionLimit: 5,
  host: qsUrl.hostname,
  port: parseInt(qsUrl.port) || 3306,
  user: decodeURIComponent(qsUrl.username),
  password: decodeURIComponent(qsUrl.password),
  database: qsUrl.pathname.slice(1),
  charset: "utf8mb4",
  connectTimeout: 10000,
  waitForConnections: true,
  timezone: "Z",
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  // Close connections idle for a minute. A connection left unused longer can be
  // dropped by the server or a firewall without the pool noticing, and the
  // next query then hangs on it -- a blank page until the visitor refreshes.
  maxIdle: 2,
  idleTimeout: 60000,
});

quickshopPool.on("connection", function (connection) {
  console.info("[DB] QuickShop pool connection established.");
  connection.query("SET NAMES 'utf8mb4' COLLATE 'utf8mb4_unicode_ci'");
});

quickshopPool.on("error", (err) => {
  console.error(`[ERROR] [DB] QuickShop Pool Error: ${err.message}`);
});

checkAtStartup(quickshopPool, function (err, connection) {
  if (err) {
    console.error(`[ERROR] [DB] QuickShop connection failed:\n ${err.stack}`);
    return;
  }
  console.info("[DB] QuickShop pool connection is successful.");
  connection.release();
});

export const quickshopDb = quickshopPool;

// ---------------------------------------------------------------------------
// Punishments pool — separate MySQL instance (LiteBans database)
// ---------------------------------------------------------------------------

const punishmentsPool = mysql2.createPool({
  connectionLimit: 5,
  host: pnUrl.hostname,
  port: parseInt(pnUrl.port) || 3306,
  user: decodeURIComponent(pnUrl.username),
  password: decodeURIComponent(pnUrl.password),
  database: pnUrl.pathname.slice(1),
  charset: "utf8mb4",
  connectTimeout: 10000,
  waitForConnections: true,
  timezone: "Z",
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  // Close connections idle for a minute. A connection left unused longer can be
  // dropped by the server or a firewall without the pool noticing, and the
  // next query then hangs on it -- a blank page until the visitor refreshes.
  maxIdle: 2,
  idleTimeout: 60000,
});

punishmentsPool.on("connection", function (connection) {
  console.info("[DB] Punishments pool connection established.");
  connection.query("SET NAMES 'utf8mb4' COLLATE 'utf8mb4_unicode_ci'");
});

punishmentsPool.on("error", (err) => {
  console.error(`[ERROR] [DB] Punishments Pool Error: ${err.message}`);
});

checkAtStartup(punishmentsPool, function (err, connection) {
  if (err) {
    console.error(`[ERROR] [DB] Punishments connection failed:\n ${err.stack}`);
    return;
  }
  console.info("[DB] Punishments pool connection is successful.");
  connection.release();
});

export const punishmentsDb = punishmentsPool;

// ---------------------------------------------------------------------------
// Default export: mysql2 pool (drop-in replacement for the old `mysql` pool)
// ---------------------------------------------------------------------------

export default pool;
