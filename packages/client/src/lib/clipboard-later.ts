export interface LaterClipboard {
  write?(items: ClipboardItem[]): Promise<void>;
  writeText(text: string): Promise<void>;
}

type ClipboardItemConstructor = new (
  items: Record<string, Promise<Blob>>,
) => ClipboardItem;

/**
 * Copies text that is still being fetched. WebKit lets a click write to the clipboard only while the
 * click is being handled, so where `ClipboardItem` exists the write starts at once and waits for the
 * text; elsewhere the text is written once it arrives.
 */
export async function writeClipboardTextLater(
  text: Promise<string>,
  clipboard: LaterClipboard,
  Item: ClipboardItemConstructor | undefined = globalThis.ClipboardItem,
): Promise<void> {
  if (Item !== undefined && clipboard.write !== undefined) {
    const blob = text.then((each) => new Blob([each], { type: "text/plain" }));
    await clipboard.write([new Item({ "text/plain": blob })]);
    return;
  }
  await clipboard.writeText(await text);
}
