import { describe, it, expect, vi } from "vitest";
import { createRequire } from "module";

vi.mock("@sapphire/framework", () => ({ Command: class {} }));

const shops = Array.from({ length: 17 }, (_, n) => ({
  shopType: "selling",
  stock: 5,
  amount: 1,
  price: 1,
  x: n, y: 64, z: n,
  itemData: { name: "DIAMOND", displayName: "Diamond" },
  userData: { username: `Seller${n}` },
}));
vi.mock("../../services/shopService.js", () => ({
  searchShops: async () => ({ success: true, data: shops }),
}));

const require = createRequire(import.meta.url);
const features = require("../../lib/config/features.cjs");
const config = require("../../lib/config/config.cjs");
const { ShopDirectoryCommand } = await import("../../commands/shopdirectory.mjs");

async function openDirectory() {
  features.shopdirectory = true;
  config.discord = { ...(config.discord || {}), botChannelId: "" };
  const handlers = {};
  const interaction = {
    user: { id: "100000000000000001" },
    channelId: "c",
    deferReply: vi.fn(),
    editReply: vi.fn(async () => ({
      createMessageComponentCollector: () => ({ on: (event, fn) => { handlers[event] = fn; } }),
    })),
    options: { getString: (name) => (name === "material" ? "diamond" : null) },
  };
  await new ShopDirectoryCommand({}, {}).chatInputRun(interaction);
  return handlers.collect;
}

function click(customId) {
  return { customId, update: vi.fn(), deferUpdate: vi.fn(async () => {}) };
}

const footerOf = (i) => i.update.mock.calls[0][0].embeds[0].toJSON().footer.text;

describe("/shopdirectory paging", () => {
  it("stays on the last page when Next is clicked again", async () => {
    const collect = await openDirectory();
    const first = click("next_page");
    const second = click("next_page");
    const extra = click("next_page");
    await collect(first);
    await collect(second);
    await expect(collect(extra)).resolves.toBeUndefined();
    expect(footerOf(first)).toMatch(/^Page 2 of 3/);
    expect(footerOf(second)).toMatch(/^Page 3 of 3/);
    expect(footerOf(extra)).toMatch(/^Page 3 of 3/);
  });

  it("stays on the first page when Previous is clicked there", async () => {
    const collect = await openDirectory();
    const back = click("prev_page");
    await expect(collect(back)).resolves.toBeUndefined();
    expect(footerOf(back)).toMatch(/^Page 1 of 3/);
  });

  it("does not reject when Discord refuses the page update", async () => {
    const collect = await openDirectory();
    const failing = click("next_page");
    failing.update = vi.fn(async () => { throw new Error("Unknown interaction"); });
    await expect(collect(failing)).resolves.toBeUndefined();
  });
});
