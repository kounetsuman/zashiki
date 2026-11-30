/** Files the Viewer opens as a table, and the reader each one's format needs. */

import { isDelimitedText, readDelimited, type TableData } from "./delimited.js";
import { isJsonLines, readJsonLines } from "./json-lines.js";

export function isTableFile(relPath: string): boolean {
  return isDelimitedText(relPath) || isJsonLines(relPath);
}

export function readTable(relPath: string, text: string): TableData {
  return isJsonLines(relPath)
    ? readJsonLines(text)
    : readDelimited(relPath, text);
}
