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
 * text; elsewhere, or when that write is refused, the text is written once it arrives.
 */
export async function writeClipboardTextLater(
  text: Promise<string>,
  clipboard: LaterClipboard,
  Item: ClipboardItemConstructor | undefined = globalThis.ClipboardItem,
): Promise<void> {
  if (Item !== undefined && clipboard.write !== undefined) {
    const blob = text.then((each) => new Blob([each], { type: "text/plain" }));
    // A write refused before it reads the text would otherwise leave a failed fetch unhandled.
    blob.catch(() => undefined);
    const written = await clipboard
      .write([new Item({ "text/plain": blob })])
      .then(
        () => true,
        () => false,
      );
    if (written) return;
  }
  await clipboard.writeText(await text);
}

export interface CopyOutcome {
  copied(): void;
  /** The text arrived but could not be written. A failed fetch is left to whoever fetched it. */
  failed(error: unknown): void;
}

/** `writeClipboardTextLater`, telling `outcome` whether the copy went through. */
export async function copyTextLater(
  text: Promise<string>,
  clipboard: LaterClipboard,
  outcome: CopyOutcome,
  Item: ClipboardItemConstructor | undefined = globalThis.ClipboardItem,
): Promise<void> {
  try {
    await writeClipboardTextLater(text, clipboard, Item);
  } catch (error) {
    const arrived = await text.then(
      () => true,
      () => false,
    );
    if (arrived) outcome.failed(error);
    return;
  }
  outcome.copied();
}
