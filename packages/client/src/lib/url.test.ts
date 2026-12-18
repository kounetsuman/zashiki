import { describe, expect, it } from "vitest";

import {
  controlWsUrl,
  mediaUrl,
  sessionImageUrl,
  sessionLinkFaviconUrl,
  termWsUrl,
  wsUrl,
} from "./url.js";

describe("wsUrl", () => {
  it("converts an http origin to ws and appends the token as a query", () => {
    expect(wsUrl("http://127.0.0.1:8790", "/ws/control", "tok")).toBe(
      "ws://127.0.0.1:8790/ws/control?token=tok",
    );
  });
  it("https becomes wss", () => {
    expect(wsUrl("https://localhost:8790", "/ws/control", "tok")).toBe(
      "wss://localhost:8790/ws/control?token=tok",
    );
  });
  it("the token is URL-encoded", () => {
    expect(wsUrl("http://localhost:1", "/p", "a/b c")).toBe(
      "ws://localhost:1/p?token=a%2Fb%20c",
    );
  });
});

describe("control/term URL", () => {
  it("builds the control and term paths", () => {
    expect(controlWsUrl("http://127.0.0.1:8790", "tok")).toBe(
      "ws://127.0.0.1:8790/ws/control?token=tok",
    );
    expect(termWsUrl("http://127.0.0.1:8790", "abc-1", "tok")).toBe(
      "ws://127.0.0.1:8790/ws/term/abc-1?token=tok",
    );
  });
});

describe("mediaUrl", () => {
  it("builds an /api/media URL with repoPath, file and token query", () => {
    expect(
      mediaUrl("http://127.0.0.1:8790", "/repo/a", "img/logo.png", "tok"),
    ).toBe(
      "http://127.0.0.1:8790/api/media?repoPath=%2Frepo%2Fa&file=img%2Flogo.png&token=tok",
    );
  });
});

describe("sessionLinkFaviconUrl", () => {
  it("builds a favicon URL with the origin and token query", () => {
    expect(
      sessionLinkFaviconUrl(
        "http://127.0.0.1:8790",
        "https://www.example.com",
        "tok",
      ),
    ).toBe(
      "http://127.0.0.1:8790/api/session-links/favicon?origin=https%3A%2F%2Fwww.example.com&token=tok",
    );
  });
});

describe("sessionImageUrl", () => {
  it("builds an image URL with the terminal, key and token query", () => {
    expect(sessionImageUrl("http://127.0.0.1:8790", "@1", "u1:0", "tok")).toBe(
      "http://127.0.0.1:8790/api/cockpit-terminals/image?id=%401&key=u1%3A0&token=tok",
    );
  });
});
