import { z } from "zod";

/**
 * Whether a path is safe as a repo-relative path (a pure function guarding
 * against path traversal). Rejects absolute paths, `..`/`.` segments, empty
 * segments, and NUL. Allows a single trailing slash for untracked
 * directories (`dir/`).
 */
export function isSafeRepoRelativePath(file: string): boolean {
  if (file.length === 0) return false;
  if (file.includes("\0")) return false;
  if (file.startsWith("/")) return false;
  if (/^[A-Za-z]:[\\/]/.test(file)) return false;
  const trimmed = file.endsWith("/") ? file.slice(0, -1) : file;
  if (trimmed.length === 0) return false;
  return trimmed
    .split("/")
    .every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

// ---- REST types ----

export const gitFileRequestSchema = z.object({
  repoPath: z.string().min(1),
  file: z.string().min(1),
});

export type GitFileRequest = z.infer<typeof gitFileRequestSchema>;

export const gitDiffRequestSchema = z.object({
  repoPath: z.string().min(1),
  file: z.string().min(1),
  /** Diff the index against HEAD (the staged side) rather than the worktree against the index. */
  staged: z.boolean().optional(),
  /** Compare an empty tree against the worktree file (an untracked `??` entry). */
  untracked: z.boolean().optional(),
});

export type GitDiffRequest = z.infer<typeof gitDiffRequestSchema>;

/**
 * The two file versions to diff, rendered client-side by CodeMirror's merge view.
 * `oldText`/`newText` are empty when `binary` or `tooLarge` (both decided server-side before either
 * body is read, so a giant file is refused without being materialized).
 */
export const gitDiffResponseSchema = z.object({
  oldText: z.string(),
  newText: z.string(),
  binary: z.boolean(),
  tooLarge: z.boolean(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
});

export type GitDiffResponse = z.infer<typeof gitDiffResponseSchema>;

export function parseGitDiffResponse(data: unknown): GitDiffResponse {
  return gitDiffResponseSchema.parse(data);
}
