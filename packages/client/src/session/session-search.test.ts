import type { SessionEvent } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import {
  matchedText,
  sessionSearchQuery,
  titledSearchGroups,
} from "./session-search.js";

const event = (over: Partial<SessionEvent>): SessionEvent => ({
  at: 1,
  kind: "prompt",
  text: "",
  ...over,
});

describe("sessionSearchQuery", () => {
  it("trims what was typed and holds back anything under two characters", () => {
    expect(sessionSearchQuery("  deploy ")).toBe("deploy");
    expect(sessionSearchQuery(" a ")).toBeNull();
    expect(sessionSearchQuery("")).toBeNull();
    expect(sessionSearchQuery("認証")).toBe("認証");
    expect(sessionSearchQuery("認")).toBeNull();
  });
});

describe("matchedText", () => {
  it("splits the row's text around the first place it holds the query, ignoring case", () => {
    expect(
      matchedText(event({ text: "run the Login test, then login" }), "login"),
    ).toEqual({
      before: "run the ",
      match: "Login",
      after: " test, then login",
    });
  });

  it("starts the row's text a little before a match that is far in", () => {
    const text = `${"x".repeat(60)} deploy now`;
    expect(matchedText(event({ text }), "deploy")).toEqual({
      before: `…${"x".repeat(29)} `,
      match: "deploy",
      after: " now",
    });
  });

  it("takes one line around the query from the whole text when the row's text does not hold it", () => {
    const whole = `${"x".repeat(40)} check\n  acme-api/src/db.rs\nnext`;
    expect(
      matchedText(event({ text: "x".repeat(40), fullText: whole }), "DB.rs"),
    ).toEqual({
      before: "…xxxxxxxx check acme-api/src/",
      match: "db.rs",
      after: " next",
    });
  });

  it("cuts the line between characters, not inside one", () => {
    const emoji = "😀";
    expect(
      matchedText(event({ text: `${emoji.repeat(20)}xy deploy` }), "deploy"),
    ).toEqual({
      before: `…${emoji.repeat(14)}xy `,
      match: "deploy",
      after: "",
    });
    const whole = `${emoji.repeat(20)}xy deploy xy${emoji.repeat(150)}`;
    const { before, after } = matchedText(
      event({ text: "", fullText: whole }),
      "deploy",
    );
    expect(before).toBe(`…${emoji.repeat(14)}xy `);
    expect(after).toBe(` xy${emoji.repeat(98)}`);
  });

  it("starts the line at the start of a short whole text", () => {
    expect(
      matchedText(
        event({ text: "First.", fullText: "First.\nThen the cache." }),
        "cache",
      ),
    ).toEqual({ before: "First. Then the ", match: "cache", after: "." });
  });

  it("shows the row's text unmarked when neither text holds the query", () => {
    expect(matchedText(event({ text: "pnpm test" }), "cargo")).toEqual({
      before: "pnpm test",
      match: "",
      after: "",
    });
  });

  it("marks the right characters in text whose lower case is longer", () => {
    expect(matchedText(event({ text: "İstanbul deploy" }), "deploy")).toEqual({
      before: "İstanbul ",
      match: "deploy",
      after: "",
    });
  });
});

describe("titledSearchGroups", () => {
  it("titles each terminal's hits in the server's order and leaves out terminals it cannot title", () => {
    const hit = { position: 0, event: event({ text: "deploy" }) };
    const titles: Record<string, string> = { t1: "acme-api", t3: "acme-web" };
    expect(
      titledSearchGroups(
        [
          { cockpitTerminalId: "t3", hits: [hit] },
          { cockpitTerminalId: "t2", hits: [hit] },
          { cockpitTerminalId: "t1", hits: [hit] },
        ],
        (id) => titles[id],
      ).map(({ cockpitTerminalId, title }) => [cockpitTerminalId, title]),
    ).toEqual([
      ["t3", "acme-web"],
      ["t1", "acme-api"],
    ]);
  });
});
