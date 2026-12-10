import { z } from "zod";

/**
 * REST types for directory listings and the reveal/rename entry operations.
 * Actual fs traversal lives on the server/infra (side-effecting) side; this
 * file contains only pure functions that never touch the fs.
 */

export const fsEntryKindSchema = z.enum(["dir", "file"]);
export type FsEntryKind = z.infer<typeof fsEntryKindSchema>;

export const fsEntrySchema = z.object({
  /** A single entry name within a directory (contains no path separators). */
  name: z.string().min(1),
  kind: fsEntryKindSchema,
});
export type FsEntry = z.infer<typeof fsEntrySchema>;

export const fsListResponseSchema = z.object({
  entries: z.array(fsEntrySchema),
  /** True when the listing was truncated past the limit (so the UI can show "partial only"). */
  truncated: z.boolean(),
});
export type FsListResponse = z.infer<typeof fsListResponseSchema>;

/**
 * Whether `name` is a single path segment safe to use as a rename target: non-empty,
 * not `.`/`..`, and free of path separators and control characters. The same rule is
 * enforced server-side; keeping the check pure lets the UI reject before the round trip.
 */
export function isSinglePathSegment(name: string): boolean {
  if (name === "" || name === "." || name === "..") return false;
  for (const ch of name) {
    if (ch === "/" || ch === "\\") return false;
    if ((ch.codePointAt(0) ?? 0) < 0x20) return false;
  }
  return true;
}

/** POST /api/fs/reveal — show a repo entry in the OS file manager. */
export const fsRevealRequestSchema = z.object({
  repoPath: z.string().min(1),
  /** Repo-relative path of the file or directory (never the repo root). */
  path: z.string().min(1),
});
export type FsRevealRequest = z.infer<typeof fsRevealRequestSchema>;

/** POST /api/fs/rename — rename an entry within its parent directory. */
export const fsRenameRequestSchema = z.object({
  repoPath: z.string().min(1),
  path: z.string().min(1),
  newName: z.string().refine(isSinglePathSegment, {
    message: "newName must be a single path segment",
  }),
});
export type FsRenameRequest = z.infer<typeof fsRenameRequestSchema>;

export const fsRenameResponseSchema = z.object({
  ok: z.literal(true),
  /** Repo-relative path after the rename (parent dir unchanged, name replaced). */
  newPath: z.string().min(1),
});
export type FsRenameResponse = z.infer<typeof fsRenameResponseSchema>;
