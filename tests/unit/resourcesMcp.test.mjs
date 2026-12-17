import { describe, it, expect, vi, beforeEach } from "vitest";

const categories = [{ categoryId: 1, slug: "bible-apps", name: "Bible Apps", description: null }];
const pending = {
  resourceId: 9, categoryId: 1, title: "YouVersion", url: "https://bible.com", description: "Bible app",
  status: "pending", submittedByName: "Steve", deadlineAt: "2026-12-05T00:00:00Z", category: { name: "Bible Apps" }, votes: [],
};
const approved = { ...pending, resourceId: 3, status: "approved", decidedAt: "2026-11-01T00:00:00Z", decisionMethod: "vote" };

const listResources = vi.fn(async (status) => (status === "pending" ? [pending] : [approved]));
const castVote = vi.fn(async () => ({ ok: true, decided: false, resource: pending, tally: { approve: 1, reject: 0, needed: 2 } }));
const decideManually = vi.fn(async () => ({ ok: true, resource: { ...pending, status: "approved", decisionMethod: "override" } }));
const submitResource = vi.fn(async (input) => ({ ok: true, resource: { ...pending, ...input, resourceId: 10 } }));

vi.mock("../../api/common.js", () => ({ generateLog: async () => {} }));
vi.mock("../../controllers/resourceController.js", () => ({
  listCategories: vi.fn(async () => categories),
  listResources,
  getResourceById: vi.fn(async (id) => (Number(id) === 9 ? pending : null)),
}));
vi.mock("../../services/resourceReviewService.js", () => ({
  castVote,
  decideManually,
  submitResource,
  getTally: vi.fn(async () => ({ approve: 1, reject: 1, needed: 2, eligible: 3 })),
  getVoterNames: vi.fn(async () => ({ approve: ["Mod"], reject: ["Admin"] })),
}));

const { resourceTools } = await import("../../lib/mcp/tools/resources.mjs");
const tool = (name) => resourceTools.find((t) => t.name === name);
const member = { user: { userId: 20, username: "Steve", discordId: "123", permissions: [] } };
const reviewer = { user: { userId: 5, username: "Mod", permissions: ["zander.web.resources.review"] } };
const manager = { user: { userId: 6, username: "Admin", permissions: ["zander.web.resources"] } };

describe("MCP resources tools", () => {
  beforeEach(() => vi.clearAllMocks());

  it("are behind the resources module switch", () => {
    for (const t of resourceTools) expect(t.feature).toBe("resources");
    expect(tool("resources_vote").permission).toEqual(["zander.web.resources.review"]);
    expect(tool("resources_decide").permission).toEqual(["zander.web.resources"]);
  });

  it("lets anyone list published resources, but only staff see suggestions", async () => {
    expect((await tool("resources_list").handler({}, member))[0]).toMatchObject({ resourceId: 3, status: "approved", decision: "vote" });
    await expect(tool("resources_list").handler({ status: "pending" }, member)).rejects.toThrow(/zander\.web\.resources/);
    const out = await tool("resources_list").handler({ status: "pending", category: "bible-apps" }, reviewer);
    expect(out[0]).toMatchObject({ resourceId: 9, status: "pending", suggestedBy: "Steve" });
  });

  it("explains which categories exist when one is not found", async () => {
    await expect(tool("resources_list").handler({ category: "games" }, member)).rejects.toThrow(/Categories: Bible Apps/);
  });

  it("shows the tally and who voted each way", async () => {
    const out = await tool("resources_get").handler({ resourceId: 9 }, reviewer);
    expect(out.votes).toEqual({ approve: 1, reject: 1, needed: 2, reviewers: 3 });
    expect(out.approvedBy).toEqual(["Mod"]);
    expect(out.rejectedBy).toEqual(["Admin"]);
  });

  it("votes as the signed-in reviewer and refuses non-reviewers", async () => {
    const out = await tool("resources_vote").handler({ resourceId: 9, vote: "approve" }, reviewer);
    expect(castVote).toHaveBeenCalledWith(9, 5, "approve");
    expect(out.message).toMatch(/1 approve, 0 reject, 2 needed/);
    await expect(tool("resources_vote").handler({ resourceId: 9, vote: "approve" }, manager)).rejects.toThrow(/review/);
  });

  it("passes a service refusal back as a readable error", async () => {
    castVote.mockResolvedValueOnce({ ok: false, error: "This suggestion has already been approved." });
    await expect(tool("resources_vote").handler({ resourceId: 9, vote: "reject" }, reviewer)).rejects.toThrow("already been approved");
  });

  it("lets a manager decide now", async () => {
    const out = await tool("resources_decide").handler({ resourceId: 9, decision: "approved" }, manager);
    expect(decideManually).toHaveBeenCalledWith(9, "approved", 6);
    expect(out).toMatchObject({ status: "approved", decision: "override" });
  });

  it("suggests as the signed-in member through the site's submission path", async () => {
    await tool("resources_suggest").handler(
      { category: "Bible Apps", title: "Blue Letter Bible", description: "Study tools", url: "https://blueletterbible.org" },
      member
    );
    expect(submitResource).toHaveBeenCalledWith(
      { categoryId: 1, title: "Blue Letter Bible", description: "Study tools", url: "https://blueletterbible.org" },
      { userId: 20, name: "Steve", discordId: "123" },
      "web"
    );
    submitResource.mockResolvedValueOnce({ ok: false, errors: ["That link is already listed."] });
    await expect(
      tool("resources_suggest").handler({ category: "1", title: "x", description: "y", url: "https://bible.com" }, member)
    ).rejects.toThrow("already listed");
  });
});
