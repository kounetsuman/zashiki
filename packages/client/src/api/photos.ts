import { photosPrepareResponseSchema } from "@zashiki/shared";
import { authHeaders } from "../lib/token.js";

/** The photo shelf's server side: thumbnails, and the paths to paste for the chosen images. */
export interface PhotosApi {
  thumbnailUrl(name: string, arrivedMs: number): string;
  /** The paths to paste for `names`, in the same order (HEIC/HEIF converted to JPEG). */
  prepare(names: readonly string[]): Promise<string[]>;
}

export function createPhotosApi(
  base: string,
  token: string,
  fetchFn: typeof fetch = fetch,
): PhotosApi {
  const origin = new URL(base).origin;
  return {
    thumbnailUrl(name, arrivedMs) {
      const q = new URLSearchParams({ name, v: String(arrivedMs), token });
      return `${origin}/api/photos/thumbnail?${q.toString()}`;
    },
    async prepare(names) {
      const res = await fetchFn(`${base}/api/photos/prepare`, {
        method: "POST",
        headers: {
          ...authHeaders(token),
          "content-type": "application/json",
        },
        body: JSON.stringify({ names }),
      });
      if (!res.ok) throw new Error(`photos prepare failed: ${res.status}`);
      return photosPrepareResponseSchema.parse(await res.json()).paths;
    },
  };
}
