import { describe, expect, it, vi } from "vitest";

import { writeClipboardTextLater } from "./clipboard-later.js";

class FakeItem {
  constructor(readonly items: Record<string, Promise<Blob>>) {}
}

describe("writeClipboardTextLater", () => {
  it("starts the write before the text arrives where ClipboardItem exists", async () => {
    let resolve: (text: string) => void = () => undefined;
    const text = new Promise<string>((r) => {
      resolve = r;
    });
    const write = vi.fn(async () => undefined);
    const writeText = vi.fn(async () => undefined);
    const done = writeClipboardTextLater(
      text,
      { write, writeText },
      FakeItem as never,
    );
    expect(write).toHaveBeenCalledOnce();
    resolve("pasted\ntext");
    await done;
    const [items] = write.mock.calls[0] as unknown as [FakeItem[]];
    const blob = await items[0]?.items["text/plain"];
    expect(blob?.type).toBe("text/plain");
    expect(await blob?.text()).toBe("pasted\ntext");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("writes the text once it arrives without ClipboardItem", async () => {
    const writeText = vi.fn(async () => undefined);
    await writeClipboardTextLater(
      Promise.resolve("pasted"),
      { writeText },
      undefined,
    );
    expect(writeText).toHaveBeenCalledWith("pasted");
  });

  it("fails when the text cannot be fetched", async () => {
    const writeText = vi.fn(async () => undefined);
    await expect(
      writeClipboardTextLater(
        Promise.reject(new Error("HTTP 404")),
        { writeText },
        undefined,
      ),
    ).rejects.toThrow("HTTP 404");
    expect(writeText).not.toHaveBeenCalled();
  });
});
