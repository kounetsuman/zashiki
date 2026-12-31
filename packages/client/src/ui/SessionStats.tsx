import type { SessionEvent } from "@zashiki/shared";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  filterCounts,
  fmtClock,
  fmtEventDuration,
  hasSteps,
  isHighlighted,
  isRunning,
  type RepeatedFailure,
  type RowFilter,
  repeatedFailures,
  type StatsGroup,
  subagentSteps,
  summarize,
  TIMELINE_FILTERS,
  type TimelineFilter,
  timelineEvents,
} from "../session/session-stats.js";
import { fmtTokens } from "../session/status-footer.js";
import "./SessionStats.css";
import { type EventsLoader, useSubagentSteps } from "./useSessionStats.js";

const FILTER_LABEL_KEYS: Record<TimelineFilter, string> = {
  all: "sessionStats.filterAll",
  files: "sessionStats.filterFiles",
  commands: "sessionStats.filterCommands",
  external: "sessionStats.filterExternal",
  denials: "sessionStats.filterDenials",
  thinking: "sessionStats.filterThinking",
};

export interface SessionStatsSummaryProps {
  /** `null` until the first answer arrives. */
  events: readonly SessionEvent[] | null;
  /** Picking a row shows the Timeline narrowed to it. */
  onPick(row: RowFilter): void;
  onCopy(text: string): void;
  onOpenLinks(): void;
}

/** What the current Claude Session did, as per-group counts. */
export function SessionStatsSummary({
  events,
  onPick,
  onCopy,
  onOpenLinks,
}: SessionStatsSummaryProps) {
  return (
    <StatsBody events={events}>
      {(loaded) => (
        <Summary
          events={loaded}
          onPick={onPick}
          onCopy={onCopy}
          onOpenLinks={onOpenLinks}
        />
      )}
    </StatsBody>
  );
}

export interface SessionStatsTimelineProps {
  /** `null` until the first answer arrives. */
  events: readonly SessionEvent[] | null;
  filter: TimelineFilter;
  row: RowFilter | null;
  onFilter(filter: TimelineFilter): void;
  onClearRow(): void;
  /** Copies a row's untruncated text. */
  onCopy(text: string): void;
  /** Fetches a subagent's own steps by its agent id; without it no subagent row opens. */
  loadSteps?: EventsLoader;
  /**
   * A row to scroll to once the events are shown, only while the event in its position is still that
   * one; `onWentToRow` says it was taken.
   */
  goToRow?: TimelineRowRequest | null;
  onWentToRow?(): void;
}

export interface TimelineRowRequest extends Pick<SessionEvent, "at" | "kind"> {
  position: number;
}

/** The current Claude Session's activity in time order, narrowed by a filter or a Summary row. */
export function SessionStatsTimeline({
  events,
  ...rest
}: SessionStatsTimelineProps) {
  return (
    <StatsBody events={events}>
      {(loaded) => <Timeline events={loaded} {...rest} />}
    </StatsBody>
  );
}

function StatsBody({
  events,
  children,
}: {
  events: readonly SessionEvent[] | null;
  children(events: readonly SessionEvent[]): ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="sst-body">
      {events === null ? (
        <p className="sst-empty">{t("common.loading")}</p>
      ) : events.length === 0 ? (
        <p className="sst-empty">{t("sessionStats.empty")}</p>
      ) : (
        children(events)
      )}
    </div>
  );
}

interface CardRow {
  key: string;
  counters: ReactNode;
}

function SummaryCard({
  group,
  label,
  totals,
  rows,
  onPick,
  onCopy,
  footer,
}: {
  group: StatsGroup;
  label: string;
  totals: string[];
  rows: CardRow[];
  onPick(row: RowFilter): void;
  onCopy(text: string): void;
  footer?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <section className={`sst-card sst-card-${group}`} aria-label={label}>
      <header className="sst-card-header">
        <h3 className="sst-card-title">{label}</h3>
        <span className="sst-card-totals">{totals.join(" · ")}</span>
      </header>
      {rows.length === 0 ? (
        <p className="sst-card-empty">{t("sessionStats.noRows")}</p>
      ) : (
        <ul className="sst-rows">
          {rows.map(({ key, counters }) => (
            <li key={key} className="sst-row-item">
              <button
                type="button"
                className="sst-row"
                onClick={() => onPick({ group, key })}
              >
                <span className="sst-row-key" title={key}>
                  {key}
                </span>
                <span className="sst-row-counters">{counters}</span>
              </button>
              <CopyButton text={key} onCopy={onCopy} />
            </li>
          ))}
        </ul>
      )}
      {footer}
    </section>
  );
}

