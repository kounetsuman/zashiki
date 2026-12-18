import { describe, expect, it, vi } from "vitest";

import { copyTextLater, writeClipboardTextLater } from "./clipboard-later.js";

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

  it("writes the text once it arrives when the ClipboardItem write is refused", async () => {
    const write = vi.fn(async () => {
      throw new Error("NotAllowedError");
    });
    const writeText = vi.fn(async () => undefined);
    await writeClipboardTextLater(
      Promise.resolve("pasted"),
      { write, writeText },
      FakeItem as never,
    );
    expect(write).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith("pasted");
  });

  it("fails when both writes are refused", async () => {
    const write = vi.fn(async () => {
      throw new Error("NotAllowedError");
    });
    const writeText = vi.fn(async () => {
      throw new Error("denied");
    });
    await expect(
      writeClipboardTextLater(
        Promise.resolve("pasted"),
        { write, writeText },
        FakeItem as never,
      ),
    ).rejects.toThrow("denied");
  });
});

describe("copyTextLater", () => {
  const refused = async (): Promise<void> => {
    throw new Error("denied");
  };

  it("reports the copy when the clipboard takes the text", async () => {
    const outcome = { copied: vi.fn(), failed: vi.fn() };
    await copyTextLater(
      Promise.resolve("pasted"),
      { write: refused, writeText: vi.fn(async () => undefined) },
      outcome,
      FakeItem as never,
    );
    expect(outcome.copied).toHaveBeenCalledOnce();
    expect(outcome.failed).not.toHaveBeenCalled();
  });

  it("reports a failure when the text arrived but the clipboard refused it", async () => {
    const outcome = { copied: vi.fn(), failed: vi.fn() };
    await copyTextLater(
      Promise.resolve("pasted"),
      { write: refused, writeText: refused },
      outcome,
      FakeItem as never,
    );
    expect(outcome.failed).toHaveBeenCalledWith(new Error("denied"));
    expect(outcome.copied).not.toHaveBeenCalled();
  });

  it("leaves a failed fetch to whoever fetched the text", async () => {
    const outcome = { copied: vi.fn(), failed: vi.fn() };
    const text = Promise.reject(new Error("HTTP 404"));
    text.catch(() => undefined);
    await copyTextLater(
      text,
      { write: refused, writeText: refused },
      outcome,
      FakeItem as never,
    );
    expect(outcome.failed).not.toHaveBeenCalled();
    expect(outcome.copied).not.toHaveBeenCalled();
  });
});
