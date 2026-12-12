import { describe, expect, it, vi } from "vitest";

import { createCockpitTerminalsApi } from "./cockpit-terminals.js";

describe("createCockpitTerminalsApi.links", () => {
  it("GETs the terminal's links with the token header", async () => {
    const link = {
      url: "https://example.com/",
      tab: "conversation",
      kind: "other",
      source: "user",
    };
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ links: [link] })),
    );
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as unknown as typeof fetch,
    );
    expect(await api.links("@1")).toEqual([link]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://host/api/cockpit-terminals/links?id=%401");
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });

  it("asks for GitHub details only when told to", async () => {
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ links: [] })),
    );
    const api = createCockpitTerminalsApi("http://host", "t", fetchFn as never);
    await api.links("@1", undefined, { details: true });
    await api.links("@1", undefined, { details: false });
    const urls = fetchFn.mock.calls.map((call) => (call as unknown[])[0]);
    expect(urls).toEqual([
      "http://host/api/cockpit-terminals/links?id=%401&details=1",
      "http://host/api/cockpit-terminals/links?id=%401",
    ]);
  });

  it("rejects on a non-ok response", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 404 }));
    const api = createCockpitTerminalsApi("http://host", "t", fetchFn as never);
    await expect(api.links("@1")).rejects.toThrow("HTTP 404");
  });
});

describe("createCockpitTerminalsApi.history", () => {
  it("GETs a page of the conversation with the token header", async () => {
    const body = { items: [{ kind: "prompt", text: "go" }], nextBefore: 3 };
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(body)));
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as unknown as typeof fetch,
    );
    expect(await api.history("@1", { before: 53, limit: 50 })).toEqual(body);
    await api.history("@1", {});
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      "http://host/api/cockpit-terminals/history?id=%401&before=53&limit=50",
    );
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
    expect((fetchFn.mock.calls[1] as unknown[])[0]).toBe(
      "http://host/api/cockpit-terminals/history?id=%401",
    );
  });
});

describe("createCockpitTerminalsApi.stats", () => {
  it("GETs the terminal's session events with the token header", async () => {
    const event = { at: 1, kind: "prompt", text: "go" };
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ events: [event] })),
    );
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as unknown as typeof fetch,
    );
    expect(await api.stats("@1")).toEqual([event]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://host/api/cockpit-terminals/stats?id=%401");
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });

  it("rejects on a non-ok response", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 503 }));
    const api = createCockpitTerminalsApi("http://host", "t", fetchFn as never);
    await expect(api.stats("@1")).rejects.toThrow("HTTP 503");
  });
});

describe("createCockpitTerminalsApi.faviconUrl", () => {
  it("points an image at a cached favicon, with the token in the query", () => {
    const api = createCockpitTerminalsApi("http://host", "tok", vi.fn());
    expect(api.faviconUrl("https://example.com")).toBe(
      "http://host/api/session-links/favicon?origin=https%3A%2F%2Fexample.com&token=tok",
    );
  });
});

describe("createCockpitTerminalsApi.photoUrl", () => {
  it("points an image at a waiting phone photo, with the token in the query", () => {
    const api = createCockpitTerminalsApi("http://host", "tok", vi.fn());
    expect(api.photoUrl("d-1", 2)).toBe(
      "http://host/api/photos/image?delivery=d-1&index=2&token=tok",
    );
  });
});

describe("createCockpitTerminalsApi.backgroundTasks", () => {
  it("GETs every terminal's background tasks with the token header", async () => {
    const task = {
      cockpitTerminalId: "@1",
      org: "o",
      repo: "r",
      cwd: "/w/r",
      sid: "s1",
      taskId: "b1",
      description: "Run CI",
      command: "make ci",
      phase: "running",
      lastLineRepeats: 0,
    };
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ tasks: [task] })),
    );
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as never,
    );
    expect(await api.backgroundTasks()).toEqual([task]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://host/api/background-tasks");
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });
});
