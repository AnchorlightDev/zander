import { describe, expect, it } from "vitest";
import {
  canAccessTicketCategory,
  slugifyCategoryName,
  ticketCategorySlug,
} from "../../lib/ticketCategoryAccess.mjs";

describe("ticketCategoryAccess", () => {
  it("slugifies category names the way ticket nodes are written", () => {
    expect(slugifyCategoryName("Ban Appeals!")).toBe("ban-appeals");
    expect(ticketCategorySlug({ categoryId: 4, name: "" })).toBe("category-4");
    expect(ticketCategorySlug(null)).toBe("");
  });

  it("grants a category through its own node", () => {
    const appeals = { categoryId: 2, name: "Appeals" };
    expect(canAccessTicketCategory(["zander.web.tickets.appeals"], appeals)).toBe(true);
    expect(canAccessTicketCategory(["zander.web.tickets.general"], appeals)).toBe(false);
  });

  it("grants every category, and uncategorised tickets, through the wildcard", () => {
    expect(canAccessTicketCategory(["zander.web.tickets.*"], { categoryId: 2, name: "Appeals" })).toBe(true);
    expect(canAccessTicketCategory(["zander.web.*"], null)).toBe(true);
    expect(canAccessTicketCategory(["*"], { categoryId: 9, name: "Anything" })).toBe(true);
  });

  it("denies uncategorised tickets without the wildcard", () => {
    expect(canAccessTicketCategory(["zander.web.tickets.appeals"], null)).toBe(false);
    expect(canAccessTicketCategory(undefined, null)).toBe(false);
  });
});
