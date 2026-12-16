import { describe, it, expect } from "vitest";

/**
 * Regression: usernameMap was called in the CSV export route
 * (routes/dashboard/forms.js) but was never exported from formController.js,
 * so every form-submissions CSV export crashed with a ReferenceError.
 */

describe("formController: usernameMap export", () => {
  it("usernameMap is a named export from controllers/formController.js", async () => {
    // Static import would pull in DB connections; a dynamic re-export check
    // is enough to prove the symbol is reachable at module level.
    const moduleExports = await import("../../controllers/formController.js");
    expect(typeof moduleExports.usernameMap).toBe("function");
  });
});
