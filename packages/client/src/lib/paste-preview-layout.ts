export interface TerminalCell {
  chars: string;
  width: number;
}

/**
 * A terminal row as text, with the column each UTF-16 unit of it sits in. A wide character takes
 * two columns, so string offsets drift from columns once Japanese text precedes a placeholder.
 */
export function rowText(cells: readonly TerminalCell[]): {
  text: string;
  columnOf: number[];
} {
  let text = "";
  const columnOf: number[] = [];
  cells.forEach((cell, column) => {
    if (cell.width === 0) return;
    const chars = cell.chars === "" ? " " : cell.chars;
    text += chars;
    for (let i = 0; i < chars.length; i++) columnOf.push(column);
  });
  return { text, columnOf };
}

export interface AnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface PreviewPlacement {
  left: number;
  width: number;
  /** Set when the preview opens above the anchor: its distance from the viewport bottom. */
  bottom?: number;
  /** Set when the preview opens below the anchor. */
  top?: number;
  maxHeight: number;
}

const GAP = 8;
const MARGIN = 8;

/**
 * Opens above the placeholder, centered on it, unless the room below is larger and the room above
 * cannot fit the preview; stays inside the viewport either way.
 */
export function previewPlacement(
  anchor: AnchorRect,
  viewport: { width: number; height: number },
  size: { width: number; height: number },
): PreviewPlacement {
  const width = Math.min(size.width, viewport.width - 2 * MARGIN);
  const center = (anchor.left + anchor.right) / 2;
  const left = Math.min(
    Math.max(center - width / 2, MARGIN),
    viewport.width - width - MARGIN,
  );
  const roomAbove = anchor.top - GAP - MARGIN;
  const roomBelow = viewport.height - anchor.bottom - GAP - MARGIN;
  if (roomAbove >= size.height || roomAbove >= roomBelow) {
    return {
      left,
      width,
      bottom: viewport.height - anchor.top + GAP,
      maxHeight: Math.max(roomAbove, 0),
    };
  }
  return {
    left,
    width,
    top: anchor.bottom + GAP,
    maxHeight: Math.max(roomBelow, 0),
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
