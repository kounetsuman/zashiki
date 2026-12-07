import type { Terminal } from "@xterm/xterm";

const RULE = "─";

function isRuleAcrossView(text: string, cols: number): boolean {
  return text.length === cols && [...text].every((c) => c === RULE);
}

/**
 * Whether the live screen shows a full-width rule that spilled onto the next row. Claude Code fits
 * every line to the PTY width itself, so its rules wrap only when the PTY is wider than the view.
 */
export function showsProgramWiderThanView(
  term: Pick<Terminal, "buffer" | "rows" | "cols">,
): boolean {
  const buffer = term.buffer.active;
  const top = buffer.baseY;
  for (let y = top; y < top + term.rows - 1; y++) {
    const row = buffer.getLine(y);
    const next = buffer.getLine(y + 1);
    if (!row || !next?.isWrapped) continue;
    if (
      isRuleAcrossView(row.translateToString(true), term.cols) &&
      next.translateToString(true).startsWith(RULE)
    )
      return true;
  }
  return false;
}
