import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@sapphire/framework", () => ({ Command: class {}, RegisterBehavior: {} }));

const c = vi.hoisted(() => ({ fetch: null, order: [] }));
vi.mock("node-fetch", () => ({ default: (...a) => c.fetch(...a) }));
vi.mock("../../api/common.js", () => ({ internalApiHeaders: () => ({}) }));

const { PlayCommand } = await import("../../commands/play.mjs");

function makeInteraction() {
  return {
    deferred: false,
    replied: false,
    deferReply: vi.fn(async function () { c.order.push("defer"); this.deferred = true; }),
    reply: vi.fn(async () => { c.order.push("reply"); }),
    editReply: vi.fn(async () => { c.order.push("editReply"); }),
  };
}

const respondWith = (body) => {
  c.fetch = async () => { c.order.push("fetch"); return { json: async () => body }; };
};
const lastEmbed = (interaction) => interaction.editReply.mock.calls.at(-1)[0].embeds[0].toJSON();

beforeEach(() => { c.order.length = 0; });

describe("/play", () => {
  it("acknowledges the interaction before calling the site API", async () => {
    respondWith({ data: [{ displayName: "Survival", serverConnectionAddress: "play.example.test" }] });
    const interaction = makeInteraction();
    await new PlayCommand({}, {}).chatInputRun(interaction);
    expect(c.order).toEqual(["defer", "fetch", "editReply"]);
    expect(lastEmbed(interaction).fields).toEqual([
      { name: "Survival", value: "play.example.test", inline: true },
    ]);
  });

  it("shows a plain message when the API gives no servers and no message", async () => {
    respondWith({ success: false });
    const interaction = makeInteraction();
    await new PlayCommand({}, {}).chatInputRun(interaction);
    expect(lastEmbed(interaction)).toMatchObject({ title: "No Servers", description: "No servers are available." });
  });

  it("shows at most 25 servers, the most an embed can hold", async () => {
    respondWith({
      data: Array.from({ length: 30 }, (_, n) => ({ displayName: `S${n}`, serverConnectionAddress: `s${n}.example.test` })),
    });
    const interaction = makeInteraction();
    await new PlayCommand({}, {}).chatInputRun(interaction);
    expect(lastEmbed(interaction).fields).toHaveLength(25);
  });

  it("replies instead of hanging when the site API cannot be reached", async () => {
    c.fetch = async () => { throw new Error("ECONNREFUSED"); };
    const interaction = makeInteraction();
    await new PlayCommand({}, {}).chatInputRun(interaction);
    expect(lastEmbed(interaction).title).toBe("No Servers");
  });
});
