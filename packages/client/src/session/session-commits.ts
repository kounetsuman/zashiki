import type { SessionCommit } from "@zashiki/shared";

export interface CommitGroups {
  notPushed: SessionCommit[];
  pushed: SessionCommit[];
}

/** Split into not pushed and pushed, each newest first (the server lists them in the order made). */
export function commitGroups(commits: readonly SessionCommit[]): CommitGroups {
  const newestFirst = [...commits].reverse();
  return {
    notPushed: newestFirst.filter((commit) => !commit.pushed),
    pushed: newestFirst.filter((commit) => commit.pushed),
  };
}

export function hasUnpushedCommit(commits: readonly SessionCommit[]): boolean {
  return commits.some((commit) => !commit.pushed);
}

/** The branch the most recent commit was made on, when it is known. */
export function latestCommitBranch(
  commits: readonly SessionCommit[],
): string | undefined {
  return commits.at(-1)?.branch;
}

/** The name the Viewer tab shows; the same commit reopens in the same tab. */
export function commitPatchFileName(commit: SessionCommit): string {
  return `${commit.shortSha}.patch`;
}
