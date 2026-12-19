import { describe, expect, it, vi } from "vitest";
import { createPhotosApi } from "./photos.js";

describe("createPhotosApi", () => {
  it("builds a thumbnail URL with the name, arrival time, and token", () => {
    const api = createPhotosApi("http://127.0.0.1:8790", "t");
    const url = new URL(api.thumbnailUrl("IMG 1.HEIC", 42));
    expect(url.pathname).toBe("/api/photos/thumbnail");
    expect(url.searchParams.get("name")).toBe("IMG 1.HEIC");
    expect(url.searchParams.get("v")).toBe("42");
    expect(url.searchParams.get("token")).toBe("t");
  });

  it("posts the names and returns the paths", async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(JSON.stringify({ paths: ["/tmp/a.jpg"] }), {
          status: 200,
        }),
    );
    const api = createPhotosApi("http://127.0.0.1:8790", "t", fetchFn);
    await expect(api.prepare(["a.HEIC"])).resolves.toEqual(["/tmp/a.jpg"]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://127.0.0.1:8790/api/photos/prepare");
    expect(JSON.parse(String(init.body))).toEqual({ names: ["a.HEIC"] });
  });

  it("posts dropped paths to their own route and returns the paths", async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ paths: ["/tmp/a.jpg", "/in/b.pdf"], skipped: 1 }),
          {
            status: 200,
          },
        ),
    );
    const api = createPhotosApi("http://127.0.0.1:8790", "t", fetchFn);
    await expect(
      api.prepareDropped(["/in/a.HEIC", "/in/b.pdf"]),
    ).resolves.toEqual({ paths: ["/tmp/a.jpg", "/in/b.pdf"], skipped: 1 });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://127.0.0.1:8790/api/photos/prepare-dropped");
    expect(JSON.parse(String(init.body))).toEqual({
      paths: ["/in/a.HEIC", "/in/b.pdf"],
    });
  });

  it("rejects when the server refuses", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 404 }));
    const api = createPhotosApi("http://127.0.0.1:8790", "t", fetchFn);
    await expect(api.prepare(["../x.jpg"])).rejects.toThrow();
  });
});
