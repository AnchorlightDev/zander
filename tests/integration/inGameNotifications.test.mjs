import { beforeEach, describe, expect, it, vi } from "vitest";

const db = { query: vi.fn() };
vi.mock("../../controllers/databaseController.js", () => ({ default: db }));
const byUUID = vi.fn();
vi.mock("../../controllers/userController.js", () => ({ UserGetter: class { byUUID(uuid) { return byUUID(uuid); } } }));

const { default: routes } = await import("../../api/routes/userNotifications.js");
const { resolveScope } = await import("../../lib/apiKeys.js");

const handlers = {};
routes({ post: (path, handler) => { handlers[path.replace("/api/user/notifications/", "")] = handler; } });
const STEVE = "11111111-2222-3333-4444-555555555555";

async function post(path, body) {
  let status = 200; let sent;
  const res = { status(code) { status = code; return res; }, send(value) { sent = value; return res; } };
  await handlers[path]({ body }, res);
  return { status, ...sent };
}

/** Answer each query with the next set of rows; returns the SQL that ran. */
function answers(...results) {
  const sql = [];
  db.query.mockImplementation((text, params, callback) => {
    sql.push([text.replace(/\s+/g, " ").trim(), params]);
    callback(null, results.shift() ?? { affectedRows: 0 });
  });
  return sql;
}

beforeEach(() => {
  db.query.mockReset();
  byUUID.mockReset().mockResolvedValue({ userId: 8 });
});

describe("pending notifications for the proxy", () => {
  const row = (id, change) => ({
    notificationId: id, uuid: STEVE, title: `n${id}`, ticketId: null, notificationType: "other",
    inGame: null, inGameTickets: null, inGameForums: null, inGameEvents: null, ...change,
  });

  it("sends only what each player wants, but uses up the rest", async () => {
    const sql = answers([
      row(1),
      row(2, { ticketId: 4, inGame: 1, inGameTickets: 0, inGameForums: 1, inGameEvents: 1 }),
      row(3, { notificationType: "forum_reply", inGame: 1, inGameTickets: 1, inGameForums: 1, inGameEvents: 1 }),
      row(4, { notificationType: "event_reminder", inGame: 1, inGameTickets: 1, inGameForums: 1, inGameEvents: 0 }),
      row(5, { inGame: 0, inGameTickets: 1, inGameForums: 1, inGameEvents: 1 }),
    ]);
    const result = await post("pending", { uuids: [STEVE] });
    expect(result.data.map((n) => n.title)).toEqual(["n1", "n3"]);
    expect(sql[1][1]).toEqual([1, 2, 3, 4, 5]);
  });

  it("refuses anything that is not a list of UUIDs", async () => {
    for (const uuids of [undefined, "x", [STEVE, "' OR 1=1"], [null]]) {
      expect((await post("pending", { uuids })).status).toBe(400);
    }
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe("a player's alerts", () => {
  it("keeps the page in range and marks only what it shows as read", async () => {
    const sql = answers([{ total: 7 }], [
      { notificationId: 2, title: "T", message: "M", isRead: 0, ageSeconds: 9 },
      { notificationId: 1, title: "Old", message: "M", isRead: 1, ageSeconds: 99 },
    ]);
    const { data } = await post("view", { uuid: STEVE, page: 50 });
    expect(data).toMatchObject({ total: 7, page: 2, pages: 2 });
    expect(data.items[0]).toMatchObject({ title: "T", isNew: true, ageSeconds: 9 });
    expect(data.items[0].url).toMatch(/\/notifications\/visit\/2$/);
    expect(sql[2]).toEqual(["UPDATE userNotifications SET isRead = 1 WHERE notificationId IN (?)", [2]]);
  });

  it("changes one setting and returns them all", async () => {
    const sql = answers({ affectedRows: 1 }, [{ inGame: 1, inGameTickets: 1, inGameForums: 0, inGameEvents: 1 }]);
    const { data } = await post("settings", { uuid: STEVE, setting: "forums", enabled: false });
    expect(sql[0][0]).toContain("(userId, inGameForums)");
    expect(sql[0][1]).toEqual([8, false]);
    expect(data).toEqual({ inGame: true, tickets: true, forums: false, events: true });
  });

  it("defaults to everything on, and ignores an unknown setting", async () => {
    const sql = answers([]);
    const { data } = await post("settings", { uuid: STEVE, setting: "isAdmin", enabled: true });
    expect(sql).toHaveLength(1);
    expect(data).toEqual({ inGame: true, tickets: true, forums: true, events: true });
  });

  it("clears them and says how many", async () => {
    const sql = answers({ affectedRows: 3 });
    expect((await post("clear", { uuid: STEVE })).data).toEqual({ cleared: 3 });
    expect(sql[0][1]).toEqual([8]);
  });

  it("answers 404 for an unknown player", async () => {
    byUUID.mockResolvedValue(null);
    expect((await post("clear", { uuid: STEVE })).status).toBe(404);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe("API key scope", () => {
  it("uses the user scope the proxy already has", () => {
    expect(resolveScope("/api/user/notifications/pending")).toBe("user");
  });
});