function CopyButton({
  text,
  label = text,
  onCopy,
}: {
  text: string;
  label?: string;
  onCopy(text: string): void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="sst-copy"
      aria-label={t("sessionStats.copyRow", { text: label })}
      title={t("sessionStats.copy")}
      onClick={() => onCopy(text)}
    >
      <span className="material-symbols-outlined" aria-hidden="true">
        content_copy
      </span>
    </button>
  );
}

function Counter({ text, bad = false }: { text: string; bad?: boolean }) {
  return (
    <span className={bad ? "sst-counter sst-counter-bad" : "sst-counter"}>
      {text}
    </span>
  );
}

function Summary({
  events,
  onPick,
  onCopy,
  onOpenLinks,
}: {
  events: readonly SessionEvent[];
  onPick(row: RowFilter): void;
  onCopy(text: string): void;
  onOpenLinks(): void;
}) {
  const { t } = useTranslation();
  const { files, commands, external, denials } = useMemo(
    () => summarize(events),
    [events],
  );
  return (
    <div className="sst-summary">
      <SummaryCard
        group="files"
        label={t("sessionStats.groupFiles")}
        totals={[
          t("sessionStats.files", { count: files.rows.length }),
          t("sessionStats.reads", { count: files.reads }),
          t("sessionStats.edits", { count: files.edits }),
        ]}
        rows={files.rows.map((r) => ({
          key: r.key,
          counters: (
            <>
              <Counter text={t("sessionStats.reads", { count: r.reads })} />
              <Counter text={t("sessionStats.edits", { count: r.edits })} />
            </>
          ),
        }))}
        onPick={onPick}
        onCopy={onCopy}
      />
      <SummaryCard
        group="commands"
        label={t("sessionStats.groupCommands")}
        totals={[
          t("sessionStats.commands", { count: commands.rows.length }),
          t("sessionStats.runs", { count: commands.runs }),
          t("sessionStats.failures", { count: commands.failures }),
        ]}
        rows={commands.rows.map((r) => ({
          key: r.key,
          counters: (
            <>
              <Counter text={t("sessionStats.runs", { count: r.runs })} />
              {r.failures > 0 && (
                <Counter
                  text={t("sessionStats.failures", { count: r.failures })}
                  bad
                />
              )}
            </>
          ),
        }))}
        onPick={onPick}
        onCopy={onCopy}
      />
      <SummaryCard
        group="external"
        label={t("sessionStats.groupExternal")}
        totals={[
          t("sessionStats.domains", { count: external.rows.length }),
          t("sessionStats.visits", { count: external.visits }),
        ]}
        rows={external.rows.map((r) => ({
          key: r.key,
          counters: (
            <>
              <Counter text={r.tools.join(", ")} />
              <Counter text={t("sessionStats.visits", { count: r.visits })} />
            </>
          ),
        }))}
        onPick={onPick}
        onCopy={onCopy}
        footer={
          <button type="button" className="sst-card-link" onClick={onOpenLinks}>
            {t("sessionStats.allLinks")}
          </button>
        }
      />
      <SummaryCard
        group="denials"
        label={t("sessionStats.groupDenials")}
        totals={[t("sessionStats.denials", { count: denials.count })]}
        rows={denials.rows.map((r) => ({
          key: r.key,
          counters: (
            <>
              {r.deniedBy.map((by) => (
                <Counter key={by} text={t(`sessionStats.deniedBy.${by}`)} />
              ))}
              <Counter
                text={t("sessionStats.denials", { count: r.count })}
                bad
              />
            </>
          ),
        }))}
        onPick={onPick}
        onCopy={onCopy}
      />
    </div>
  );
}

