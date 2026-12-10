import type { CockpitTerminalInfo } from "@zashiki/shared";
import { describe, expect, it } from "vitest";
import {
  type OrgListItem,
  placeGoneRows,
  resolveAnchor,
  rowAbove,
} from "./trash-delete-model.js";

const row = (id: string): CockpitTerminalInfo =>
  ({
    cockpitTerminalId: id,
    name: id,
    org: "kilo",
    repo: id,
    state: "idle",
    title: null,
    sid: id,
    active: false,
  }) as CockpitTerminalInfo;

const ids = (items: OrgListItem[]): string[] =>
  items.map((i) =>
    i.kind === "row"
      ? i.session.cockpitTerminalId
      : `gone:${i.cockpitTerminalId}`,
  );

describe("rowAbove", () => {
  it("returns the row above, or null for the first row", () => {
    const rows = [row("a"), row("b"), row("c")];
    expect(rowAbove(rows, "b")).toBe("a");
    expect(rowAbove(rows, "a")).toBeNull();
  });
});

describe("placeGoneRows", () => {
  it("puts a closing row back where its row was", () => {
    expect(
      ids(
        placeGoneRows(
          [row("a"), row("c")],
          [
            {
              cockpitTerminalId: "b",
              cockpitTerminal: row("b"),
              org: "kilo",
              afterId: "a",
              index: 1,
            },
          ],
        ),
      ),
    ).toEqual(["a", "gone:b", "c"]);
  });

  it("puts the closing row of a first row at the top", () => {
    expect(
      ids(
        placeGoneRows(
          [row("b")],
          [
            {
              cockpitTerminalId: "a",
              cockpitTerminal: row("a"),
              org: "kilo",
              afterId: null,
              index: 0,
            },
          ],
        ),
      ),
    ).toEqual(["gone:a", "b"]);
  });

  it("keeps consecutive deletions in order (the anchor can itself be a closing row)", () => {
    expect(
      ids(
        placeGoneRows(
          [row("a"), row("d")],
          [
            {
              cockpitTerminalId: "b",
              cockpitTerminal: row("b"),
              org: "kilo",
              afterId: "a",
              index: 1,
            },
            {
              cockpitTerminalId: "c",
              cockpitTerminal: row("c"),
              org: "kilo",
              afterId: "b",
              index: 2,
            },
          ],
        ),
      ),
    ).toEqual(["a", "gone:b", "gone:c", "d"]);
  });

  it("places a closing row after its anchor's closing row even when the anchor left the list later", () => {
    expect(
      ids(
        placeGoneRows(
          [row("a"), row("d")],
          [
            {
              cockpitTerminalId: "c",
              cockpitTerminal: row("c"),
              org: "kilo",
              afterId: "b",
              index: 2,
            },
            {
              cockpitTerminalId: "b",
              cockpitTerminal: row("b"),
              org: "kilo",
              afterId: "a",
              index: 1,
            },
          ],
        ),
      ),
    ).toEqual(["a", "gone:b", "gone:c", "d"]);
  });

  it("keeps deletion order for closing rows that share an anchor", () => {
    // c was below b; once b is a closing row, the row above c is a.
    expect(
      ids(
        placeGoneRows(
          [row("a"), row("d")],
          [
            {
              cockpitTerminalId: "b",
              cockpitTerminal: row("b"),
              org: "kilo",
              afterId: "a",
              index: 1,
            },
            {
              cockpitTerminalId: "c",
              cockpitTerminal: row("c"),
              org: "kilo",
              afterId: "a",
              index: 1,
            },
          ],
        ),
      ),
    ).toEqual(["a", "gone:b", "gone:c", "d"]);
    expect(
      ids(
        placeGoneRows(
          [row("c")],
          [
            {
              cockpitTerminalId: "a",
              cockpitTerminal: row("a"),
              org: "kilo",
              afterId: null,
              index: 0,
            },
            {
              cockpitTerminalId: "b",
              cockpitTerminal: row("b"),
              org: "kilo",
              afterId: null,
              index: 0,
            },
          ],
        ),
      ),
    ).toEqual(["gone:a", "gone:b", "c"]);
  });

  it("falls back to the deletion-time position when the anchor left without a closing row", () => {
    expect(
      ids(
        placeGoneRows(
          [row("a"), row("d")],
          [
            {
              cockpitTerminalId: "c",
              cockpitTerminal: row("c"),
              org: "kilo",
              afterId: "b",
              index: 1,
            },
          ],
        ),
      ),
    ).toEqual(["a", "gone:c", "d"]);
  });
});

describe("resolveAnchor", () => {
  it("follows expired closing rows up to a row that is still listed", () => {
    const retired = new Map<string, string | null>([
      ["c", "b"],
      ["b", "a"],
    ]);
    expect(resolveAnchor("c", retired)).toBe("a");
    expect(resolveAnchor("d", retired)).toBe("d");
    expect(resolveAnchor("x", new Map([["x", null]]))).toBeNull();
  });
});
