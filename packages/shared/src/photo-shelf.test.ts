import { describe, expect, it } from "vitest";
import {
  clearPhotoSelection,
  droppedFilePaths,
  EMPTY_PHOTO_SHELF_SELECTION,
  escapePastedPath,
  handledPhotoNames,
  newestPhotoArrival,
  newPhotos,
  type PhotoEntry,
  photoPasteInput,
  photoPasteNumber,
  photoShelfShown,
  reconcilePhotoSelection,
  togglePhotoSelection,
} from "./photo-shelf.js";

const listing: PhotoEntry[] = [
  { name: "c.HEIC", arrivedMs: 300, arrived: true },
  { name: "b.jpg", arrivedMs: 200, arrived: true },
  { name: "a.png", arrivedMs: 100, arrived: true },
];

describe("photo shelf visibility", () => {
  it("shows only while an image is newer than the newest one handled", () => {
    expect(photoShelfShown(listing, 100)).toBe(true);
    expect(photoShelfShown(listing, 300)).toBe(false);
    expect(photoShelfShown([], 0)).toBe(false);
  });

  it("does not count an image whose name was already in the folder, even with a later arrival time", () => {
    expect(
      photoShelfShown(
        [{ name: "old.jpg", arrivedMs: 900, arrived: false }],
        100,
      ),
    ).toBe(false);
  });

  it("never counts a handled photo again when only its arrival time moves", () => {
    const handled = handledPhotoNames(
      [{ name: "a.HEIC", arrivedMs: 200, arrived: true }],
      [],
    );
    const later = [
      { name: "a.HEIC", arrivedMs: 900, arrived: true },
      { name: "b.jpg", arrivedMs: 800, arrived: true },
    ];
    expect(newPhotos(later, 200, handled).map((p) => p.name)).toEqual([
      "b.jpg",
    ]);
  });

  it("forgets handled names no longer listed", () => {
    expect(
      handledPhotoNames(
        [{ name: "b.jpg", arrivedMs: 1, arrived: false }],
        ["a.HEIC", "b.jpg"],
      ),
    ).toEqual(["b.jpg"]);
  });

  it("lists the new images oldest first", () => {
    expect(newPhotos(listing, 100).map((p) => p.name)).toEqual([
      "b.jpg",
      "c.HEIC",
    ]);
  });

  it("takes the latest arrival as the handled mark", () => {
    expect(newestPhotoArrival(listing)).toBe(300);
    expect(newestPhotoArrival([])).toBe(0);
  });
});

describe("photo shelf selection", () => {
  it("starts with the new images selected and numbered, the older ones unselected", () => {
    const sel = reconcilePhotoSelection(
      EMPTY_PHOTO_SHELF_SELECTION,
      listing,
      100,
    );
    expect(sel.selected).toEqual(["b.jpg", "c.HEIC"]);
    expect(photoPasteNumber(sel, "b.jpg")).toBe(1);
    expect(photoPasteNumber(sel, "c.HEIC")).toBe(2);
    expect(photoPasteNumber(sel, "a.png")).toBeNull();
  });

  it("numbers in the order clicked and renumbers after a deselect", () => {
    let sel = reconcilePhotoSelection(
      EMPTY_PHOTO_SHELF_SELECTION,
      listing,
      100,
    );
    sel = togglePhotoSelection(sel, "a.png");
    expect(sel.selected).toEqual(["b.jpg", "c.HEIC", "a.png"]);
    sel = togglePhotoSelection(sel, "b.jpg");
    expect(sel.selected).toEqual(["c.HEIC", "a.png"]);
    expect(photoPasteNumber(sel, "a.png")).toBe(2);
  });

  it("a bar opened by hand starts with nothing selected and does not offer the old images again", () => {
    const shown = reconcilePhotoSelection(
      EMPTY_PHOTO_SHELF_SELECTION,
      listing,
      100,
    );
    let sel = clearPhotoSelection(shown);
    expect(sel.selected).toEqual([]);
    sel = reconcilePhotoSelection(sel, listing, 100);
    expect(sel.selected).toEqual([]);
    sel = togglePhotoSelection(sel, "a.png");
    sel = togglePhotoSelection(sel, "c.HEIC");
    expect(sel.selected).toEqual(["a.png", "c.HEIC"]);
  });

  it("clearing keeps a new image that is not handled yet selected", () => {
    const shown = reconcilePhotoSelection(
      EMPTY_PHOTO_SHELF_SELECTION,
      listing,
      100,
    );
    const clicked = togglePhotoSelection(shown, "a.png");
    expect(clearPhotoSelection(clicked, ["c.HEIC"]).selected).toEqual([
      "c.HEIC",
    ]);
  });

  it("keeps a deselected new image deselected when the listing refreshes", () => {
    let sel = reconcilePhotoSelection(
      EMPTY_PHOTO_SHELF_SELECTION,
      listing,
      100,
    );
    sel = togglePhotoSelection(sel, "c.HEIC");
    sel = reconcilePhotoSelection(sel, listing, 100);
    expect(sel.selected).toEqual(["b.jpg"]);
  });

  it("appends a later arrival after the current selection and drops images no longer listed", () => {
    let sel = reconcilePhotoSelection(
      EMPTY_PHOTO_SHELF_SELECTION,
      listing,
      100,
    );
    sel = togglePhotoSelection(sel, "a.png");
    const later: PhotoEntry[] = [
      { name: "d.jpg", arrivedMs: 400, arrived: true },
      ...listing.filter((p) => p.name !== "b.jpg"),
    ];
    sel = reconcilePhotoSelection(sel, later, 100);
    expect(sel.selected).toEqual(["c.HEIC", "a.png", "d.jpg"]);
  });
});