function Timeline({
  events,
  filter,
  row,
  onFilter,
  onClearRow,
  onCopy,
  loadSteps,
  goToRow = null,
  onWentToRow,
}: Omit<SessionStatsTimelineProps, "events"> & {
  events: readonly SessionEvent[];
}) {
  const { t } = useTranslation();
  const counts = useMemo(() => filterCounts(events), [events]);
  const shown = useMemo(() => {
    const kept = new Set(timelineEvents(events, filter, row));
    return events.flatMap((event, position) =>
      kept.has(event) ? [{ event, position }] : [],
    );
  }, [events, filter, row]);
  const failures = useMemo(() => repeatedFailures(events), [events]);
  const listRef = useRef<HTMLOListElement>(null);
  const [goTo, setGoTo] = useState<number | null>(null);
  useEffect(() => {
    if (goToRow === null) return;
    const event = events[goToRow.position];
    if (event === undefined) return;
    if (event.at === goToRow.at && event.kind === goToRow.kind)
      setGoTo(goToRow.position);
    onWentToRow?.();
  }, [goToRow, events, onWentToRow]);
  useEffect(() => {
    if (goTo === null) return;
    const index = shown.findIndex(({ position }) => position === goTo);
    listRef.current?.children[index]?.scrollIntoView({ block: "start" });
    setGoTo(null);
  }, [goTo, shown]);
  return (
    <div className="sst-timeline">
      <div
        className="sst-chips"
        role="toolbar"
        aria-label={t("sessionStats.filters")}
      >
        {TIMELINE_FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            className="sst-chip"
            aria-pressed={f === filter && row === null}
            onClick={() => onFilter(f)}
          >
            {t(FILTER_LABEL_KEYS[f])}
            <span className="sst-chip-count">{counts[f]}</span>
          </button>
        ))}
        {row !== null && (
          <button
            type="button"
            className="sst-chip sst-chip-row"
            aria-pressed="true"
            aria-label={t("sessionStats.removeRowFilter", { key: row.key })}
            onClick={onClearRow}
          >
            <span className="sst-chip-row-key">{row.key}</span>
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        )}
      </div>
      <RepeatedFailureNotices
        failures={failures}
        onGo={(position) => {
          onFilter("all");
          setGoTo(position);
        }}
      />
      {shown.length === 0 ? (
        <p className="sst-empty">{t("sessionStats.noEvents")}</p>
      ) : (
        <ol className="sst-events" ref={listRef}>
          {shown.map(({ event, position }) => (
            <TimelineRow
              key={`${event.at}-${position}`}
              event={event}
              onCopy={onCopy}
              loadSteps={loadSteps}
            />
          ))}
        </ol>
      )}
    </div>
  );
}

function RepeatedFailureNotices({
  failures,
  onGo,
}: {
  failures: readonly RepeatedFailure[];
  onGo(position: number): void;
}) {
  const { t } = useTranslation();
  if (failures.length === 0) return null;
  return (
    <ul className="sst-notices" aria-label={t("sessionStats.repeatedFailures")}>
      {failures.map(({ command, fullCommand, times, first }) => (
        <li key={first} className="sst-notice">
          <RepeatedFailureText
            command={command}
            fullCommand={fullCommand}
            times={times}
          />
          <button
            type="button"
            className="sst-notice-go"
            aria-label={t("sessionStats.goToRowOf", { command })}
            onClick={() => onGo(first)}
          >
            {t("sessionStats.goToRow")}
          </button>
        </li>
      ))}
    </ul>
  );
}

const COMMAND_SLOT = "\u0000";

function RepeatedFailureText({
  command,
  fullCommand,
  times,
}: {
  command: string;
  fullCommand: string;
  times: number;
}) {
  const { t } = useTranslation();
  const [before, after] = t("sessionStats.repeatedFailure", {
    command: COMMAND_SLOT,
    times,
  }).split(COMMAND_SLOT);
  return (
    <span className="sst-notice-text">
      {before}
      <code className="sst-notice-command" title={fullCommand}>
        {command}
      </code>
      {after}
    </span>
  );
}

function TimelineRow({
  event,
  onCopy,
  loadSteps,
}: {
  event: SessionEvent;
  onCopy(text: string): void;
  loadSteps?: EventsLoader;
}) {
  const { t } = useTranslation();
  if (event.kind === "compaction") {
    return <li className="sst-divider">{compactionLabel(event, t)}</li>;
  }
  if (event.kind === "thinking") {
    return <ThinkingRow event={event} onCopy={onCopy} />;
  }
  if (loadSteps !== undefined && hasSteps(event)) {
    return <SubagentRow event={event} onCopy={onCopy} loadSteps={loadSteps} />;
  }
  return (
    <li className={eventClasses(event)}>
      <span className="sst-time">{fmtClock(event.at)}</span>
      <span className="sst-kind">{t(`sessionStats.kind.${event.kind}`)}</span>
      <span className="sst-text" title={event.text}>
        {event.text}
      </span>
      <span className="sst-meta">{eventMeta(event, t)}</span>
      <CopyButton text={event.fullText ?? event.text} onCopy={onCopy} />
    </li>
  );
}

function eventClasses(event: SessionEvent): string {
  const classes = ["sst-event", `sst-kind-${event.kind}`];
  if (isHighlighted(event)) classes.push("sst-event-flagged");
  if (event.outcome === "interrupted") classes.push("sst-event-interrupted");
  return classes.join(" ");
}

