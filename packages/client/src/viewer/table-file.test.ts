import { describe, expect, it } from "vitest";

import { isTableFile, readTable } from "./table-file.js";

describe("isTableFile", () => {
  it("accepts delimited text and JSON Lines", () => {
    expect(isTableFile("a.csv")).toBe(true);
    expect(isTableFile("a.tsv")).toBe(true);
    expect(isTableFile("a.jsonl")).toBe(true);
    expect(isTableFile("a.ndjson")).toBe(true);
    expect(isTableFile("a.json")).toBe(false);
  });
});

describe("readTable", () => {
  it("reads each file by its own format", () => {
    expect(readTable("a.csv", "x,y\n1,2\n").header).toEqual(["x", "y"]);
    expect(readTable("a.jsonl", '{"x":1,"y":2}\n').header).toEqual(["x", "y"]);
  });
});