describe("photo paste input", () => {
  it("writes the paths as one bracketed paste separated by spaces, without Enter", () => {
    expect(photoPasteInput(["/tmp/a.jpg", "/tmp/b.png"])).toBe(
      "\x1b[200~/tmp/a.jpg /tmp/b.png\x1b[201~",
    );
    expect(photoPasteInput(["/tmp/a.jpg"])).not.toMatch(/[\r\n]/);
  });

  it("refuses paths holding a control character", () => {
    expect(photoPasteInput(["/tmp/a\x1b[201~\r.jpg"])).toBeNull();
    expect(photoPasteInput(["/tmp/ok.jpg", "/tmp/b\n.png"])).toBeNull();
    expect(photoPasteInput(["/tmp/c\x7f.png"])).toBeNull();
  });

  it("escapes spaces in a path with a backslash", () => {
    expect(escapePastedPath("/Users/me/My Photos/IMG 1.jpg")).toBe(
      "/Users/me/My\\ Photos/IMG\\ 1.jpg",
    );
    expect(photoPasteInput(["/a b/c.jpg"])).toBe(
      "\x1b[200~/a\\ b/c.jpg\x1b[201~",
    );
  });
});

describe("droppedFilePaths", () => {
  const dragged = ["/in/IMG 2.HEIC", "/in/IMG_1.heic", "/docs/spec.pdf"];

  it("keeps the dragged order when the names match the drop in any order", () => {
    expect(
      droppedFilePaths(["spec.pdf", "IMG_1.heic", "IMG 2.HEIC"], dragged),
    ).toEqual(dragged);
  });

  it("builds one paste of every dropped file, spaces escaped, without Enter", () => {
    const paths = droppedFilePaths(
      ["IMG 2.HEIC", "IMG_1.heic", "spec.pdf"],
      dragged,
    );
    expect(
      photoPasteInput((paths ?? []).map((p) => p.replace(/\.heic$/i, ".jpg"))),
    ).toBe("\x1b[200~/in/IMG\\ 2.jpg /in/IMG_1.jpg /docs/spec.pdf\x1b[201~");
  });

  it("matches names however their accents are composed", () => {
    const decomposed = "ファイル".normalize("NFD");
    expect(
      droppedFilePaths(["ファイル.pdf"], [`/in/${decomposed}.pdf`]),
    ).toEqual([`/in/${decomposed}.pdf`]);
  });

  it("refuses paths that belong to another drag", () => {
    expect(droppedFilePaths(["a.pdf"], [])).toBeNull();
    expect(droppedFilePaths(["a.pdf"], ["/in/b.pdf"])).toBeNull();
    expect(droppedFilePaths(["a.pdf"], ["/in/a.pdf", "/in/b.pdf"])).toBeNull();
    expect(droppedFilePaths([], [])).toBeNull();
  });
});
