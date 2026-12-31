import type {
  PastedText,
  SessionCommit,
  SessionCommitsResponse,
  SessionEvent,
  SessionImage,
  SessionLink,
} from "@zashiki/shared";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { RowFilter, TimelineFilter } from "../session/session-stats.js";
import { Modal } from "./Modal.js";
import { SessionCommitsSection } from "./SessionCommitsSection.js";
import { SessionImagesSection } from "./SessionImagesSection.js";
import { SESSION_INFO_ICONS } from "./SessionInfoToolbar.js";
import { SessionLinksSection } from "./SessionLinksSection.js";
import { SessionPastedTextsSection } from "./SessionPastedTextsSection.js";
import { SessionStatsSummary, SessionStatsTimeline } from "./SessionStats.js";
import type { SessionInfoTab } from "./useSessionInfoTab.js";
import type { EventsLoader } from "./useSessionStats.js";

import "./SessionInfoModal.css";

export interface SessionInfoModalProps {
  /** Another Cockpit Terminal starts the Timeline over, unfiltered. */
  cockpitTerminalId: string;
  /** The Cockpit Terminal's display title, shown beside the modal title. */
  sessionTitle: string;
  /** The tabs this session can show, in order. */
  tabs: readonly SessionInfoTab[];
  counts: Partial<Record<SessionInfoTab, number>>;
  tab: SessionInfoTab;
  onTab(tab: SessionInfoTab): void;
  onClose(): void;

  links: readonly SessionLink[];
  faviconUrl?: (origin: string) => string;
  onCopyLink(url: string): void;

  images: readonly SessionImage[];
  imageUrl?: (key: string) => string;
  onOpenImage(image: SessionImage): void;

  pastedTexts: readonly PastedText[];
  onCopyPastedText(pastedText: PastedText): void;
  onOpenPastedText(pastedText: PastedText): void;

  commits: SessionCommitsResponse;
  onCopyCommit(commit: SessionCommit): void;
  onOpenCommit(commit: SessionCommit): void;

  /** `null` until the first answer arrives. */
  statsEvents: readonly SessionEvent[] | null;
  /** Copies a stats row's whole text: its key on Stats, its untruncated text on the Timeline. */
  onCopyStatsRow(text: string): void;
  /** Fetches a subagent's own steps by its agent id, for opening its Timeline row. */
  loadSubagentSteps?: EventsLoader;
  /** A Timeline row to show every row and scroll to; a new request each time. */
  timelineRowRequest?: TimelineRowRequest | null;
  onWentToTimelineRow?(): void;
}

export interface TimelineRowRequest {
  position: number;
}

/**
 * What the active Claude Session has gathered, one tab each: its links, images, pasted texts,
 * commits, stats and timeline. Picking a Stats row moves to the Timeline narrowed to that row.
 */
export function SessionInfoModal(props: SessionInfoModalProps) {
  return <SessionInfoView key={props.cockpitTerminalId} {...props} />;
}

function SessionInfoView({
  sessionTitle,
  tabs,
  counts,
  tab,
  onTab,
  onClose,
  ...sections
}: SessionInfoModalProps) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const [row, setRow] = useState<RowFilter | null>(null);
  const [takenRequest, setTakenRequest] = useState<TimelineRowRequest | null>(
    null,
  );
  const { timelineRowRequest = null } = sections;
  if (timelineRowRequest !== null && timelineRowRequest !== takenRequest) {
    setTakenRequest(timelineRowRequest);
    setFilter("all");
    setRow(null);
  }

  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takenRequest !== null)
      tabsRef.current?.closest<HTMLElement>('[role="dialog"]')?.focus();
  }, [takenRequest]);

  const showRow = (picked: RowFilter) => {
    setRow(picked);
    setFilter(picked.group);
    onTab("timeline");
  };

  return (
    <Modal
      title={t("sessionInfo.title")}
      closeLabel={t("common.close")}
      onClose={onClose}
      className="session-info-modal"
      headerContent={
        <span className="sim-session-title" title={sessionTitle}>
          {sessionTitle}
        </span>
      }
    >
      <div
        ref={tabsRef}
        className="sim-tabs"
        role="tablist"
        aria-label={t("sessionInfo.tabs")}
      >
        {tabs.map((each) => {
          const count = counts[each];
          return (
            <button
              key={each}
              type="button"
              role="tab"
              className="sim-tab"
              aria-selected={each === tab}
              onClick={() => onTab(each)}
            >
              <span
                className="material-symbols-outlined sim-tab-icon"
                aria-hidden="true"
              >
                {SESSION_INFO_ICONS[each]}
              </span>
              {t(`sessionInfo.${each}`)}
              {count !== undefined && (
                <span className="sim-tab-count">{count}</span>
              )}
            </button>
          );
        })}
      </div>
      <div className="sim-body scrollbar-persistent" role="tabpanel">
        <TabBody
          tab={tab}
          filter={filter}
          row={row}
          onFilter={(picked) => {
            setFilter(picked);
            setRow(null);
          }}
          onClearRow={() => setRow(null)}
          onPickRow={showRow}
          onOpenLinks={() => onTab("links")}
          {...sections}
        />
      </div>
    </Modal>
  );
}

type Sections = Omit<
  SessionInfoModalProps,
  | "cockpitTerminalId"
  | "sessionTitle"
  | "tabs"
  | "counts"
  | "tab"
  | "onTab"
  | "onClose"
>;

function TabBody({
  tab,
  filter,
  row,
  onFilter,
  onClearRow,
  onPickRow,
  onOpenLinks,
  ...s
}: Sections & {
  tab: SessionInfoTab;
  filter: TimelineFilter;
  row: RowFilter | null;
  onFilter(filter: TimelineFilter): void;
  onClearRow(): void;
  onPickRow(row: RowFilter): void;
  onOpenLinks(): void;
}) {
  switch (tab) {
    case "links":
      return (
        <SessionLinksSection
          links={s.links}
          faviconUrl={s.faviconUrl}
          onCopy={s.onCopyLink}
        />
      );
    case "images":
      return s.imageUrl === undefined ? null : (
        <SessionImagesSection
          images={s.images}
          imageUrl={s.imageUrl}
          onOpen={s.onOpenImage}
        />
      );
    case "pastedTexts":
      return (
        <SessionPastedTextsSection
          pastedTexts={s.pastedTexts}
          onCopy={s.onCopyPastedText}
          onOpen={s.onOpenPastedText}
        />
      );
    case "commits":
      return (
        <SessionCommitsSection
          commits={s.commits.commits}
          pullRequest={s.commits.pullRequest}
          onCopy={s.onCopyCommit}
          onOpen={s.onOpenCommit}
        />
      );
    case "stats":
      return (
        <SessionStatsSummary
          events={s.statsEvents}
          onPick={onPickRow}
          onCopy={s.onCopyStatsRow}
          onOpenLinks={onOpenLinks}
        />
      );
    case "timeline":
      return (
        <SessionStatsTimeline
          events={s.statsEvents}
          filter={filter}
          row={row}
          onFilter={onFilter}
          onClearRow={onClearRow}
          onCopy={s.onCopyStatsRow}
          loadSteps={s.loadSubagentSteps}
          goToRow={s.timelineRowRequest?.position ?? null}
          onWentToRow={s.onWentToTimelineRow}
        />
      );
  }
}
