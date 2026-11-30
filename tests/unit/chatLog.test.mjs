import { describe, expect, it } from "vitest";
import {
  CHAT_LOG_TYPES,
  formatChatLogEntry,
  legacyBodyToEntry,
  parseChatLogEntry,
} from "../../lib/chatLog.mjs";
import { resolveScope } from "../../lib/apiKeys.js";

const parse = (body) => {
  const result = parseChatLogEntry(body);
  if (!result.ok) throw new Error(result.message);
  return result.entry;
};

describe("parseChatLogEntry", () => {
  it("accepts every type with its required fields", () => {
    expect(Object.keys(CHAT_LOG_TYPES)).toEqual(["chat", "join", "leave", "switch", "command", "directMessage"]);
    expect(parse({ type: "join", username: " Steve " })).toEqual({ type: "join", username: "Steve" });
    expect(parse({ type: "command", username: "Steve", server: "hub", command: "/spawn", extra: "dropped" })).toEqual({
      type: "command",
      username: "Steve",
      server: "hub",
      command: "/spawn",
    });
  });

  it("rejects unknown types and missing fields with a reason", () => {
    expect(parseChatLogEntry({ type: "nope", username: "x" })).toMatchObject({ ok: false });
    expect(parseChatLogEntry({})).toMatchObject({ ok: false });
    expect(parseChatLogEntry({ type: "chat", username: "Steve", server: "hub" })).toEqual({
      ok: false,
      message: "content is required for a chat log entry.",
    });
    expect(parseChatLogEntry({ type: "switch", username: "Steve", server: "   " }).ok).toBe(false);
  });

  it("caps very long values so the Discord message stays under its limit", () => {
    const entry = parse({ type: "chat", username: "Steve", server: "hub", content: "a".repeat(5000) });
    expect(entry.content.length).toBeLessThan(2000);
    expect(formatChatLogEntry(entry).length).toBeLessThan(2000);
  });
});

describe("formatChatLogEntry", () => {
  it("keeps the wording the per-type routes always posted", () => {
    expect(formatChatLogEntry(parse({ type: "chat", username: "Steve", server: "hub", content: "hi all" }))).toBe(
      "**hub** | `Steve` :: hi all"
    );
    expect(formatChatLogEntry(parse({ type: "join", username: "Steve" }))).toBe(
      ":ballot_box_with_check: | `Steve` has joined the Network."
    );
    expect(formatChatLogEntry(parse({ type: "leave", username: "Steve" }))).toBe(
      ":negative_squared_cross_mark: | `Steve` has left the Network."
    );
    expect(formatChatLogEntry(parse({ type: "switch", username: "Steve", server: "survival" }))).toBe(
      ":twisted_rightwards_arrows: | `Steve` switched to `survival`"
    );
    expect(formatChatLogEntry(parse({ type: "command", username: "Steve", server: "hub", command: "/spawn" }))).toBe(
      ":floppy_disk: | **hub** | `Steve` executed command `/spawn`"
    );
    expect(
      formatChatLogEntry(parse({ type: "directMessage", username: "Steve", target: "Alex", server: "hub", content: "yo" }))
    ).toBe(":speaking_head: | **hub** | `Steve` => `Alex`: `yo`");
  });

  it("stops a backtick in player text from escaping its code span", () => {
    const line = formatChatLogEntry(
      parse({ type: "directMessage", username: "Steve", target: "Alex", server: "hub", content: "a` **bold** `b" })
    );
    expect(line).toBe(":speaking_head: | **hub** | `Steve` => `Alex`: `a' **bold** 'b`");
  });
});

describe("legacyBodyToEntry", () => {
  it("maps the old spy route field names onto the general shape", () => {
    expect(
      parse(legacyBodyToEntry("directMessage", { usernameFrom: "Steve", usernameTo: "Alex", server: "hub", directMessage: "yo" }))
    ).toEqual({ type: "directMessage", username: "Steve", target: "Alex", server: "hub", content: "yo" });
    expect(parse(legacyBodyToEntry("command", { username: "Steve", server: "hub", command: "/spawn" }))).toEqual({
      type: "command",
      username: "Steve",
      server: "hub",
      command: "/spawn",
    });
    expect(parse(legacyBodyToEntry("chat", { username: "Steve", server: "hub", content: "hi" })).type).toBe("chat");
  });

  it("cannot be steered to another type by a type field in an old body", () => {
    expect(legacyBodyToEntry("join", { type: "chat", username: "Steve" }).type).toBe("join");
  });
});

describe("scope", () => {
  it("the general route uses the existing discord scope, so current keys keep working", () => {
    expect(resolveScope("/api/discord/log")).toBe("discord");
  });
});
