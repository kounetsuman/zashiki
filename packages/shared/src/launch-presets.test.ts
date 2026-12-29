import { describe, expect, it } from "vitest";

import {
  launchPresetProblem,
  launchPresetsSchema,
  tidyLaunchPreset,
} from "./launch-presets.js";

describe("launchPresetProblem", () => {
  it("accepts a named preset whose options parse", () => {
    expect(
      launchPresetProblem({ name: "Chrome", args: `--chrome --name "a b"` }),
    ).toBeNull();
  });

  it("asks for a name when the name is blank", () => {
    expect(launchPresetProblem({ name: "  ", args: "--chrome" })).toEqual({
      kind: "no_name",
    });
  });

  it("asks for options when there are none", () => {
    expect(launchPresetProblem({ name: "Empty", args: "   " })).toEqual({
      kind: "no_args",
    });
  });

  it("gives the same problem the launch-options field gives", () => {
    expect(launchPresetProblem({ name: "Print", args: "-p hi" })).toEqual({
      kind: "args",
      problem: { kind: "unusable_in_terminal", arg: "-p" },
    });
    expect(launchPresetProblem({ name: "Quote", args: `--name "x` })).toEqual({
      kind: "args",
      problem: { kind: "unclosed_quote" },
    });
  });
});

describe("tidyLaunchPreset", () => {
  it("trims the name and the options text", () => {
    expect(
      tidyLaunchPreset({ name: " Fast ", args: " --model haiku " }),
    ).toEqual({ name: "Fast", args: "--model haiku" });
  });
});

describe("launchPresetsSchema", () => {
  it("reads a list of presets", () => {
    const presets = [{ name: "Chrome", args: "--chrome" }];
    expect(launchPresetsSchema.parse(presets)).toEqual(presets);
  });

  it("reads a missing or malformed list as none", () => {
    expect(launchPresetsSchema.parse(undefined)).toEqual([]);
    expect(launchPresetsSchema.parse("--chrome")).toEqual([]);
    expect(launchPresetsSchema.parse([{ name: 1, args: "--chrome" }])).toEqual(
      [],
    );
  });
});
