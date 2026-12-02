// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import {
  attachImeInputLog,
  IME_INPUT_LOG_STORAGE_KEY,
  IME_INPUT_LOG_VALUE_TAIL,
  ImeInputLog,
  type ImeInputLogEntry,
  isImeInputLogEnabled,
} from "./ime-input-log.js";

const entry = (event: string): ImeInputLogEntry => ({
  at: "2026-12-02T00:00:00.000Z",
  event,
  valueLength: 0,
  valueTail: "",
  selectionStart: 0,
  selectionEnd: 0,
});

describe("ImeInputLog", () => {
  it("keeps entries in the order they were recorded", () => {
    const log = new ImeInputLog(3);
    log.record(entry("keydown"));
    log.record(entry("input"));
    expect(log.entries().map((e) => e.event)).toEqual(["keydown", "input"]);
  });

  it("drops the oldest entries beyond its capacity", () => {
    const log = new ImeInputLog(2);
    log.record(entry("a"));
    log.record(entry("b"));
    log.record(entry("c"));
    expect(log.entries().map((e) => e.event)).toEqual(["b", "c"]);
  });
});

describe("isImeInputLogEnabled", () => {
  it("is on only when the stored value is exactly on", () => {
    const store = (value: string | null) => ({ getItem: () => value });
    expect(isImeInputLogEnabled(store("on"))).toBe(true);
    expect(isImeInputLogEnabled(store("off"))).toBe(false);
    expect(isImeInputLogEnabled(store(null))).toBe(false);
    expect(isImeInputLogEnabled(null)).toBe(false);
  });

  it("is off when the storage cannot be read", () => {
    const throwing = {
      getItem: (): string | null => {
        throw new Error("blocked");
      },
    };
    expect(isImeInputLogEnabled(throwing)).toBe(false);
  });

  it("reads the documented storage key", () => {
    const seen: string[] = [];
    isImeInputLogEnabled({
      getItem: (key) => {
        seen.push(key);
        return null;
      },
    });
    expect(seen).toEqual([IME_INPUT_LOG_STORAGE_KEY]);
  });
});

describe("attachImeInputLog", () => {
  let root: HTMLDivElement;
  let textarea: HTMLTextAreaElement;
  let log: ImeInputLog;
  let enabled: boolean;
  const now = () => new Date("2026-12-02T05:42:52.000Z");

  beforeEach(() => {
    root = document.createElement("div");
    textarea = document.createElement("textarea");
    root.append(textarea);
    log = new ImeInputLog();
    enabled = true;
  });

  const attach = () =>
    attachImeInputLog(root, textarea, log, () => enabled, now);

  it("records a key with the textarea's contents at that moment", () => {
    attach();
    textarea.value = "マージはできたけど";
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", keyCode: 229 }),
    );
    expect(log.entries()).toEqual([
      {
        at: "2026-12-02T05:42:52.000Z",
        event: "keydown",
        key: "a",
        keyCode: 229,
        isComposing: false,
        valueLength: 9,
        valueTail: "マージはできたけど",
        selectionStart: 9,
        selectionEnd: 9,
      },
    ]);
  });

  it("records composition and input events with their data", () => {
    attach();
    textarea.dispatchEvent(
      new CompositionEvent("compositionend", { data: "できたけど" }),
    );
    textarea.dispatchEvent(
      new InputEvent("input", { inputType: "insertText", data: "a" }),
    );
    expect(
      log.entries().map(({ event, data, inputType }) => ({
        event,
        data,
        inputType,
      })),
    ).toEqual([
      { event: "compositionend", data: "できたけど", inputType: undefined },
      { event: "input", data: "a", inputType: "insertText" },
    ]);
  });

  it("records what the terminal sent", () => {
    const { recordSent } = attach();
    recordSent("できたけどappr");
    expect(log.entries()[0]).toMatchObject({
      event: "sent",
      data: "できたけどappr",
      dataLength: 9,
    });
  });

  it("keeps only the tail of a long send, with its full length", () => {
    const { recordSent } = attach();
    recordSent(`${"x".repeat(IME_INPUT_LOG_VALUE_TAIL)}tail`);
    const [recorded] = log.entries();
    expect(recorded?.dataLength).toBe(IME_INPUT_LOG_VALUE_TAIL + 4);
    expect(recorded?.data).toHaveLength(IME_INPUT_LOG_VALUE_TAIL);
    expect(recorded?.data?.endsWith("tail")).toBe(true);
  });

  it("records a key before what an earlier listener on the textarea sends for it", () => {
    let send = (_data: string): void => undefined;
    textarea.addEventListener("keydown", () => send("\r"), true);
    send = attach().recordSent;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(log.entries().map((e) => e.event)).toEqual(["keydown", "sent"]);
  });

  it("records keypress, which carries ordinary printable keys", () => {
    attach();
    textarea.dispatchEvent(new KeyboardEvent("keypress", { key: "a" }));
    expect(log.entries().map((e) => e.event)).toEqual(["keypress"]);
  });

  it("ignores events aimed at other elements under the same root", () => {
    attach();
    const other = document.createElement("input");
    root.append(other);
    other.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(log.entries()).toEqual([]);
  });

  it("keeps only the tail of a long textarea, with its full length", () => {
    attach();
    textarea.value = `${"あ".repeat(IME_INPUT_LOG_VALUE_TAIL)}tail`;
    textarea.dispatchEvent(new KeyboardEvent("keyup", { key: "l" }));
    const [recorded] = log.entries();
    expect(recorded?.valueLength).toBe(IME_INPUT_LOG_VALUE_TAIL + 4);
    expect(recorded?.valueTail).toHaveLength(IME_INPUT_LOG_VALUE_TAIL);
    expect(recorded?.valueTail.endsWith("tail")).toBe(true);
  });

  it("records nothing while switched off, and resumes once switched on", () => {
    const { recordSent } = attach();
    enabled = false;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    recordSent("a");
    expect(log.entries()).toEqual([]);
    enabled = true;
    recordSent("b");
    expect(log.entries()).toHaveLength(1);
  });

  it("stops recording once detached", () => {
    const { detach } = attach();
    detach();
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(log.entries()).toEqual([]);
  });
});
