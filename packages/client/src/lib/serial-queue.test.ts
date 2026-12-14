import { describe, expect, it } from "vitest";

import { createSerialQueue } from "./serial-queue.js";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createSerialQueue", () => {
  it("starts a task only after the previous one settles", async () => {
    const enqueue = createSerialQueue();
    const first = deferred();
    const started: string[] = [];
    const a = enqueue(() => {
      started.push("a");
      return first.promise;
    });
    const b = enqueue(async () => {
      started.push("b");
    });
    await Promise.resolve();
    expect(started).toEqual(["a"]);
    first.resolve();
    await Promise.all([a, b]);
    expect(started).toEqual(["a", "b"]);
  });

  it("keeps going after a task fails, and still reports that failure to its caller", async () => {
    const enqueue = createSerialQueue();
    const failed = enqueue(() => Promise.reject(new Error("boom")));
    const next = enqueue(() => Promise.resolve("ok"));
    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
  });
});
