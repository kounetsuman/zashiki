import type { CockpitTerminalInfo } from "@zashiki/shared";
import { describe, expect, it } from "vitest";
import {
  type OrgListItem,
  placeGoneRows,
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
  it("puts a placeholder back where its row was", () => {
    expect(
      ids(
        placeGoneRows(
          [row("a"), row("c")],
          [{ cockpitTerminalId: "b", org: "kilo", afterId: "a" }],
        ),
      ),
    ).toEqual(["a", "gone:b", "c"]);
  });

  it("puts the placeholder of a first row at the top", () => {
    expect(
      ids(
        placeGoneRows(
          [row("b")],
          [{ cockpitTerminalId: "a", org: "kilo", afterId: null }],
        ),
      ),
    ).toEqual(["gone:a", "b"]);
  });

  it("keeps consecutive deletions in order (the anchor can itself be a placeholder)", () => {
    expect(
      ids(
        placeGoneRows(
          [row("a"), row("d")],
          [
            { cockpitTerminalId: "b", org: "kilo", afterId: "a" },
            { cockpitTerminalId: "c", org: "kilo", afterId: "b" },
          ],
        ),
      ),
    ).toEqual(["a", "gone:b", "gone:c", "d"]);
  });

  it("puts a placeholder whose anchor has also gone at the end", () => {
    expect(
      ids(
        placeGoneRows(
          [row("c")],
          [{ cockpitTerminalId: "b", org: "kilo", afterId: "a" }],
        ),
      ),
    ).toEqual(["c", "gone:b"]);
  });
});
