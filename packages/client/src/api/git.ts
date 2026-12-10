import { type GitDiffResponse, parseGitDiffResponse } from "@zashiki/shared";

import { authHeaders } from "../lib/token.js";

/** The REST the diff view calls. Tests inject a fake. */
export interface GitApi {
  /** Opens the file in the configured external editor. */
  open(repoPath: string, file: string): Promise<void>;
  /** The old/new versions of a file (signal allows timeout/abort), for the diff view. */
  diff(
    repoPath: string,
    file: string,
    staged: boolean,
    untracked: boolean,
    signal?: AbortSignal,
  ): Promise<GitDiffResponse>;
}

async function errorOf(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (typeof body.error === "string") return body.error;
  } catch {
    // If not JSON, just the status
  }
  return `HTTP ${res.status}`;
}

export function createGitApi(
  base: string,
  token: string,
  fetchFn: typeof fetch = fetch,
): GitApi {
  const post = async (path: string, body: unknown): Promise<void> => {
    const res = await fetchFn(`${base}${path}`, {
      method: "POST",
      headers: { ...authHeaders(token), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${path}: ${await errorOf(res)}`);
  };
  return {
    open: (repoPath, file) => post("/api/git/open", { repoPath, file }),
    async diff(repoPath, file, staged, untracked, signal) {
      const res = await fetchFn(`${base}/api/git/diff`, {
        method: "POST",
        headers: { ...authHeaders(token), "content-type": "application/json" },
        body: JSON.stringify({ repoPath, file, staged, untracked }),
        signal,
      });
      if (!res.ok) throw new Error(`/api/git/diff: ${await errorOf(res)}`);
      return parseGitDiffResponse(await res.json());
    },
  };
}
