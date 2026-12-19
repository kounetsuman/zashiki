import {
  type PreparedDrop,
  photosPrepareDroppedResponseSchema,
  photosPrepareResponseSchema,
} from "@zashiki/shared";
import { authHeaders } from "../lib/token.js";

/** The photo shelf's server side: thumbnails, and the paths to paste for chosen images and dropped files. */
export interface PhotosApi {
  thumbnailUrl(name: string, arrivedMs: number): string;
  /** The paths to paste for `names`, in the same order (HEIC/HEIF converted to JPEG). */
  prepare(names: readonly string[]): Promise<string[]>;
  /**
   * The paths to paste for items dropped on a terminal, in the same order (HEIC/HEIF converted to
   * JPEG), and how many were left out for not being files.
   */
  prepareDropped(paths: readonly string[]): Promise<PreparedDrop>;
}

export function createPhotosApi(
  base: string,
  token: string,
  fetchFn: typeof fetch = fetch,
): PhotosApi {
  const origin = new URL(base).origin;
  const post = async (route: string, body: object): Promise<unknown> => {
    const res = await fetchFn(`${base}/api/photos/${route}`, {
      method: "POST",
      headers: {
        ...authHeaders(token),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`photos ${route} failed: ${res.status}`);
    return res.json();
  };
  return {
    thumbnailUrl(name, arrivedMs) {
      const q = new URLSearchParams({ name, v: String(arrivedMs), token });
      return `${origin}/api/photos/thumbnail?${q.toString()}`;
    },
    prepare(names) {
      return post("prepare", { names }).then(
        (json) => photosPrepareResponseSchema.parse(json).paths,
      );
    },
    prepareDropped(paths) {
      return post("prepare-dropped", { paths }).then((json) =>
        photosPrepareDroppedResponseSchema.parse(json),
      );
    },
  };
}
