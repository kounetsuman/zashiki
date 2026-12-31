import type { SessionSearchHit } from "@zashiki/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { CockpitTerminalsApi } from "../api/cockpit-terminals.js";
import {
  matchedText,
  sessionSearchQuery,
  titledSearchGroups,
} from "../session/session-search.js";
import { fmtClock } from "../session/session-stats.js";
import { useModalEscape } from "./useModalEscape.js";
import { useSessionSearch } from "./useSessionSearch.js";
import "./QuickOpen.css";
import "./SessionSearch.css";

export interface SessionSearchProps {
  api: Pick<CockpitTerminalsApi, "search">;
  /** The title the app shows for a Cockpit Terminal, or `undefined` for one it does not list. */
  titleOf(cockpitTerminalId: string): string | undefined;
  /** Opens a terminal's Timeline at the hit's event. */
  onOpen(cockpitTerminalId: string, hit: SessionSearchHit): void;
  onClose(): void;
}

const EDITING_KEYS = new Set(["a", "c", "v", "x", "z"]);

/** Keeps the app's window-level Cmd shortcuts from firing behind the window while it is open. */
function useShieldAppShortcuts(): void {
  useEffect(() => {
    const shield = (e: KeyboardEvent): void => {
      if (!e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key.length === 1 && !EDITING_KEYS.has(key))
        e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", shield, true);
    return () => window.removeEventListener("keydown", shield, true);
  }, []);
}

/** Searches the Timelines of the open Cockpit Terminals' Claude Sessions, as a picker window. */
export function SessionSearch({
  api,
  titleOf,
  onOpen,
  onClose,
}: SessionSearchProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);

  useModalEscape(onClose);
  useShieldAppShortcuts();
  useEffect(() => inputRef.current?.focus(), []);

  const query = sessionSearchQuery(input);
  const answer = useSessionSearch(api, query);
  const groups = useMemo(
    () =>
      answer?.terminals == null
        ? []
        : titledSearchGroups(answer.terminals, titleOf),
    [answer, titleOf],
  );
  const rows = useMemo(
    () =>
      groups.flatMap(({ cockpitTerminalId, hits }) =>
        hits.map((hit) => ({ cockpitTerminalId, hit })),
      ),
    [groups],
  );
  const firstIndexOf = useMemo(() => {
    let next = 0;
    return groups.map((group) => {
      const first = next;
      next += group.hits.length;
      return first;
    });
  }, [groups]);

  const [selectionAnswer, setSelectionAnswer] = useState(answer);
  if (selectionAnswer !== answer) {
    setSelectionAnswer(answer);
    setSelected(0);
  }

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${selected}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const answered = answer !== null && answer.query === query;

  const commit = (index: number): void => {
    const row = rows[index];
    if (answered && row !== undefined) onOpen(row.cockpitTerminalId, row.hit);
  };

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((i) => Math.min(i + 1, rows.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      commit(selected);
    }
  };

  const status =
    query === null || !answered
      ? null
      : answer.terminals === null
        ? t("sessionSearch.failed")
        : groups.length === 0
          ? t("sessionSearch.noMatches")
          : null;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: overlay only captures outside clicks (Escape is handled by useModalEscape)
    // biome-ignore lint/a11y/noStaticElementInteractions: receiver for outside clicks, not an interactive widget
    <div className="quickopen-backdrop" onClick={onClose}>
      <div
        className="quickopen-box"
        role="dialog"
        aria-modal="true"
        aria-label={t("sessionSearch.ariaLabel")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== "Escape") e.stopPropagation();
        }}
      >
        <input
          ref={inputRef}
          className="quickopen-input"
          type="text"
          aria-label={t("sessionSearch.ariaLabel")}
          placeholder={t("sessionSearch.placeholder")}
          autoCorrect="off"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {status !== null && <div className="quickopen-empty">{status}</div>}
        {query !== null && groups.length > 0 && (
          <div className="quickopen-list" ref={listRef}>
            {groups.map((group, groupIndex) => (
              <section
                key={group.cockpitTerminalId}
                className="session-search-group"
                aria-label={group.title}
              >
                <h3 className="session-search-title" title={group.title}>
                  {group.title}
                </h3>
                {group.hits.map((hit, hitIndex) => {
                  const index = (firstIndexOf[groupIndex] ?? 0) + hitIndex;
                  const { before, match, after } = matchedText(
                    hit.event,
                    query,
                  );
                  return (
                    <button
                      type="button"
                      key={hit.position}
                      className="quickopen-row session-search-row"
                      data-index={index}
                      data-selected={index === selected ? "true" : "false"}
                      onMouseMove={(e) => {
                        const prev = lastPointer.current;
                        if (prev?.x === e.clientX && prev.y === e.clientY)
                          return;
                        lastPointer.current = { x: e.clientX, y: e.clientY };
                        setSelected(index);
                      }}
                      onClick={() => commit(index)}
                    >
                      <span className="session-search-time">
                        {fmtClock(hit.event.at)}
                      </span>
                      <span className="session-search-kind">
                        {t(`sessionStats.kind.${hit.event.kind}`)}
                      </span>
                      <span className="session-search-text">
                        {before}
                        {match !== "" && (
                          <mark className="quickopen-hit">{match}</mark>
                        )}
                        {after}
                      </span>
                    </button>
                  );
                })}
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
