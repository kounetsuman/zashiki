import { photosPrepareResponseSchema } from "@zashiki/shared";
import { authHeaders } from "../lib/token.js";

/** The photo shelf's server side: thumbnails, and the paths to paste for chosen images and dropped files. */
export interface PhotosApi {
  thumbnailUrl(name: string, arrivedMs: number): string;
  /** The paths to paste for `names`, in the same order (HEIC/HEIF converted to JPEG). */
  prepare(names: readonly string[]): Promise<string[]>;
  /** The paths to paste for files dropped on a terminal, in the same order (HEIC/HEIF converted to JPEG). */
  prepareDropped(paths: readonly string[]): Promise<string[]>;
}

export function createPhotosApi(
  base: string,
  token: string,
  fetchFn: typeof fetch = fetch,
): PhotosApi {
  const origin = new URL(base).origin;
  const postForPaths = async (
    route: string,
    body: object,
  ): Promise<string[]> => {
    const res = await fetchFn(`${base}/api/photos/${route}`, {
      method: "POST",
      headers: {
        ...authHeaders(token),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`photos ${route} failed: ${res.status}`);
    return photosPrepareResponseSchema.parse(await res.json()).paths;
  };
  return {
    thumbnailUrl(name, arrivedMs) {
      const q = new URLSearchParams({ name, v: String(arrivedMs), token });
      return `${origin}/api/photos/thumbnail?${q.toString()}`;
    },
    prepare(names) {
      return postForPaths("prepare", { names });
    },
    prepareDropped(paths) {
      return postForPaths("prepare-dropped", { paths });
    },
  };
}
