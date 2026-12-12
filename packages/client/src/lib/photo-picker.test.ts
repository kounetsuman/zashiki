import type { CockpitTerminalInfo } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import {
  choiceAt,
  clampSelection,
  isNewTerminalRow,
  locateChoice,
  moveGroup,
  moveRow,
  newTerminalOrg,
  type PickerGroup,
  pickerGroups,
  selectedTerminal,
} from "./photo-picker.js";

function terminal(
  cockpitTerminalId: string,
  org: string,
  state = "idle",
): CockpitTerminalInfo {
  return {
    cockpitTerminalId,
    org,
    name: org,
    state,
    title: null,
  } as CockpitTerminalInfo;
}

const ids = (group: PickerGroup | undefined) =>
  group?.terminals.map((t) => t.cockpitTerminalId);

describe("pickerGroups", () => {
  const terminals = [
    terminal("a1", "acme"),
    terminal("b1", "beta"),
    terminal("a2", "acme"),
  ];

  it("starts with the recommended terminals in the server's order, then each org in the org order", () => {
    const groups = pickerGroups(terminals, ["beta", "acme"], ["a2", "b1"]);
    expect(groups.map((g) => (g.kind === "org" ? g.org : g.kind))).toEqual([
      "recommended",
      "beta",
      "acme",
    ]);
    expect(ids(groups[0])).toEqual(["a2", "b1"]);
    expect(ids(groups[2])).toEqual(["a1", "a2"]);
  });

  it("skips recommended terminals that have closed since, and the column when none remain", () => {
    expect(ids(pickerGroups(terminals, [], ["gone", "a1"])[0])).toEqual(["a1"]);
    expect(pickerGroups(terminals, [], ["gone"])[0]?.kind).toBe("org");
  });

  it("leaves out orgs without a terminal, and adds orgs missing from the org order at the end", () => {
    const groups = pickerGroups(terminals, ["empty", "acme"], []);
    expect(groups.map((g) => g.kind === "org" && g.org)).toEqual([
      "acme",
      "beta",
    ]);
  });

  it("does not offer an exited terminal, which cannot take a paste", () => {
    const withExited = [...terminals, terminal("x", "acme", "exited")];
    const groups = pickerGroups(withExited, ["acme", "beta"], ["x"]);
    expect(groups[0]?.kind).toBe("org");
    expect(ids(groups[0])).toEqual(["a1", "a2"]);
  });
});

describe("moving the selection", () => {
  const groups = pickerGroups(
    [terminal("a1", "acme"), terminal("a2", "acme"), terminal("b1", "beta")],
    ["acme", "beta"],
    ["b1"],
  );

  it("moves within a column and stops at its ends, the last row being the one that opens a new terminal", () => {
    const start = { group: 1, row: 0 };
    expect(moveRow(groups, start, 1)).toEqual({ group: 1, row: 1 });
    expect(moveRow(groups, { group: 1, row: 1 }, 1)).toEqual({
      group: 1,
      row: 2,
    });
    expect(moveRow(groups, { group: 1, row: 2 }, 1)).toEqual({
      group: 1,
      row: 2,
    });
    expect(moveRow(groups, start, -1)).toEqual(start);
  });

  it("moves to another column at its first terminal, and stops at the ends", () => {
    expect(moveGroup(groups, { group: 1, row: 1 }, 1)).toEqual({
      group: 2,
      row: 0,
    });
    expect(moveGroup(groups, { group: 2, row: 0 }, 1)).toEqual({
      group: 2,
      row: 0,
    });
    expect(moveGroup(groups, { group: 0, row: 0 }, -1)).toEqual({
      group: 0,
      row: 0,
    });
  });

  it("names the selected terminal", () => {
    expect(
      selectedTerminal(groups, { group: 1, row: 1 })?.cockpitTerminalId,
    ).toBe("a2");
    expect(selectedTerminal([], { group: 0, row: 0 })).toBeNull();
    expect(selectedTerminal(groups, { group: 1, row: 2 })).toBeNull();
  });

  it("knows the row that opens a new terminal, which is the only row when no terminal is open", () => {
    expect(isNewTerminalRow(groups, { group: 1, row: 1 })).toBe(false);
    expect(isNewTerminalRow(groups, { group: 1, row: 2 })).toBe(true);
    expect(isNewTerminalRow([], { group: 0, row: 0 })).toBe(true);
  });

  it("stays inside the columns when they shrink", () => {
    expect(clampSelection(groups, { group: 9, row: 9 })).toEqual({
      group: 2,
      row: 1,
    });
    expect(clampSelection([], { group: 3, row: 2 })).toEqual({
      group: 0,
      row: 0,
    });
  });
});

