import { useTranslation } from "react-i18next";

import { Tooltip } from "./Tooltip.js";
import type { SessionInfoTab } from "./useSessionInfoTab.js";

import "./SessionInfoToolbar.css";

export interface SessionInfoToolbarProps {
  /** The tabs this session can show, in toolbar order; a tab left out has no button. */
  tabs: readonly SessionInfoTab[];
  /** Count shown as a badge on a tab's button; a tab without one, or at zero, shows no badge. */
  counts: Partial<Record<SessionInfoTab, number>>;
  /** Whether a commit is not pushed yet, which marks the commits badge. */
  unpushedCommit: boolean;
  /** The tab showing in the Session Info View, or `null` while it is closed. */
  openTab: SessionInfoTab | null;
  onOpen(tab: SessionInfoTab): void;
}

export const SESSION_INFO_ICONS: Record<SessionInfoTab, string> = {
  links: "link",
  images: "image",
  pastedTexts: "content_paste",
  commits: "commit",
  stats: "query_stats",
  timeline: "timeline",
};

/** The row under the session list that opens the Session Info View on one of its tabs. */
export function SessionInfoToolbar({
  tabs,
  counts,
  unpushedCommit,
  openTab,
  onOpen,
}: SessionInfoToolbarProps) {
  const { t } = useTranslation();
  return (
    <div
      className="session-info-toolbar"
      role="toolbar"
      aria-label={t("sessionInfo.toolbar")}
    >
      {tabs.map((tab) => {
        const count = counts[tab] ?? 0;
        const attention = tab === "commits" && unpushedCommit;
        const label = t(`sessionInfo.${tab}`);
        return (
          <Tooltip
            key={tab}
            align="end"
            label={
              attention ? `${label} · ${t("sessionInfo.notPushed")}` : label
            }
          >
            <button
              type="button"
              className="sit-button"
              aria-label={label}
              aria-pressed={openTab === tab}
              onClick={() => onOpen(tab)}
            >
              <span
                className="material-symbols-outlined sit-icon"
                aria-hidden="true"
              >
                {SESSION_INFO_ICONS[tab]}
              </span>
              {count > 0 && (
                <span
                  className={
                    attention ? "sit-badge sit-badge-attention" : "sit-badge"
                  }
                  data-testid={`session-info-badge-${tab}`}
                >
                  {count}
                </span>
              )}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
