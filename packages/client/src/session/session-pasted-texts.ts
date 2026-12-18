import type { PastedText } from "@zashiki/shared";

/** Newest first (the server lists them oldest first). */
export function pastedTextsNewestFirst(
  pastedTexts: readonly PastedText[],
): PastedText[] {
  return [...pastedTexts].reverse();
}

/** The name the Viewer tab shows; the same paste keeps the same name, so it reopens in the same tab. */
export function pastedTextFileName(pastedText: PastedText): string {
  return `Pasted text #${pastedText.pasteNumber}.txt`;
}
