import type { StallReason } from "@zashiki/shared";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { formatAgo } from "../session/background-task-rows.js";
import type { SessionInfoPaneLine } from "../session/session-info-pane.js";
import { useNow } from "./useNow.js";

import "./SessionInfoPane.css";

export interface SessionInfoPaneProps {
  lines: readonly SessionInfoPaneLine[];
  /** The clock a quiet subagent's quiet time is measured against; defaults to a ticking one. */
  nowMs?: number;
}

const QUIET_CLOCK_MS = 10_000;

function useReasonText(): (reason: StallReason) => string {
  const { t } = useTranslation();
  return (reason) => {
    switch (reason.kind) {
      case "quiet":
        return t("sessionInfo.pane.quiet", { age: formatAgo(reason.quietMs) });
      case "repeat":
        return t("sessionInfo.pane.repeat", { count: reason.count });
      case "launch_age":
        return t("sessionInfo.pane.launchAge", {
          age: formatAgo(reason.ageMs),
        });
    }
  };
}

function Line({
  icon,
  variant,
  children,
  meta,
}: {
  icon: string;
  variant?: "attention" | "more";
  children: ReactNode;
  meta?: string;
}) {
  return (
    <li
      className={variant === undefined ? "sip-line" : `sip-line sip-${variant}`}
    >
      <span className="material-symbols-outlined sip-icon" aria-hidden="true">
        {icon}
      </span>
      {children}
      {meta !== undefined && <span className="sip-meta">{meta}</span>}
    </li>
  );
}

/** The three-line pane under the session list; it keeps its height when it has nothing to show. */
export function SessionInfoPane({ lines, nowMs }: SessionInfoPaneProps) {
  const { t } = useTranslation();
  const tick = useNow(QUIET_CLOCK_MS);
  const now = nowMs ?? tick;
  const reasonText = useReasonText();
  const render = (line: SessionInfoPaneLine) => {
    switch (line.kind) {
      case "approval":
        return (
          <Line key={line.key} icon="lock" variant="attention">
            <span className="sip-label">
              {line.tool === "Bash"
                ? t("sessionInfo.pane.approvalBash")
                : t("sessionInfo.pane.approval", { tool: line.tool })}
            </span>
            {line.target !== undefined && (
              <code className="sip-command" title={line.target}>
                {line.target}
              </code>
            )}
          </Line>
        );
      case "question": {
        const question = t("sessionInfo.pane.questionText", {
          text: line.text,
        });
        return (
          <Line key={line.key} icon="help" variant="attention">
            <span className="sip-label">{t("sessionInfo.pane.question")}</span>
            <span className="sip-text" title={question}>
              {question}
            </span>
          </Line>
        );
      }
      case "quietSubagent": {
        const label = line.label ?? t("sessionInfo.pane.unnamedSubagent");
        return (
          <Line
            key={line.key}
            icon="hourglass_empty"
            variant="attention"
            meta={t("sessionInfo.pane.subagentQuiet", {
              age: formatAgo(Math.max(0, now - line.quietSince)),
            })}
          >
            <span className="sip-text" title={label}>
              {t("sessionInfo.pane.subagentLabel", { label })}
            </span>
          </Line>
        );
      }
      case "stalledShell":
        return (
          <Line
            key={line.key}
            icon="terminal"
            variant="attention"
            meta={reasonText(line.reason)}
          >
            <code className="sip-command" title={line.command}>
              {line.command}
            </code>
          </Line>
        );
      case "subagentProgress":
        return (
          <Line key={line.key} icon="robot_2">
            <span className="sip-progress-label">
              {t("sessionInfo.pane.subagentProgress", {
                done: line.done,
                total: line.total,
              })}
            </span>
            <progress
              className="sip-progress"
              value={line.done}
              max={Math.max(1, line.total)}
            />
          </Line>
        );
      case "shell":
        return (
          <Line
            key={line.key}
            icon="terminal"
            {...(line.runningMs !== undefined && {
              meta: formatAgo(line.runningMs),
            })}
          >
            <code className="sip-command" title={line.command}>
              {line.command}
            </code>
          </Line>
        );
      case "more":
        return (
          <Line key={line.key} icon="more_horiz" variant="more">
            <span className="sip-text">
              {t("sessionInfo.pane.more", { count: line.count })}
            </span>
          </Line>
        );
    }
  };
  return (
    <section
      className="session-info-pane"
      aria-label={t("sessionInfo.pane.label")}
    >
      <ul className="sip-lines">{lines.map(render)}</ul>
    </section>
  );
}
