import { describe, it, expect, vi, beforeEach } from "vitest";

// Four profile setters fired their UPDATE and returned straight away, so the
// profile editor said "saved" even when the database refused the write.

let nextError = null;
vi.mock("../../controllers/databaseController.js", () => {
  const query = (sql, params, cb) => {
    const error = nextError;
    nextError = null;
    setImmediate(() => cb(error, error ? undefined : { affectedRows: 1 }));
  };
  return { default: { query }, luckpermsDb: { query }, withPoolTransaction: vi.fn() };
});
vi.mock("../../api/common.js", () => ({ hashEmail: () => "hash" }));

const {
  setProfileDisplayPreferences,
  setProfileUserInterests,
  setProfileSocialConnections,
  setProfileUserAboutMe,
} = await import("../../controllers/userController.js");

const setters = {
  "display preferences": () => setProfileDisplayPreferences(1, "CRAFTATAR", null),
  interests: () => setProfileUserInterests(1, "building"),
  "social connections": () => setProfileSocialConnections(1, "a", "b", "c", "d", "e", "f"),
  "about me": () => setProfileUserAboutMe(1, "<p>hello</p>"),
};

beforeEach(() => {
  nextError = null;
});

describe("profile setters", () => {
  for (const [name, save] of Object.entries(setters)) {
    it(`${name}: fails when the database refuses the write`, async () => {
      nextError = new Error("Data too long");
      await expect(save()).rejects.toThrow("Data too long");
    });

    it(`${name}: resolves once the write has finished`, async () => {
      await expect(save()).resolves.toBe(true);
    });
  }
});
