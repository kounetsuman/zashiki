import type { SessionCommit } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import {
  commitGroups,
  commitPatchFileName,
  hasUnpushedCommit,
  latestCommitBranch,
} from "./session-commits.js";

function commit(sha: string, pushed: boolean, branch?: string): SessionCommit {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    subject: sha,
    branch,
    timestamp: 0,
    added: 0,
    removed: 0,
    pushed,
    merge: false,
  };
}

const COMMITS = [
  commit("a000000000", true, "main"),
  commit("b000000000", false, "main"),
  commit("c000000000", true, "main"),
  commit("d000000000", false, "feature/x"),
];

describe("commitGroups", () => {
  it("splits not pushed from pushed, each newest first", () => {
    const groups = commitGroups(COMMITS);
    expect(groups.notPushed.map((c) => c.sha)).toEqual([
      "d000000000",
      "b000000000",
    ]);
    expect(groups.pushed.map((c) => c.sha)).toEqual([
      "c000000000",
      "a000000000",
    ]);
  });

  it("has two empty groups without commits", () => {
    expect(commitGroups([])).toEqual({ notPushed: [], pushed: [] });
  });
});

describe("hasUnpushedCommit", () => {
  it("is true while any commit is not pushed", () => {
    expect(hasUnpushedCommit(COMMITS)).toBe(true);
    expect(hasUnpushedCommit([commit("a000000000", true)])).toBe(false);
    expect(hasUnpushedCommit([])).toBe(false);
  });
});

describe("latestCommitBranch", () => {
  it("is the branch of the most recent commit", () => {
    expect(latestCommitBranch(COMMITS)).toBe("feature/x");
  });

  it("is unknown without commits or when the transcript did not record it", () => {
    expect(latestCommitBranch([])).toBeUndefined();
    expect(latestCommitBranch([commit("a000000000", true)])).toBeUndefined();
  });
});

describe("commitPatchFileName", () => {
  it("names the patch after the short sha", () => {
    expect(commitPatchFileName(commit("1a2b3c4d5e", false))).toBe(
      "1a2b3c4.patch",
    );
  });
});
