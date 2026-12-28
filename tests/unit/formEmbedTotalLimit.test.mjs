import { describe, it, expect, vi } from "vitest";

vi.mock("../../controllers/discordController.js", () => ({ client: null }));

const { buildSubmissionEmbed } = await import("../../services/formDiscordService.js");

/** Discord counts title, description, footer, author and every field name and value. */
function embedLength(embed) {
  const json = embed.toJSON();
  let total = (json.title || "").length + (json.description || "").length;
  total += (json.footer?.text || "").length + (json.author?.name || "").length;
  for (const f of json.fields || []) total += f.name.length + f.value.length;
  return total;
}

const paragraphs = (count, length) =>
  Array.from({ length: count }, (_, i) => ({ fieldKey: `q${i}`, label: `Question ${i}`, fieldType: "textarea" }))
    .map((f) => ({ field: f, answer: "x".repeat(length) }));

function build(rows) {
  return buildSubmissionEmbed({
    form: { name: "Staff application" },
    fields: rows.map((r) => r.field),
    answers: Object.fromEntries(rows.map((r) => [r.field.fieldKey, r.answer])),
    submissionId: 12,
    submitter: "Steve",
  });
}

describe("buildSubmissionEmbed", () => {
  it("keeps a long application under Discord's 6000 character embed limit", () => {
    const embed = build(paragraphs(10, 1000));
    expect(embedLength(embed)).toBeLessThanOrEqual(6000);
    const json = embed.toJSON();
    expect(json.fields.length).toBeGreaterThan(0);
    expect(json.fields[0].value).toBe("x".repeat(1000));
    expect(json.description).toMatch(/open the dashboard for the rest/);
  });

  it("stays under the limit with 25 long labels and answers", () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      field: { fieldKey: `q${i}`, label: "L".repeat(256), fieldType: "textarea" },
      answer: "y".repeat(2000),
    }));
    expect(embedLength(build(rows))).toBeLessThanOrEqual(6000);
  });

  it("leaves a short submission whole", () => {
    const json = build(paragraphs(3, 50)).toJSON();
    expect(json.fields).toHaveLength(3);
    expect(json.description).toBeUndefined();
  });
});
