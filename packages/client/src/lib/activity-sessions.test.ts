import {
  type CockpitTerminalInfo,
  errorNotification,
  notifyNotification,
} from "@zashiki/shared";
import { describe, expect, it } from "vitest";
import { nameActivitySessions } from "./activity-sessions.js";

const ID = "11111111-1111-4111-8111-111111111111";
const terminal = {
  cockpitTerminalId: ID,
  name: "api",
  title: "Live title",
} as CockpitTerminalInfo;
const renamed = { [ID]: { title: "My title", name: "api" } };
const recorded = notifyNotification("a", "done", ID, "api", 1, "Then title");
const untitled = notifyNotification("b", "done", ID, "api", 1);

const bodyOf = (...args: Parameters<typeof nameActivitySessions>) =>
  nameActivitySessions(...args)[0]?.body;

describe("nameActivitySessions", () => {
  it("prefers the user's title, then the recorded one, then the live one", () => {
    expect(bodyOf([recorded], [terminal], renamed)).toBe("My title");
    expect(bodyOf([recorded], [terminal], {})).toBe("Then title");
    expect(bodyOf([untitled], [terminal], {})).toBe("Live title");
  });

  it("keeps the recorded title once the terminal is closed", () => {
    expect(bodyOf([recorded], [], {})).toBe("Then title");
  });

  it("keeps the user's title once the terminal is closed", () => {
    expect(bodyOf([recorded], [], renamed)).toBe("My title");
  });

  it("puts the name before an error message instead of replacing it", () => {
    const error = {
      ...errorNotification("e", "internal", "boom", 1),
      cockpitTerminalId: ID,
      sessionTitle: "Then title",
    };
    expect(bodyOf([error], [], {})).toBe("Then title: boom");
  });
});
