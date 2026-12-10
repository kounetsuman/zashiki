import { fsRenameResponseSchema } from "@zashiki/shared";

import { authHeaders } from "../lib/token.js";

/** The REST the viewer tab context menu calls. Tests inject a fake. */
export interface FsApi {
  /** Shows a repo entry in the OS file manager (best-effort). */
  reveal(repoPath: string, path: string): Promise<void>;
  /** Renames an entry within its parent directory; resolves to its new repo-relative path. */
  rename(repoPath: string, path: string, newName: string): Promise<string>;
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

export function createFsApi(
  base: string,
  token: string,
  fetchFn: typeof fetch = fetch,
): FsApi {
  const post = async (path: string, body: unknown): Promise<Response> => {
    const res = await fetchFn(`${base}${path}`, {
      method: "POST",
      headers: { ...authHeaders(token), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${path}: ${await errorOf(res)}`);
    return res;
  };
  return {
    async reveal(repoPath, path) {
      await post("/api/fs/reveal", { repoPath, path });
    },
    async rename(repoPath, path, newName) {
      const res = await post("/api/fs/rename", { repoPath, path, newName });
      return fsRenameResponseSchema.parse(await res.json()).newPath;
    },
  };
}
