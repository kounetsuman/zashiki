import { describe, expect, it, vi } from "vitest";
import {
  IMAGE_PASTE_SHOWN_WITHIN_MS,
  PASTE_BIND_TIMEOUT_MS,
  PasteBinder,
} from "./paste-binder.js";
import {
  findPastePlaceholders,
  type PastedImage,
  PasteStore,
} from "./paste-placeholder.js";

function setup() {
  let screen: string[] = ["> "];
  let now = 0;
  const revoke = vi.fn();
  const store = new PasteStore(revoke);
  const binder = new PasteBinder({
    now: () => now,
    readScreen: () => screen,
    store,
    revoke,
  });
  return {
    binder,
    store,
    revoke,
    show(lines: string[]) {
      screen = lines;
      binder.screenChanged();
    },
    advance(ms: number) {
      now += ms;
    },
  };
}

function placeholderIn(text: string) {
  const [placeholder] = findPastePlaceholders(text);
  if (!placeholder) throw new Error(`no placeholder in ${text}`);
  return placeholder;
}
const at = placeholderIn;
const image = (url: string): PastedImage => ({ kind: "image", url, bytes: 3 });

describe("PasteBinder", () => {
  it("binds an image to the placeholder that appears after Ctrl+V", async () => {
    const { binder, store, show } = setup();
    binder.expectImage("t1", Promise.resolve(image("blob:a")));
    await Promise.resolve();
    show(["> look [Image #3]"]);
    expect(store.get("t1", at("[Image #3]"))).toEqual(image("blob:a"));
    expect(binder.waiting).toBe(false);
  });

  it("binds once the image arrives after its placeholder", async () => {
    const { binder, store, show } = setup();
    let resolve!: (v: PastedImage | null) => void;
    binder.expectImage("t1", new Promise((r) => (resolve = r)));
    show(["> [Image #1]"]);
    expect(store.get("t1", at("[Image #1]"))).toBeUndefined();
    resolve(image("blob:a"));
    await Promise.resolve();
    expect(store.get("t1", at("[Image #1]"))).toEqual(image("blob:a"));
  });

  it("does not take a placeholder that was on the screen before the paste", async () => {
    const { binder, store, show } = setup();
    show(["earlier [Image #1]", "> "]);
    binder.expectImage("t1", Promise.resolve(image("blob:a")));
    await Promise.resolve();
    show(["earlier [Image #1]", "> "]);
    expect(store.get("t1", at("[Image #1]"))).toBeUndefined();
    show(["earlier [Image #1]", "> [Image #1]"]);
    expect(store.get("t1", at("[Image #1]"))).toEqual(image("blob:a"));
  });

  it("gives two quick pastes their own placeholders in order", async () => {
    const { binder, store, show } = setup();
    binder.expectImage("t1", Promise.resolve(image("blob:a")));
    binder.expectImage("t1", Promise.resolve(image("blob:b")));
    await Promise.resolve();
    show(["> [Image #1]"]);
    show(["> [Image #1] [Image #2]"]);
    expect(store.get("t1", at("[Image #1]"))).toEqual(image("blob:a"));
    expect(store.get("t1", at("[Image #2]"))).toEqual(image("blob:b"));
  });

  it("gives up an image paste Claude Code dropped once the next image is pasted", async () => {
    const { binder, store, show, advance, revoke } = setup();
    binder.expectImage("t1", Promise.resolve(image("blob:dropped")));
    await Promise.resolve();
    advance(IMAGE_PASTE_SHOWN_WITHIN_MS + 1);
    binder.expectImage("t1", Promise.resolve(image("blob:b")));
    await Promise.resolve();
    expect(revoke).toHaveBeenCalledWith("blob:dropped");
    show(["> [Image #1]"]);
    expect(store.get("t1", at("[Image #1]"))).toEqual(image("blob:b"));
  });

  it("forgets an image paste when the clipboard held no image", async () => {
    const { binder, store, show } = setup();
    binder.expectImage("t1", Promise.resolve(null));
    await Promise.resolve();
    expect(binder.waiting).toBe(false);
    show(["> [Image #1]"]);
    expect(store.get("t1", at("[Image #1]"))).toBeUndefined();
  });

  it("binds a text only to a placeholder with its line count", () => {
    const { binder, store, show } = setup();
    binder.expectText("t1", "a\r\nb\nc");
    show(["> [Pasted text #1 +5 lines]"]);
    expect(binder.waiting).toBe(true);
    show(["> [Pasted text #1 +5 lines] [Pasted text #2 +2 lines]"]);
    expect(store.get("t1", at("[Pasted text #2 +2 lines]"))).toEqual({
      kind: "text",
      text: "a\nb\nc",
      lines: 2,
    });
  });

  it("lists a text without its trailing line breaks", () => {
    const { binder, store, show } = setup();
    binder.expectText("t1", "a\nb\n");
    show(["> [Pasted text #1 +2 lines]"]);
    expect(store.get("t1", at("[Pasted text #1 +2 lines]"))).toMatchObject({
      text: "a\nb",
    });
  });

  it("does not let a short paste shown inline take the next long paste's placeholder", () => {
    const { binder, store, show } = setup();
    binder.expectText("t1", "short\none\ntwo");
    show(["> short", "one", "two"]);
    binder.expectText("t1", "long\ntext\nhere");
    show(["> short", "one", "two [Pasted text #2 +2 lines]"]);
    expect(store.get("t1", at("[Pasted text #2 +2 lines]"))).toMatchObject({
      text: "long\ntext\nhere",
    });
  });

  it("gives up a paste whose placeholder never shows and revokes its image", async () => {
    const { binder, store, show, advance, revoke } = setup();
    binder.expectImage("t1", Promise.resolve(image("blob:a")));
    await Promise.resolve();
    advance(PASTE_BIND_TIMEOUT_MS + 1);
    show(["> [Image #1]"]);
    expect(store.get("t1", at("[Image #1]"))).toBeUndefined();
    expect(revoke).toHaveBeenCalledWith("blob:a");
    expect(binder.waiting).toBe(false);
  });

  it("gives a text paste the newest placeholder with its line count", () => {
    const { binder, store, show } = setup();
    binder.expectText("t1", "first\nA\nB");
    binder.expectText("t1", "second\nC\nD");
    show(["> [Pasted text #1 +2 lines] [Pasted text #2 +2 lines]"]);
    expect(store.get("t1", at("[Pasted text #2 +2 lines]"))).toMatchObject({
      text: "second\nC\nD",
    });
    expect(store.get("t1", at("[Pasted text #1 +2 lines]"))).toBeUndefined();
  });

  it("gives up waiting pastes on dispose, so a redrawn screen cannot bind them", async () => {
    const { binder, store, show } = setup();
    binder.expectImage("t1", Promise.resolve(image("blob:a")));
    await Promise.resolve();
    binder.dispose();
    show(["replayed [Image #1]"]);
    expect(store.get("t1", at("[Image #1]"))).toBeUndefined();
  });

  it("revokes an image that arrives after its paste was given up", async () => {
    const { binder, revoke } = setup();
    let resolve!: (v: PastedImage | null) => void;
    binder.expectImage("t1", new Promise((r) => (resolve = r)));
    binder.dispose();
    resolve(image("blob:late"));
    await Promise.resolve();
    expect(revoke).toHaveBeenCalledWith("blob:late");
  });
});
