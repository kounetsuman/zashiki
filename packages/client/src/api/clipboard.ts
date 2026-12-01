import { authHeaders } from "../lib/token.js";

/** Reads the image on the server machine's clipboard, the one Claude Code pastes on Ctrl+V or Cmd+V. */
export interface ClipboardApi {
  readImage(): Promise<Blob | null>;
}

export function createClipboardApi(
  base: string,
  token: string,
  fetchFn: typeof fetch = fetch,
): ClipboardApi {
  return {
    async readImage() {
      try {
        const res = await fetchFn(`${base}/api/clipboard/image`, {
          headers: authHeaders(token),
        });
        if (res.status !== 200) return null;
        return await res.blob();
      } catch {
        return null;
      }
    },
  };
}