describe("the org a new terminal opens in", () => {
  const groups = pickerGroups(
    [terminal("a1", "acme"), terminal("b1", "beta"), terminal("b2", "beta")],
    ["acme", "beta"],
    ["b2", "a1"],
  );

  it("is the shown org column's org", () => {
    expect(newTerminalOrg(groups, { group: 1, row: 1 }, ["acme", "beta"])).toBe(
      "acme",
    );
  });

  it("in the recommended column, is the selected recommendation's org, or the first one's on the new row", () => {
    const orgs = ["acme", "beta"];
    expect(newTerminalOrg(groups, { group: 0, row: 1 }, orgs)).toBe("acme");
    expect(newTerminalOrg(groups, { group: 0, row: 2 }, orgs)).toBe("beta");
  });

  it("is the first org when no terminal is open", () => {
    expect(newTerminalOrg([], { group: 0, row: 0 }, ["acme"])).toBe("acme");
    expect(newTerminalOrg([], { group: 0, row: 0 }, [])).toBeNull();
  });
});

describe("keeping the choice when the columns change", () => {
  const before = pickerGroups(
    [
      terminal("a1", "acme"),
      terminal("b1", "beta"),
      terminal("c1", "gamma"),
      terminal("c2", "gamma"),
    ],
    ["acme", "beta", "gamma"],
    [],
  );

  it("follows the chosen terminal when a column before it goes away", () => {
    const choice = choiceAt(before, { group: 2, row: 1 });
    const after = pickerGroups(
      [
        terminal("a1", "acme"),
        terminal("c1", "gamma"),
        terminal("c2", "gamma"),
      ],
      ["acme", "beta", "gamma"],
      [],
    );
    expect(
      selectedTerminal(after, locateChoice(after, choice))?.cockpitTerminalId,
    ).toBe("c2");
  });

  it("follows the chosen terminal when a row before it goes away", () => {
    const choice = choiceAt(before, { group: 2, row: 1 });
    const after = pickerGroups(
      [terminal("a1", "acme"), terminal("b1", "beta"), terminal("c2", "gamma")],
      ["acme", "beta", "gamma"],
      [],
    );
    expect(
      selectedTerminal(after, locateChoice(after, choice))?.cockpitTerminalId,
    ).toBe("c2");
  });

  it("falls back to the top of the column when the chosen terminal is gone, and to the first column when its column is", () => {
    const choice = choiceAt(before, { group: 2, row: 1 });
    const withoutC2 = pickerGroups(
      [terminal("a1", "acme"), terminal("c1", "gamma")],
      ["acme", "gamma"],
      [],
    );
    expect(locateChoice(withoutC2, choice)).toEqual({ group: 1, row: 0 });
    const withoutGamma = pickerGroups([terminal("a1", "acme")], ["acme"], []);
    expect(locateChoice(withoutGamma, choice)).toEqual({ group: 0, row: 0 });
  });

  it("stays on the row that opens a new terminal when terminals come and go above it", () => {
    const choice = choiceAt(before, { group: 2, row: 2 });
    expect(choice?.cockpitTerminalId).toBeNull();
    const after = pickerGroups(
      [terminal("a1", "acme"), terminal("c1", "gamma")],
      ["acme", "gamma"],
      [],
    );
    expect(isNewTerminalRow(after, locateChoice(after, choice))).toBe(true);
    expect(locateChoice(after, choice).group).toBe(1);
  });

  it("starts at the first terminal before anything is chosen", () => {
    expect(locateChoice(before, null)).toEqual({ group: 0, row: 0 });
    expect(choiceAt([], { group: 0, row: 0 })).toBeNull();
  });
});
