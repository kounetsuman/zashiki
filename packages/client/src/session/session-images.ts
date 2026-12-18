import type { SessionImage, SessionImageTab } from "@zashiki/shared";

export const SESSION_IMAGE_TABS: readonly SessionImageTab[] = [
  "pasted",
  "ai_referenced",
];

const EXTENSION_OF_MEDIA_TYPE: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** A tab's images, newest first (the server lists them oldest first). */
export function imagesInTab(
  images: readonly SessionImage[],
  tab: SessionImageTab,
): SessionImage[] {
  return images.filter((image) => image.tab === tab).reverse();
}

export function imageTabCounts(
  images: readonly SessionImage[],
): Record<SessionImageTab, number> {
  return {
    pasted: images.filter((image) => image.tab === "pasted").length,
    ai_referenced: images.filter((image) => image.tab === "ai_referenced")
      .length,
  };
}

/** `#N` for a pasted image (empty without a number); the file name, else the tool name, for the rest. */
export function imageCaption(image: SessionImage): string {
  if (image.tab === "pasted") {
    return image.pasteNumber === undefined ? "" : `#${image.pasteNumber}`;
  }
  return image.fileName ?? image.source;
}

export function fmtImageTime(timestamp: number | undefined): string {
  if (timestamp === undefined) return "";
  const time = new Date(timestamp);
  return [time.getHours(), time.getMinutes()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

/** The name the Viewer tab shows: `Image #N.png` for a pasted image, the file name for a tool's. */
export function imageFileName(image: SessionImage): string {
  if (image.fileName !== undefined) return image.fileName;
  const extension = EXTENSION_OF_MEDIA_TYPE[image.mediaType] ?? "png";
  const base =
    image.tab === "pasted"
      ? image.pasteNumber === undefined
        ? "Image"
        : `Image #${image.pasteNumber}`
      : image.source || "Image";
  return `${base}.${extension}`;
}

/** The file the Viewer opens for an image; the same image keeps the same name, size and time, so it
 * reopens in the same Viewer tab. */
export function sessionImageFile(image: SessionImage, bytes: Blob): File {
  return new File([bytes], imageFileName(image), {
    type: image.mediaType,
    lastModified: image.timestamp ?? 0,
  });
}
