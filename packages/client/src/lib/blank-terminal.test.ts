import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BLANK_CHECK_MS,
  BlankTerminalWatch,
  isBlank,
  seenChars,
} from "./blank-terminal.js";

describe("seenChars", () => {
  it("counts what shows, leaving out control sequences and blanks", () => {
    expect(seenChars("\x1b[2J\x1b[1;1H\x1b]0;title\x07  \r\n\x1b(B\x1b7")).toBe(
      0,
    );
    expect(seenChars("\x1b[31mhi\x1b[0m there")).toBe(7);
  });
});

describe("isBlank", () => {
  const bufferOf = (lines: string[]) => ({
    length: lines.length,
    getLine: (y: number) =>
      ({ translateToString: () => lines[y] ?? "" }) as never,
  });

  it("tells a buffer holding nothing from one holding something", () => {
    expect(isBlank(bufferOf(["", "  "]))).toBe(true);
    expect(isBlank(bufferOf(["", "$"]))).toBe(false);
  });
});

describe("BlankTerminalWatch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const watch = (blank: boolean | null) => {
    const state = { blank };
    const found = vi.fn();
    const watched = new BlankTerminalWatch({
      isBlank: () => state.blank,
      found,
    });
    const wait = () => vi.advanceTimersByTime(BLANK_CHECK_MS);
    return { state, found, watched, wait };
  };

  it("reports a terminal left blank, once until it is rebuilt", () => {
    const { found, watched, wait } = watch(true);
    watched.received("hello");
    wait();
    watched.received("more");
    wait();
    expect(found.mock.calls).toEqual([[5]]);
    watched.rebuilt();
    watched.received("again");
    wait();
    expect(found).toHaveBeenCalledTimes(2);
  });

  it("says nothing of a terminal that shows its output, or was written nothing to show", () => {
    const shown = watch(false);
    shown.watched.received("hello");
    shown.wait();
    expect(shown.found).not.toHaveBeenCalled();

    const unwritten = watch(true);
    unwritten.watched.received("\x1b[2J");
    unwritten.wait();
    expect(unwritten.found).not.toHaveBeenCalled();
  });

  it("does not look at a screen already cleared on purpose", () => {
    const { found, watched, wait, state } = watch(false);
    watched.received("hello");
    wait();
    state.blank = true;
    watched.received("\x1b[2J\x1b[3J");
    watched.received("x");
    wait();
    expect(found).not.toHaveBeenCalled();
  });

  it("looks once a terminal written out of sight comes into view, with nothing more written", () => {
    const { found, watched, wait, state } = watch(null);
    watched.received("hello");
    wait();
    expect(found).not.toHaveBeenCalled();
    state.blank = true;
    watched.seen();
    wait();
    expect(found).toHaveBeenCalledWith(5);
  });

  it("gives a terminal switched to its own two seconds", () => {
    const { found, watched, wait, state } = watch(false);
    watched.received("hello");
    vi.advanceTimersByTime(BLANK_CHECK_MS - 100);
    watched.rebuilt();
    watched.received("other");
    state.blank = true;
    vi.advanceTimersByTime(100);
    expect(found).not.toHaveBeenCalled();
    wait();
    expect(found).toHaveBeenCalledWith(5);
  });

  it("looks no more once disposed", () => {
    const { found, watched, wait } = watch(true);
    watched.received("hello");
    watched.dispose();
    wait();
    expect(found).not.toHaveBeenCalled();
  });
});
