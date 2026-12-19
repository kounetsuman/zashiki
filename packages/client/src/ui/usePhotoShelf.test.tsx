// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { PhotoEntry, ServerMessage } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PhotosApi } from "../api/photos.js";
import {
  PHOTO_SHELF_HANDLED_KEY,
  PHOTO_SHELF_HANDLED_NAMES_KEY,
} from "../lib/photo-shelf-handled.js";
import {
  isPhotoPasteShortcut,
  photoShortcutAllowedFrom,
  usePhotoShelf,
} from "./usePhotoShelf.js";

afterEach(cleanup);

function fakeControl() {
  const listeners = new Set<(m: ServerMessage) => void>();
  return {
    onMessage(fn: (m: ServerMessage) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    photos(photos: PhotoEntry[], folder = "~/Downloads") {
      act(() => {
        for (const fn of listeners) fn({ t: "photos.sync", folder, photos });
      });
    },
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

const old: PhotoEntry = { name: "old.png", arrivedMs: 100, arrived: false };
const first: PhotoEntry = { name: "IMG_1.HEIC", arrivedMs: 200, arrived: true };
const second: PhotoEntry = { name: "IMG 2.jpg", arrivedMs: 300, arrived: true };

function setup(
  handled: Record<string, number> | null = { "~/Downloads": 100 },
) {
  const control = fakeControl();
  const storage = memoryStorage(
    handled === null
      ? {}
      : { [PHOTO_SHELF_HANDLED_KEY]: JSON.stringify(handled) },
  );
  const api: PhotosApi = {
    thumbnailUrl: (name) => `thumb:${name}`,
    prepareDropped: vi.fn(async () => ({ paths: [], skipped: 0 })),
    prepare: vi.fn(async (names: readonly string[]) =>
      names.map((n) =>
        n.endsWith(".HEIC") ? "/tmp/zk/IMG_1.jpg" : `/Users/me/Downloads/${n}`,
      ),
    ),
  };
  const write = vi.fn((_data: string) => true);
  const onPasted = vi.fn();
  const hook = renderHook(
    ({ target }: { target: string | null }) =>
      usePhotoShelf({ control, api, storage, target, write, onPasted }),
    { initialProps: { target: "t1" as string | null } },
  );
  return { control, storage, api, write, onPasted, hook };
}

function pressPasteKey(): KeyboardEvent {
  const e = new KeyboardEvent("keydown", {
    key: "V",
    code: "KeyV",
    metaKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    document.body.dispatchEvent(e);
  });
  return e;
}

describe("usePhotoShelf", () => {
  it("takes a folder seen for the first time as already handled, so no bar shows", () => {
    const { control, hook, storage } = setup(null);
    control.photos([second, first, old]);
    expect(hook.result.current.shown).toBe(false);
    expect(
      JSON.parse(storage.getItem(PHOTO_SHELF_HANDLED_KEY) ?? "{}"),
    ).toEqual({
      "~/Downloads": 300,
    });
  });

  it("shows the bar for images newer than the handled mark, those selected oldest first", () => {
    const { control, hook } = setup();
    control.photos([second, first, old]);
    expect(hook.result.current.shown).toBe(true);
    expect(hook.result.current.arrivedCount).toBe(2);
    expect(hook.result.current.selection.selected).toEqual([
      "IMG_1.HEIC",
      "IMG 2.jpg",
    ]);
  });

  it("pastes the selected images as one bracketed paste, then hides and remembers the mark", async () => {
    const { control, hook, write, onPasted, storage } = setup();
    control.photos([second, first, old]);
    act(() => hook.result.current.toggle("old.png"));
    act(() => hook.result.current.paste());
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write).toHaveBeenCalledWith(
      "\x1b[200~/tmp/zk/IMG_1.jpg /Users/me/Downloads/IMG\\ 2.jpg /Users/me/Downloads/old.png\x1b[201~",
    );
    expect(onPasted).toHaveBeenCalled();
    expect(hook.result.current.shown).toBe(false);
    expect(
      JSON.parse(storage.getItem(PHOTO_SHELF_HANDLED_KEY) ?? "{}"),
    ).toEqual({
      "~/Downloads": 300,
    });
  });

  it("does not bring a handled photo back when opening it moves its arrival time", () => {
    const { control, hook, storage } = setup();
    control.photos([first, old]);
    act(() => hook.result.current.ignore());
    control.photos([{ ...first, arrivedMs: 900 }, old]);
    expect(hook.result.current.shown).toBe(false);

    const third: PhotoEntry = {
      name: "IMG_3.jpg",
      arrivedMs: 950,
      arrived: true,
    };
    control.photos([third, { ...first, arrivedMs: 900 }, old]);
    expect(hook.result.current.selection.selected).toEqual(["IMG_3.jpg"]);
    expect(
      JSON.parse(storage.getItem(PHOTO_SHELF_HANDLED_NAMES_KEY) ?? "{}"),
    ).toEqual({ "~/Downloads": ["IMG_1.HEIC"] });
  });

  it("ignore hides the bar until a later image arrives", () => {
    const { control, hook } = setup();
    control.photos([first, old]);
    act(() => hook.result.current.ignore());
    expect(hook.result.current.shown).toBe(false);
    control.photos([second, first, old]);
    expect(hook.result.current.shown).toBe(true);
    expect(hook.result.current.selection.selected).toEqual(["IMG 2.jpg"]);
  });

  it("keeps the bar and says so when the server refuses", async () => {
    const { control, hook, api, write } = setup();
    vi.mocked(api.prepare).mockRejectedValueOnce(new Error("404"));
    control.photos([first, old]);
    act(() => hook.result.current.paste());
    await waitFor(() => expect(hook.result.current.failed).toBe(true));
    expect(write).not.toHaveBeenCalled();
    expect(hook.result.current.shown).toBe(true);
  });

  it("refuses to write a path holding a control character", async () => {
    const { control, hook, api, write } = setup();
    vi.mocked(api.prepare).mockResolvedValueOnce(["/tmp/a\x1b[201~\r.jpg"]);
    control.photos([first, old]);
    act(() => hook.result.current.paste());
    await waitFor(() => expect(hook.result.current.failed).toBe(true));
    expect(write).not.toHaveBeenCalled();
    expect(hook.result.current.shown).toBe(true);
  });

  it("does not paste into another terminal shown by the time the paths are ready", async () => {
    const { control, hook, api, write, storage } = setup();
    let release: (paths: string[]) => void = () => undefined;
    vi.mocked(api.prepare).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    control.photos([first, old]);
    act(() => hook.result.current.paste());
    hook.rerender({ target: "t2" });
    await act(async () => release(["/tmp/a.jpg"]));
    await waitFor(() => expect(hook.result.current.failed).toBe(true));
    expect(write).not.toHaveBeenCalled();
    expect(hook.result.current.shown).toBe(true);
    expect(
      JSON.parse(storage.getItem(PHOTO_SHELF_HANDLED_KEY) ?? "{}"),
    ).toEqual({ "~/Downloads": 100 });
  });

  it("keeps the bar and the mark when the terminal is not attached", async () => {
    const { control, hook, write, storage } = setup();
    write.mockReturnValueOnce(false);
    control.photos([first, old]);
    act(() => hook.result.current.paste());
    await waitFor(() => expect(hook.result.current.failed).toBe(true));
    expect(hook.result.current.shown).toBe(true);
    expect(
      JSON.parse(storage.getItem(PHOTO_SHELF_HANDLED_KEY) ?? "{}"),
    ).toEqual({ "~/Downloads": 100 });
  });

  it("ignores a listing without a folder name and stores no mark for it", () => {
    const { control, hook, storage } = setup(null);
    control.photos([first], "");
    expect(hook.result.current.shown).toBe(false);
    expect(storage.getItem(PHOTO_SHELF_HANDLED_KEY)).toBeNull();
  });

  it("an empty listing (a missing folder) shows nothing", () => {
    const { control, hook } = setup();
    control.photos([]);
    expect(hook.result.current.shown).toBe(false);
  });

  it("Cmd+Shift+V pastes while the bar is shown, then opens it again by hand once it is hidden", async () => {
    const { control, hook, write } = setup();
    control.photos([first, old]);
    const e = pressPasteKey();
    expect(e.defaultPrevented).toBe(true);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(hook.result.current.shown).toBe(false);

    expect(pressPasteKey().defaultPrevented).toBe(true);
    expect(hook.result.current.shown).toBe(true);
    expect(hook.result.current.selection.selected).toEqual([]);
  });

  it("Cmd+Shift+V with the bar hidden opens it with nothing selected, then pastes the clicked images in click order", async () => {
    const { control, hook, write, storage } = setup({ "~/Downloads": 300 });
    control.photos([second, first, old]);
    expect(hook.result.current.shown).toBe(false);

    expect(pressPasteKey().defaultPrevented).toBe(true);
    expect(hook.result.current.shown).toBe(true);
    expect(hook.result.current.opened).toBe(true);
    expect(hook.result.current.selection.selected).toEqual([]);
    expect(
      JSON.parse(storage.getItem(PHOTO_SHELF_HANDLED_KEY) ?? "{}"),
    ).toEqual({ "~/Downloads": 300 });

    expect(pressPasteKey().defaultPrevented).toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(hook.result.current.shown).toBe(true);

    act(() => hook.result.current.toggle("old.png"));
    act(() => hook.result.current.toggle("IMG_1.HEIC"));
    pressPasteKey();
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write).toHaveBeenCalledWith(
      "\x1b[200~/Users/me/Downloads/old.png /tmp/zk/IMG_1.jpg\x1b[201~",
    );
    expect(hook.result.current.shown).toBe(false);
    expect(hook.result.current.opened).toBe(false);
  });

  it("a bar opened by hand closes on Ignore and is not kept by a listing refresh", () => {
    const { control, hook, storage } = setup({ "~/Downloads": 300 });
    control.photos([second, first, old]);
    pressPasteKey();
    control.photos([second, first, old]);
    expect(hook.result.current.shown).toBe(true);
    act(() => hook.result.current.ignore());
    expect(hook.result.current.shown).toBe(false);
    expect(
      JSON.parse(storage.getItem(PHOTO_SHELF_HANDLED_KEY) ?? "{}"),
    ).toEqual({ "~/Downloads": 300 });
  });

  it("Cmd+Shift+V with nothing listed opens nothing and leaves the key to the terminal", () => {
    const { control, hook } = setup();
    control.photos([]);
    expect(pressPasteKey().defaultPrevented).toBe(false);
    expect(hook.result.current.shown).toBe(false);
  });

  it("a terminal switch clears what was clicked in a hand-opened bar, so the next arrival bar selects only the new image", () => {
    const { control, hook } = setup({ "~/Downloads": 300 });
    const a: PhotoEntry = { name: "a.png", arrivedMs: 50, arrived: false };
    control.photos([second, first, old, a]);
    pressPasteKey();
    act(() => hook.result.current.toggle("old.png"));
    act(() => hook.result.current.toggle("a.png"));
    hook.rerender({ target: "t2" });
    expect(hook.result.current.shown).toBe(false);
    const fresh: PhotoEntry = {
      name: "new.png",
      arrivedMs: 400,
      arrived: true,
    };
    control.photos([fresh, second, first, old, a]);
    expect(hook.result.current.shown).toBe(true);
    expect(hook.result.current.selection.selected).toEqual(["new.png"]);
  });

  it("a paste still pending when a terminal switch closes a hand-opened bar does not mark the next bar failed", async () => {
    const { control, hook, api, write } = setup({ "~/Downloads": 300 });
    let release: (paths: string[]) => void = () => undefined;
    vi.mocked(api.prepare).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    control.photos([second, first, old]);
    pressPasteKey();
    act(() => hook.result.current.toggle("old.png"));
    act(() => hook.result.current.paste());
    hook.rerender({ target: "t2" });
    await act(async () => release(["/tmp/old.png"]));
    await waitFor(() => expect(hook.result.current.pasting).toBe(false));
    expect(write).not.toHaveBeenCalled();
    const fresh: PhotoEntry = {
      name: "new.png",
      arrivedMs: 400,
      arrived: true,
    };
    control.photos([fresh, second, first, old]);
    expect(hook.result.current.shown).toBe(true);
    expect(hook.result.current.failed).toBe(false);
  });

  it("a hand-opened bar closes for good when the listing empties or the folder changes", () => {
    const { control, hook } = setup({ "~/Downloads": 300, "~/Pictures": 300 });
    control.photos([second, first, old]);
    pressPasteKey();
    control.photos([]);
    expect(hook.result.current.opened).toBe(false);
    control.photos([second, first, old]);
    expect(hook.result.current.shown).toBe(false);

    pressPasteKey();
    expect(hook.result.current.shown).toBe(true);
    control.photos([second, first, old], "~/Pictures");
    expect(hook.result.current.opened).toBe(false);
    control.photos([second, first, old]);
    expect(hook.result.current.shown).toBe(false);
  });

  it("an image that arrived while a hand-opened bar was shown stays selected after a terminal switch", () => {
    const { control, hook } = setup({ "~/Downloads": 300 });
    control.photos([second, first, old]);
    pressPasteKey();
    act(() => hook.result.current.toggle("old.png"));
    const fresh: PhotoEntry = {
      name: "new.png",
      arrivedMs: 400,
      arrived: true,
    };
    control.photos([fresh, second, first, old]);
    hook.rerender({ target: "t2" });
    expect(hook.result.current.shown).toBe(true);
    expect(hook.result.current.selection.selected).toEqual(["new.png"]);
  });

  it("a bar opened by hand closes when another terminal is shown", () => {
    const { control, hook } = setup({ "~/Downloads": 300 });
    control.photos([second, first, old]);
    pressPasteKey();
    expect(hook.result.current.shown).toBe(true);
    hook.rerender({ target: "t2" });
    expect(hook.result.current.shown).toBe(false);
  });

  it("stays hidden where it cannot paste (no main-window terminal shown)", () => {
    const { control, hook } = setup();
    hook.rerender({ target: null });
    control.photos([first, old]);
    expect(hook.result.current.shown).toBe(false);
    expect(pressPasteKey().defaultPrevented).toBe(false);
  });
});

describe("photoShortcutAllowedFrom", () => {
  function focusable(html: string): Element {
    document.body.innerHTML = html;
    const el = document.querySelector("[data-focus]");
    if (el === null) throw new Error("no focus target");
    return el;
  }

  it("takes the key from the terminal, the bar, or no focus, but not from a field or a dialog", () => {
    expect(photoShortcutAllowedFrom(null)).toBe(true);
    expect(photoShortcutAllowedFrom(document.body)).toBe(true);
    expect(
      photoShortcutAllowedFrom(
        focusable('<div class="xterm"><textarea data-focus></textarea></div>'),
      ),
    ).toBe(true);
    expect(
      photoShortcutAllowedFrom(focusable("<button data-focus></button>")),
    ).toBe(true);
    for (const html of [
      "<input data-focus />",
      "<textarea data-focus></textarea>",
      "<select data-focus></select>",
      '<div contenteditable="true" data-focus></div>',
      '<div role="dialog"><button data-focus></button></div>',
      "<dialog open><button data-focus></button></dialog>",
    ])
      expect(photoShortcutAllowedFrom(focusable(html)), html).toBe(false);
    document.body.innerHTML = "";
  });

  it("leaves Cmd+Shift+V to a focused text field instead of opening the bar", () => {
    const { control, hook } = setup({ "~/Downloads": 300 });
    control.photos([second, first, old]);
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    const e = new KeyboardEvent("keydown", {
      key: "V",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input.dispatchEvent(e);
    });
    expect(e.defaultPrevented).toBe(false);
    expect(hook.result.current.shown).toBe(false);
    input.remove();
  });
});

describe("isPhotoPasteShortcut", () => {
  const key = (over: Partial<KeyboardEvent>) => ({
    key: "v",
    code: "KeyV",
    metaKey: true,
    shiftKey: true,
    ctrlKey: false,
    altKey: false,
    isComposing: false,
    ...over,
  });
  it("is Cmd+Shift+V only", () => {
    expect(isPhotoPasteShortcut(key({}))).toBe(true);
    expect(isPhotoPasteShortcut(key({ key: "V" }))).toBe(true);
    expect(isPhotoPasteShortcut(key({ key: "π", code: "KeyV" }))).toBe(false);
    expect(isPhotoPasteShortcut(key({ shiftKey: false }))).toBe(false);
    expect(isPhotoPasteShortcut(key({ altKey: true }))).toBe(false);
    expect(isPhotoPasteShortcut(key({ ctrlKey: true }))).toBe(false);
    expect(isPhotoPasteShortcut(key({ isComposing: true }))).toBe(false);
  });
});
