import type { StallReason } from "@zashiki/shared";
import { useTranslation } from "react-i18next";

import { formatAgo } from "../session/background-task-rows.js";
import type { SessionInfoPaneLine } from "../session/session-info-pane.js";

import "./SessionInfoPane.css";

export interface SessionInfoPaneProps {
  lines: readonly SessionInfoPaneLine[];
}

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

/** The three-line pane under the session list; it keeps its height when it has nothing to show. */
export function SessionInfoPane({ lines }: SessionInfoPaneProps) {
  const { t } = useTranslation();
  const reasonText = useReasonText();
  return (
    <section
      className="session-info-pane"
      aria-label={t("sessionInfo.pane.label")}
    >
      <ul className="sip-lines">
        {lines.map((line) =>
          line.kind === "more" ? (
            <li key="more" className="sip-line sip-more">
              <span
                className="material-symbols-outlined sip-icon"
                aria-hidden="true"
              >
                more_horiz
              </span>
              <span className="sip-text">
                {t("sessionInfo.pane.more", { count: line.count })}
              </span>
            </li>
          ) : (
            <li
              key={line.taskId}
              className={
                line.kind === "stalledShell"
                  ? "sip-line sip-stalled"
                  : "sip-line"
              }
            >
              <span
                className="material-symbols-outlined sip-icon"
                aria-hidden="true"
              >
                terminal
              </span>
              <code className="sip-command" title={line.command}>
                {line.command}
              </code>
              {line.kind === "stalledShell" ? (
                <span className="sip-meta">{reasonText(line.reason)}</span>
              ) : (
                line.runningMs !== undefined && (
                  <span className="sip-meta">{formatAgo(line.runningMs)}</span>
                )
              )}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}
