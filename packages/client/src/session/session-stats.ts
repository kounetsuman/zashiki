import type { SessionEvent, SessionEventDeniedBy } from "@zashiki/shared";

import { fmtDuration } from "./status-footer.js";

export type StatsGroup = "files" | "commands" | "external" | "denials";

export type TimelineFilter = "all" | StatsGroup | "thinking";

export const TIMELINE_FILTERS: readonly TimelineFilter[] = [
  "all",
  "files",
  "commands",
  "external",
  "denials",
  "thinking",
];

/** A Summary row picked to narrow the Timeline to its events. */
export interface RowFilter {
  group: StatsGroup;
  key: string;
}

export interface FileRow {
  key: string;
  reads: number;
  edits: number;
}

export interface CommandRow {
  key: string;
  runs: number;
  failures: number;
}

export interface DomainRow {
  key: string;
  visits: number;
  tools: string[];
}

export interface DenialRow {
  key: string;
  count: number;
  deniedBy: SessionEventDeniedBy[];
}

export interface SessionStatsSummary {
  files: { rows: FileRow[]; reads: number; edits: number };
  commands: { rows: CommandRow[]; runs: number; failures: number };
  external: { rows: DomainRow[]; visits: number };
  denials: { rows: DenialRow[]; count: number };
}

