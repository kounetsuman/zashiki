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

describe("createCockpitTerminalsApi.subagentStats", () => {
  it("GETs one subagent's events with the token header", async () => {
    const event = { at: 2, kind: "read", text: "src/a.ts" };
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ events: [event] })),
    );
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as unknown as typeof fetch,
    );
    expect(await api.subagentStats("@1", "a1_b-2")).toEqual([event]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      "http://host/api/cockpit-terminals/subagent-stats?id=%401&agentId=a1_b-2",
    );
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });

  it("rejects on a non-ok response", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 400 }));
    const api = createCockpitTerminalsApi("http://host", "t", fetchFn as never);
    await expect(api.subagentStats("@1", "a")).rejects.toThrow("HTTP 400");
  });
});

describe("createCockpitTerminalsApi.search", () => {
  it("GETs the hits of a query with the token header", async () => {
    const terminals = [
      {
        cockpitTerminalId: "@1",
        hits: [{ position: 3, event: { at: 2, kind: "prompt", text: "a b" } }],
      },
    ];
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ terminals })),
    );
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as unknown as typeof fetch,
    );
    expect(await api.search("a b&c")).toEqual(terminals);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://host/api/cockpit-terminals/search?q=a+b%26c");
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });

  it("rejects on a non-ok response", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 503 }));
    const api = createCockpitTerminalsApi("http://host", "t", fetchFn as never);
    await expect(api.search("ab")).rejects.toThrow("HTTP 503");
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

describe("createCockpitTerminalsApi.images", () => {
  it("GETs the terminal's images with the token header", async () => {
    const image = {
      key: "u1:0",
      tab: "pasted",
      pasteNumber: 1,
      source: "user",
      mediaType: "image/png",
      byteLength: 8,
    };
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ images: [image] })),
    );
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as never,
    );
    expect(await api.images("@1")).toEqual([image]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://host/api/cockpit-terminals/images?id=%401");
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });

  it("fetches one image's bytes from its URL", async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { "content-type": "image/png" },
        }),
    );
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as never,
    );
    const blob = await api.image("@1", "u1:0");
    expect(blob.type).toBe("image/png");
    expect(blob.size).toBe(3);
    expect((fetchFn.mock.calls[0] as unknown[])[0]).toBe(
      api.imageUrl("@1", "u1:0"),
    );
  });

  it("rejects an image the server no longer has", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 404 }));
    const api = createCockpitTerminalsApi("http://host", "t", fetchFn as never);
    await expect(api.image("@1", "u1:0")).rejects.toThrow("HTTP 404");
  });
});

describe("createCockpitTerminalsApi.pastedTexts", () => {
  it("GETs the terminal's pasted texts with the token header", async () => {
    const pasted = {
      key: "1797570675021:2",
      pasteNumber: 2,
      lineCount: 33,
      preview: ["first", "second"],
      timestamp: 1797570675021,
    };
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ pastedTexts: [pasted] })),
    );
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as never,
    );
    expect(await api.pastedTexts("@1")).toEqual([pasted]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://host/api/cockpit-terminals/pasted-texts?id=%401");
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });

  it("GETs one paste's full text with the token header", async () => {
    const fetchFn = vi.fn(async () => new Response("first\nsecond"));
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as never,
    );
    expect(await api.pastedText("@1", "1797570675021:2")).toBe("first\nsecond");
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      "http://host/api/cockpit-terminals/pasted-text?id=%401&key=1797570675021%3A2",
    );
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });

  it("rejects a paste the server no longer has", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 404 }));
    const api = createCockpitTerminalsApi("http://host", "t", fetchFn as never);
    await expect(api.pastedText("@1", "1:1")).rejects.toThrow("HTTP 404");
  });
});

describe("createCockpitTerminalsApi.tasks", () => {
  it("GETs the terminal's task list with the token header", async () => {
    const task = {
      id: "1",
      subject: "Run the tests",
      activeForm: "Running the tests",
      status: "in_progress",
    };
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ tasks: [task] })),
    );
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as never,
    );
    expect(await api.tasks("@1")).toEqual([task]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://host/api/cockpit-terminals/tasks?id=%401");
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });
});

describe("createCockpitTerminalsApi.commits", () => {
  const body = {
    commits: [
      {
        sha: "1a2b3c4d",
        shortSha: "1a2b3c4",
        subject: "Add a button",
        branch: "main",
        timestamp: 1,
        added: 2,
        removed: 1,
        pushed: false,
        merge: false,
      },
    ],
    pullRequest: { number: 7, url: "https://github.com/o/r/pull/7" },
  };

  it("GETs the terminal's commits with the token header", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(body)));
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as never,
    );
    expect(await api.commits("@1")).toEqual(body);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://host/api/cockpit-terminals/commits?id=%401");
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });

  it("asks for the pull request's title only when details are wanted", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(body)));
    const api = createCockpitTerminalsApi("http://host", "t", fetchFn as never);
    await api.commits("@1", undefined, { details: true });
    const [url] = fetchFn.mock.calls[0] as unknown as [string];
    expect(url).toBe(
      "http://host/api/cockpit-terminals/commits?id=%401&details=1",
    );
  });
});

describe("createCockpitTerminalsApi.commitPatch", () => {
  it("GETs one listed commit's patch as text", async () => {
    const fetchFn = vi.fn(async () => new Response("diff --git a/x b/x"));
    const api = createCockpitTerminalsApi(
      "http://host",
      "tok",
      fetchFn as never,
    );
    expect(await api.commitPatch("@1", "1a2b3c4d")).toBe("diff --git a/x b/x");
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      "http://host/api/cockpit-terminals/commit-patch?id=%401&sha=1a2b3c4d",
    );
    expect(init.headers).toEqual({ "x-zashiki-token": "tok" });
  });

  it("rejects a commit the server does not list", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 404 }));
    const api = createCockpitTerminalsApi("http://host", "t", fetchFn as never);
    await expect(api.commitPatch("@1", "1a2b3c4d")).rejects.toThrow("HTTP 404");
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
      kind: "shell",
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
