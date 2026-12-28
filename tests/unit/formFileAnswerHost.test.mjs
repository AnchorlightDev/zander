import { describe, it, expect } from "vitest";
import { validateSubmission } from "../../lib/formFields.js";

// A "file" answer is a link the browser posts back after uploading, so it
// must point at this site's own upload host, as image answers already must.

const upload = { fieldKey: "pic", label: "Picture", fieldType: "file", isRequired: false };
const submit = (pic, cloudName = "cfc") => validateSubmission([upload], { pic }, { cloudName });

describe("file answers", () => {
  it("refuses a link to another site", () => {
    const result = submit("https://evil.example/login");
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(["Picture must be an uploaded file."]);
    expect(result.answers.pic).toBe("");
  });

  it("refuses another Cloudinary account's file", () => {
    expect(submit("https://res.cloudinary.com/someone-else/image/upload/a.png").ok).toBe(false);
  });

  it("accepts a file uploaded through this site", () => {
    const url = "https://res.cloudinary.com/cfc/image/upload/v1/zander/forms/a.png";
    const result = submit(url);
    expect(result.ok).toBe(true);
    expect(result.answers.pic).toBe(url);
  });
});
