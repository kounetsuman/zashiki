import type {
  SessionEvent,
  SessionSearchHit,
  SessionSearchTerminal,
} from "@zashiki/shared";

export const SESSION_SEARCH_MIN_CHARS = 2;

const SNIPPET_LEAD_CHARS = 30;
const SNIPPET_TAIL_CHARS = 200;

/** What to send for the typed `input`, or `null` while it is too short to search. */
export function sessionSearchQuery(input: string): string | null {
  const query = input.trim();
  return [...query].length < SESSION_SEARCH_MIN_CHARS ? null : query;
}

export interface MatchedText {
  before: string;
  match: string;
  after: string;
}

function findIgnoringCase(
  text: string,
  query: string,
): { start: number; end: number } | null {
  const lowerQuery = query.toLowerCase();
  const lowerText = text.toLowerCase();
  if (lowerText.length === text.length) {
    const start = lowerText.indexOf(lowerQuery);
    return start < 0 ? null : { start, end: start + lowerQuery.length };
  }
  for (let start = 0; start + query.length <= text.length; start++) {
    if (text.slice(start, start + query.length).toLowerCase() === lowerQuery)
      return { start, end: start + query.length };
  }
  return null;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ");

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

function codePointStart(text: string, index: number): number {
  return index > 0 &&
    index < text.length &&
    isLowSurrogate(text.charCodeAt(index))
    ? index - 1
    : index;
}

const leadStartBefore = (text: string, start: number) =>
  codePointStart(text, Math.max(0, start - SNIPPET_LEAD_CHARS));

/**
 * The event's one-line text around the query. When only its whole text holds the query, the line is
 * taken from the whole text around that place instead.
 */
export function matchedText(event: SessionEvent, query: string): MatchedText {
  const inText = findIgnoringCase(event.text, query);
  if (inText !== null) {
    const leadStart = leadStartBefore(event.text, inText.start);
    return {
      before: `${leadStart > 0 ? "…" : ""}${event.text.slice(leadStart, inText.start)}`,
      match: event.text.slice(inText.start, inText.end),
      after: event.text.slice(inText.end),
    };
  }
  const whole = event.fullText ?? "";
  const inWhole = findIgnoringCase(whole, query);
  if (inWhole === null) return { before: event.text, match: "", after: "" };
  const leadStart = leadStartBefore(whole, inWhole.start);
  const tailEnd = codePointStart(whole, inWhole.end + SNIPPET_TAIL_CHARS);
  return {
    before: `${leadStart > 0 ? "…" : ""}${oneLine(whole.slice(leadStart, inWhole.start)).trimStart()}`,
    match: oneLine(whole.slice(inWhole.start, inWhole.end)),
    after: oneLine(whole.slice(inWhole.end, tailEnd)).trimEnd(),
  };
}

export interface SearchGroup {
  cockpitTerminalId: string;
  title: string;
  hits: SessionSearchHit[];
}

export function titledSearchGroups(
  terminals: readonly SessionSearchTerminal[],
  titleOf: (cockpitTerminalId: string) => string | undefined,
): SearchGroup[] {
  return terminals.flatMap(({ cockpitTerminalId, hits }) => {
    const title = titleOf(cockpitTerminalId);
    return title === undefined || hits.length === 0
      ? []
      : [{ cockpitTerminalId, title, hits }];
  });
}