function SubagentRow({
  event,
  onCopy,
  loadSteps,
}: {
  event: SessionEvent;
  onCopy(text: string): void;
  loadSteps: EventsLoader;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const time = fmtClock(event.at);
  const kind = t("sessionStats.kind.subagent");
  return (
    <li className={eventClasses(event)}>
      <button
        type="button"
        className="sst-row-toggle"
        aria-expanded={open}
        aria-label={`${time} ${kind} ${event.text}`}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="sst-time">{time}</span>
        <span className="sst-kind">{kind}</span>
        <span className="sst-steps-cell">
          <span
            className="material-symbols-outlined sst-steps-marker"
            aria-hidden="true"
          >
            {open ? "expand_more" : "chevron_right"}
          </span>
          <span className="sst-text" title={event.text}>
            {event.text}
          </span>
        </span>
        <span className="sst-meta">{eventMeta(event, t)}</span>
      </button>
      <CopyButton
        text={event.fullText ?? event.text}
        label={event.text}
        onCopy={onCopy}
      />
      {open && event.agentId !== undefined && (
        <SubagentSteps
          agentId={event.agentId}
          calledAt={event.at}
          label={event.text}
          onCopy={onCopy}
          loadSteps={loadSteps}
        />
      )}
    </li>
  );
}

function SubagentSteps({
  agentId,
  calledAt,
  label,
  onCopy,
  loadSteps,
}: {
  agentId: string;
  calledAt: number;
  label: string;
  onCopy(text: string): void;
  loadSteps: EventsLoader;
}) {
  const { t } = useTranslation();
  const { events, failed } = useSubagentSteps(loadSteps, agentId);
  const steps = useMemo(
    () =>
      events === null
        ? null
        : subagentSteps(events, calledAt).map((step, position) => ({
            step,
            key: `${step.at}-${position}`,
          })),
    [events, calledAt],
  );
  if (steps === null) {
    return (
      <p className="sst-steps-empty">
        {t(failed ? "sessionStats.stepsFailed" : "common.loading")}
      </p>
    );
  }
  if (steps.length === 0) {
    return <p className="sst-steps-empty">{t("sessionStats.noSteps")}</p>;
  }
  return (
    <ol
      className="sst-events sst-steps"
      aria-label={t("sessionStats.stepsOf", { text: label })}
    >
      {steps.map(({ step, key }) => (
        <TimelineRow
          key={key}
          event={step}
          onCopy={onCopy}
          loadSteps={loadSteps}
        />
      ))}
    </ol>
  );
}

function ThinkingRow({
  event,
  onCopy,
}: {
  event: SessionEvent;
  onCopy(text: string): void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const whole = event.fullText ?? event.text;
  const time = fmtClock(event.at);
  const kind = t("sessionStats.kind.thinking");
  return (
    <li className="sst-event sst-kind-thinking">
      <button
        type="button"
        className="sst-thinking"
        aria-expanded={open}
        aria-label={`${time} ${kind} ${event.text}`}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="sst-time">{time}</span>
        <span className="sst-kind">{kind}</span>
        <span className="sst-text" title={event.text}>
          {event.text}
        </span>
      </button>
      <CopyButton text={whole} label={event.text} onCopy={onCopy} />
      {open && <div className="sst-full-text">{whole}</div>}
    </li>
  );
}

function eventMeta(event: SessionEvent, t: (key: string) => string): string {
  if (isRunning(event)) return t("sessionStats.running");
  const parts: string[] = [];
  if (event.outcome === "denied" && event.deniedBy !== undefined)
    parts.push(t(`sessionStats.deniedBy.${event.deniedBy}`));
  if (event.outcome === "failed") parts.push(t("sessionStats.failed"));
  if (event.outcome === "interrupted")
    parts.push(t("sessionStats.interrupted"));
  if (event.durationMs !== undefined)
    parts.push(fmtEventDuration(event.durationMs));
  return parts.join(" · ");
}

function compactionLabel(
  { preTokens, postTokens }: SessionEvent,
  t: (key: string, options?: Record<string, string>) => string,
): string {
  if (preTokens !== undefined && postTokens !== undefined)
    return t("sessionStats.compacted", {
      pre: fmtTokens(preTokens),
      post: fmtTokens(postTokens),
    });
  if (preTokens !== undefined)
    return t("sessionStats.compactedFrom", { pre: fmtTokens(preTokens) });
  if (postTokens !== undefined)
    return t("sessionStats.compactedTo", { post: fmtTokens(postTokens) });
  return t("sessionStats.compactedBare");
}
