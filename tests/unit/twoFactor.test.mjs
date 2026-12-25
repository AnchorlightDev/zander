import { describe, expect, it } from "vitest";
import {
  codeForStep,
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  generateSecret,
  hashRecoveryCode,
  matchingStep,
  setupUri,
  staffNeedSecondStep,
} from "../../lib/twoFactor.mjs";

// The secret from RFC 6238 ("12345678901234567890"), in base32.
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("authenticator codes", () => {
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ])("matches the RFC 6238 example at %i seconds", (seconds, code) => {
    expect(codeForStep(RFC_SECRET, Math.floor(seconds / 30))).toBe(code);
  });

  it("accepts one step either side and nothing further", () => {
    const now = 1_800_000_000_000;
    const step = now / 30_000;
    const secret = generateSecret();
    for (const offset of [-1, 0, 1]) expect(matchingStep(secret, codeForStep(secret, step + offset), now)).toBe(step + offset);
    expect(matchingStep(RFC_SECRET, codeForStep(RFC_SECRET, step + 2), now)).toBeNull();
    expect(matchingStep(RFC_SECRET, codeForStep(RFC_SECRET, step - 2), now)).toBeNull();
  });

  it("rejects anything that is not six digits", () => {
    for (const code of ["", null, undefined, "12345", "1234567", "abcdef"]) expect(matchingStep(RFC_SECRET, code)).toBeNull();
  });

  it("builds an address authenticator apps can read", () => {
    const uri = new URL(setupUri("ABC", "Alex_B", "My Site"));
    expect(uri.protocol).toBe("otpauth:");
    expect(uri.searchParams.get("secret")).toBe("ABC");
    expect(uri.searchParams.get("issuer")).toBe("My Site");
  });
});

describe("secrets at rest", () => {
  it("can only be read back with the same key, unchanged", () => {
    const stored = encryptSecret(RFC_SECRET, "key one");
    expect(stored).not.toContain(RFC_SECRET);
    expect(decryptSecret(stored, "key one")).toBe(RFC_SECRET);
    expect(() => decryptSecret(stored, "key two")).toThrow();
    const changed = Buffer.from(stored, "base64");
    changed[changed.length - 1] ^= 1;
    expect(() => decryptSecret(changed.toString("base64"), "key one")).toThrow();
  });
});

describe("recovery codes", () => {
  it("are distinct and match however they are typed", () => {
    const codes = generateRecoveryCodes();
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^([A-Z2-7]{4}-){3}[A-Z2-7]{4}$/);
      expect(hashRecoveryCode(` ${code.toLowerCase().replaceAll("-", " ")} `)).toBe(hashRecoveryCode(code));
    }
    expect(hashRecoveryCode("123456")).toBeNull();
    expect(hashRecoveryCode(undefined)).toBeNull();
  });
});

describe("who needs a second step", () => {
  it("covers staff ranks and anyone who can open the dashboard", () => {
    expect(staffNeedSecondStep(["meta.staff.1"], {})).toBe(true);
    expect(staffNeedSecondStep(["zander.web.dashboard"], {})).toBe(true);
    expect(staffNeedSecondStep(["*"], {})).toBe(true);
    expect(staffNeedSecondStep(["meta.staff.0", "some.perk"], {})).toBe(false);
    expect(staffNeedSecondStep([], {})).toBe(false);
  });

  it("can be switched off", () => {
    expect(staffNeedSecondStep(["*"], { web: { staffTwoStep: false } })).toBe(false);
  });
});
