import { describe, expect, it } from "vitest";
import {
  mergeToastStack,
  settleToastStack,
  type ToastSlot,
} from "./toast-motion.js";

const keyOf = (s: string): string => s;
const slot = (
  key: string,
  motion?: ToastSlot<string>["motion"],
): ToastSlot<string> => ({ key, item: key, motion });

describe("mergeToastStack", () => {
  it("marks toasts that were not shown before as entering", () => {
    expect(mergeToastStack([slot("a")], ["b", "a"], keyOf)).toEqual([
      slot("b", "entering"),
      slot("a"),
    ]);
  });

  it("keeps a toast that left in its place as exiting", () => {
    expect(
      mergeToastStack([slot("a"), slot("b"), slot("c")], ["a", "c"], keyOf),
    ).toEqual([slot("a"), slot("b", "exiting"), slot("c")]);
  });

  it("keeps a leaving first toast at the top", () => {
    expect(mergeToastStack([slot("a"), slot("b")], ["b"], keyOf)).toEqual([
      slot("a", "exiting"),
      slot("b"),
    ]);
  });

  it("brings an exiting toast back as entering when it is shown again", () => {
    expect(mergeToastStack([slot("a", "exiting")], ["a"], keyOf)).toEqual([
      slot("a", "entering"),
    ]);
  });

  it("keeps a still-entering toast entering", () => {
    expect(mergeToastStack([slot("a", "entering")], ["a"], keyOf)).toEqual([
      slot("a", "entering"),
    ]);
  });

  it("takes the latest item for a toast that stays", () => {
    const before = [{ key: "a", item: { id: "a", kind: "waiting" } }];
    const latest = { id: "a", kind: "done" };
    expect(mergeToastStack(before, [latest], (t) => t.id)[0]?.item).toBe(
      latest,
    );
  });

  it("returns the same array when nothing changed", () => {
    const stack = [slot("a"), slot("b", "exiting")];
    expect(mergeToastStack(stack, ["a"], keyOf)).toBe(stack);
  });
});

describe("settleToastStack", () => {
  it("drops an exiting toast once it has slid out", () => {
    expect(
      settleToastStack([slot("a"), slot("b", "exiting")], "b", "exiting"),
    ).toEqual([slot("a")]);
  });

  it("clears entering once a toast has slid in", () => {
    expect(settleToastStack([slot("a", "entering")], "a", "entering")).toEqual([
      slot("a"),
    ]);
  });

  it("leaves a toast alone when its motion changed since the timer started", () => {
    const stack = [slot("a", "entering")];
    expect(settleToastStack(stack, "a", "exiting")).toBe(stack);
  });
});
