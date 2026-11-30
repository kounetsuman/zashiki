import { describe, expect, it, vi } from "vitest";

import { createClipboardApi } from "./clipboard.js";

describe("createClipboardApi.readImage", () => {
  it("GETs /api/clipboard/image with the token header and returns the image", async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(new Uint8Array([137, 80]), {
          headers: { "content-type": "image/png" },
        }),
    );
    const api = createClipboardApi("http://host", "tok", fetchFn as never);
    const blob = await api.readImage();
    expect(blob?.size).toBe(2);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://host/api/clipboard/image");
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });

  it("returns null when the clipboard holds no image, on an error, or offline", async () => {
    const empty = createClipboardApi(
      "http://host",
      "t",
      vi.fn(async () => new Response(null, { status: 204 })) as never,
    );
    expect(await empty.readImage()).toBeNull();
    const refused = createClipboardApi(
      "http://host",
      "t",
      vi.fn(async () => new Response("{}", { status: 401 })) as never,
    );
    expect(await refused.readImage()).toBeNull();
    const offline = createClipboardApi(
      "http://host",
      "t",
      vi.fn(async () => {
        throw new TypeError("network");
      }) as never,
    );
    expect(await offline.readImage()).toBeNull();
  });
});