function ranked<R extends { key: string }>(
  map: Map<string, R>,
  count: (row: R) => number,
): R[] {
  return [...map.values()].sort(
    (a, b) =>
      count(b) - count(a) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}

function rowFor<R>(map: Map<string, R>, key: string, create: () => R): R {
  let row = map.get(key);
  if (row === undefined) {
    row = create();
    map.set(key, row);
  }
  return row;
}

function addOnce<T>(list: T[], value: T): void {
  if (!list.includes(value)) list.push(value);
}

/** The tool a call reached a domain with: the program a shell command ran it through. */
export function externalTools(event: SessionEvent): string[] {
  if (event.via !== undefined && event.via.length > 0) return [...event.via];
  return [event.tool?.split("__").pop() ?? event.kind];
}

/** The Summary rows of `group` an event counts toward; empty when it is not in the group. */
function rowKeys(event: SessionEvent, group: StatsGroup): readonly string[] {
  switch (group) {
    case "files":
      return (event.kind === "read" || event.kind === "edit") && event.target
        ? [event.target]
        : [];
    case "commands":
      return event.kind === "command" && event.target ? [event.target] : [];
    case "external":
      return event.domains ?? [];
    case "denials":
      return event.outcome === "denied" ? [event.text] : [];
  }
}

function inGroup(event: SessionEvent, group: StatsGroup): boolean {
  return rowKeys(event, group).length > 0;
}

function inFilter(event: SessionEvent, filter: TimelineFilter): boolean {
  if (filter === "all") return true;
  if (filter === "thinking") return event.kind === "thinking";
  return inGroup(event, filter);
}

function inRow(event: SessionEvent, { group, key }: RowFilter): boolean {
  return rowKeys(event, group).includes(key);
}

export function summarize(
  events: readonly SessionEvent[],
): SessionStatsSummary {
  const files = new Map<string, FileRow>();
  const commands = new Map<string, CommandRow>();
  const domains = new Map<string, DomainRow>();
  const denials = new Map<string, DenialRow>();
  let reads = 0;
  let edits = 0;
  let runs = 0;
  let failures = 0;
  let visits = 0;
  let denialCount = 0;

  for (const event of events) {
    for (const key of rowKeys(event, "files")) {
      const row = rowFor(files, key, () => ({ key, reads: 0, edits: 0 }));
      if (event.kind === "read") {
        row.reads += 1;
        reads += 1;
      } else {
        row.edits += 1;
        edits += 1;
      }
    }
    for (const key of rowKeys(event, "commands")) {
      const row = rowFor(commands, key, () => ({ key, runs: 0, failures: 0 }));
      row.runs += 1;
      runs += 1;
      if (event.outcome === "failed") {
        row.failures += 1;
        failures += 1;
      }
    }
    for (const key of rowKeys(event, "external")) {
      const row = rowFor(domains, key, () => ({ key, visits: 0, tools: [] }));
      row.visits += 1;
      visits += 1;
      for (const tool of externalTools(event)) addOnce(row.tools, tool);
    }
    for (const key of rowKeys(event, "denials")) {
      const row = rowFor(denials, key, () => ({
        key,
        count: 0,
        deniedBy: [],
      }));
      row.count += 1;
      denialCount += 1;
      if (event.deniedBy !== undefined) addOnce(row.deniedBy, event.deniedBy);
    }
  }

  return {
    files: { rows: ranked(files, (r) => r.reads + r.edits), reads, edits },
    commands: { rows: ranked(commands, (r) => r.runs), runs, failures },
    external: { rows: ranked(domains, (r) => r.visits), visits },
    denials: { rows: ranked(denials, (r) => r.count), count: denialCount },
  };
}

export function timelineEvents(
  events: readonly SessionEvent[],
  filter: TimelineFilter,
  row: RowFilter | null,
): SessionEvent[] {
  return events.filter(
    (event) => inFilter(event, filter) && (row === null || inRow(event, row)),
  );
}

export function filterCounts(
  events: readonly SessionEvent[],
): Record<TimelineFilter, number> {
  const count = (filter: TimelineFilter) =>
    events.filter((event) => inFilter(event, filter)).length;
  return {
    all: events.length,
    files: count("files"),
    commands: count("commands"),
    external: count("external"),
    denials: count("denials"),
    thinking: count("thinking"),
  };
}

/** Whether a row can be opened to show the steps of the subagent it started. */
export function hasSteps(event: SessionEvent): boolean {
  return event.kind === "subagent" && event.agentId !== undefined;
}

/**
 * A subagent's steps after the time of the call that started it. A forked subagent's transcript opens
 * with a copy of the history up to and including that call, which is left out.
 */
export function subagentSteps(
  events: readonly SessionEvent[],
  calledAt: number,
): SessionEvent[] {
  return events.filter((event) => event.at > calledAt);
}

/** A run of failures of one command; `first` and `last` are the positions of its ends in the events. */
export interface RepeatedFailure {
  command: string;
  fullCommand: string;
  times: number;
  first: number;
  last: number;
}

export const REPEATED_FAILURE_TIMES = 3;

export const REPEATED_FAILURE_LIMIT = 3;

/**
 * Where the same command failed at least {@link REPEATED_FAILURE_TIMES} times with no other outcome
 * of it in between, newest first. A command still running neither ends a run nor adds to it.
 */
export function repeatedFailures(
  events: readonly SessionEvent[],
): RepeatedFailure[] {
  const open = new Map<string, RepeatedFailure>();
  const found: RepeatedFailure[] = [];
  const close = (command: string) => {
    const run = open.get(command);
    if (run !== undefined && run.times >= REPEATED_FAILURE_TIMES)
      found.push(run);
    open.delete(command);
  };
  events.forEach((event, position) => {
    if (event.kind !== "command" || event.outcome === undefined) return;
    if (event.outcome !== "failed") {
      close(event.text);
      return;
    }
    const run = rowFor(open, event.text, () => ({
      command: event.text,
      fullCommand: event.fullText ?? event.text,
      times: 0,
      first: position,
      last: position,
    }));
    run.times += 1;
    run.last = position;
  });
  for (const command of [...open.keys()]) close(command);
  return found.sort((a, b) => b.last - a.last).slice(0, REPEATED_FAILURE_LIMIT);
}

export function isHighlighted(event: SessionEvent): boolean {
  return event.outcome === "failed" || event.outcome === "denied";
}

const NOT_TOOL_CALLS: ReadonlySet<SessionEvent["kind"]> = new Set([
  "prompt",
  "thinking",
  "interrupt",
  "compaction",
]);

export function isRunning(event: SessionEvent): boolean {
  return !NOT_TOOL_CALLS.has(event.kind) && event.outcome === undefined;
}

export function fmtClock(at: number): string {
  const time = new Date(at);
  return [time.getHours(), time.getMinutes(), time.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

export function fmtEventDuration(ms: number): string {
  return ms < 1_000 ? `${Math.max(0, Math.round(ms))}ms` : fmtDuration(ms);
}
