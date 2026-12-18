import {
  DEFAULT_FOOTER_THRESHOLDS,
  type FooterThresholds,
  type PastedText,
  type SessionCommit,
  type SessionCommitsResponse,
  type SessionImage,
  type SessionLink,
  type SessionTask,
  type SessionUsage,
  type UsageBeforeCompaction,
} from "@zashiki/shared";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { hasUnpushedCommit } from "../session/session-commits.js";
import { distinctLinkCount } from "../session/session-links.js";
import { fmtTaskProgress, taskProgress } from "../session/session-tasks.js";
import {
  durationSeverity,
  fmtDuration,
  fmtModel,
  fmtTokens,
  tokenSeverity,
} from "../session/status-footer.js";
import { SessionCommitsPopover } from "./SessionCommitsPopover.js";
import { SessionImagesPopover } from "./SessionImagesPopover.js";
import { SessionLinksPopover } from "./SessionLinksPopover.js";
import { SessionPastedTextsPopover } from "./SessionPastedTextsPopover.js";
import { BG_AGENT_GLYPH } from "./SessionStateIcons.js";
import { SessionTasksPopover } from "./SessionTasksPopover.js";
import { StatusCell } from "./StatusCell.js";
import { Tooltip } from "./Tooltip.js";
import { useNow } from "./useNow.js";

export interface SessionStatusFooterProps {
  /** Transcript-derived tokens/elapsed. null before the session has a readable transcript (shows dashes). */
  usage: SessionUsage | null;
  /** Model id answering in this terminal. Independent of `usage`, so it shows before the first reply. */
  model?: string;
  /** org accent applied to the top border, matching the active session tab. */
  accentColor?: string;
  /** Configured severity thresholds driving each cell's color. Defaults to the built-in bands (isolated tests). */
  thresholds?: FooterThresholds;
  /** Whether the totals from before the last compaction are expanded (they are only offered once compacted). */
  beforeCompactionOpen?: boolean;
  onToggleBeforeCompaction?: () => void;
  /** The links the active Claude Session has seen, newest first. */
  links?: readonly SessionLink[];
  onCopyLink?: (url: string) => void;
  /** The image URL for a link's `faviconOrigin`; without it every other-site link shows the generic icon. */
  faviconUrl?: (origin: string) => string;
  /** Called once the links popover closes, to hand focus back to the terminal. */
  onLinksClosed?: () => void;
  /** Whether the links popover is showing, including closed when the footer itself goes away. */
  onLinksOpenChange?: (open: boolean) => void;
  /** Each change after mount opens the links popover. */
  openLinksNonce?: number;
  /** The images pasted into or returned to the active Claude Session, oldest first. */
  images?: readonly SessionImage[];
  /** The URL of an image's bytes; without it the footer offers no images button. */
  imageUrl?: (key: string) => string;
  onOpenImage?: (image: SessionImage) => void;
  /** Called once the images popover closes, to hand focus back to the terminal. */
  onImagesClosed?: () => void;
  /** The texts pasted into the active Claude Session, oldest first. */
  pastedTexts?: readonly PastedText[];
  onCopyPastedText?: (pastedText: PastedText) => void;
  /** Opens a pasted text in the Viewer; without it the footer offers no pasted texts button. */
  onOpenPastedText?: (pastedText: PastedText) => void;
  /** Called once the pasted texts popover closes, to hand focus back to the terminal. */
  onPastedTextsClosed?: () => void;
  /** Claude's task list for the active Claude Session, in creation order; the tasks button shows only
   * while it has a task. `undefined` while the list is loading, which keeps the button and its popover
   * as they were. */
  tasks?: readonly SessionTask[];
  /** Called once the tasks popover closes, to hand focus back to the terminal. */
  onTasksClosed?: () => void;
  /** The commits the active Claude Session made and the pull request it created. */
  commits?: SessionCommitsResponse;
  onCopyCommit?: (commit: SessionCommit) => void;
  /** Opens a commit's patch in the Viewer; without it the footer offers no commits button. */
  onOpenCommit?: (commit: SessionCommit) => void;
  /** Told whether the commits popover is open, so the pull request's title is asked for only then. */
  onCommitsOpenChange?: (open: boolean) => void;
  /** Called once the commits popover closes, to hand focus back to the terminal. */
  onCommitsClosed?: () => void;
  /** Opens the Session Stats View; without it the footer offers no stats button. */
  onOpenStats?: () => void;
}

const DASH = "–";

const NO_COMMITS: SessionCommitsResponse = { commits: [] };

type OpenPopover = "links" | "images" | "pastedTexts" | "tasks" | "commits";

/**
 * Status area docked under the terminal for the active session: tokens (this turn / this session /
 * its subagents), elapsed time (this turn / this session), and the buttons that open its links and
 * its images, its pasted texts, its task list, its commits and its Session Stats View. At most one of its popovers is open at a time.
 * Elapsed re-ticks each second off the server-provided epoch anchors.
 */
export function SessionStatusFooter({
  usage,
  model,
  accentColor,
  thresholds = DEFAULT_FOOTER_THRESHOLDS,
  beforeCompactionOpen = false,
  onToggleBeforeCompaction,
  links = [],
  onCopyLink = () => undefined,
  faviconUrl,
  onLinksClosed = () => undefined,
  onLinksOpenChange,
  openLinksNonce = 0,
  images = [],
  imageUrl,
  onOpenImage = () => undefined,
  onImagesClosed = () => undefined,
  pastedTexts = [],
  onCopyPastedText = () => undefined,
  onOpenPastedText,
  onPastedTextsClosed = () => undefined,
  tasks,
  onTasksClosed = () => undefined,
  commits = NO_COMMITS,
  onCopyCommit = () => undefined,
  onOpenCommit,
  onCommitsOpenChange,
  onCommitsClosed = () => undefined,
  onOpenStats,
}: SessionStatusFooterProps) {
  const { t } = useTranslation();
  const now = useNow(1_000);
  const [openPopover, setOpenPopover] = useState<OpenPopover | null>(null);
  const linksOpen = openPopover === "links";
  const imagesOpen = openPopover === "images" && imageUrl !== undefined;
  const pastedTextsOpen =
    openPopover === "pastedTexts" && onOpenPastedText !== undefined;
  const [hasTasks, setHasTasks] = useState(
    tasks !== undefined && tasks.length > 0,
  );
  const loadedHasTasks = tasks === undefined ? hasTasks : tasks.length > 0;
  if (loadedHasTasks !== hasTasks) setHasTasks(loadedHasTasks);
  const tasksOpen = openPopover === "tasks" && hasTasks;
  useEffect(() => {
    if (hasTasks || openPopover !== "tasks") return;
    setOpenPopover(null);
    onTasksClosed();
  }, [hasTasks, openPopover, onTasksClosed]);
  const commitsOpen = openPopover === "commits" && onOpenCommit !== undefined;
  useEffect(() => {
    if (!commitsOpen || onCommitsOpenChange === undefined) return;
    onCommitsOpenChange(true);
    return () => onCommitsOpenChange(false);
  }, [commitsOpen, onCommitsOpenChange]);
  useEffect(() => {
    if (!linksOpen || onLinksOpenChange === undefined) return;
    onLinksOpenChange(true);
    return () => onLinksOpenChange(false);
  }, [linksOpen, onLinksOpenChange]);
  const seenLinksNonce = useRef(openLinksNonce);
  useEffect(() => {
    if (openLinksNonce === seenLinksNonce.current) return;
    seenLinksNonce.current = openLinksNonce;
    setOpenPopover("links");
  }, [openLinksNonce]);
  const closeLinks = () => {
    setOpenPopover(null);
    onLinksClosed();
  };
  const closeImages = () => {
    setOpenPopover(null);
    onImagesClosed();
  };
  const closePastedTexts = () => {
    setOpenPopover(null);
    onPastedTextsClosed();
  };
  const closeTasks = () => {
    setOpenPopover(null);
    onTasksClosed();
  };
  const closeCommits = () => {
    setOpenPopover(null);
    onCommitsClosed();
  };

  return (
    <div className="session-status-dock">
      {linksOpen && (
        <SessionLinksPopover
          links={links}
          faviconUrl={faviconUrl}
          onCopy={onCopyLink}
          onClose={closeLinks}
        />
      )}
      {imagesOpen && (
        <SessionImagesPopover
          images={images}
          imageUrl={imageUrl}
          onOpen={onOpenImage}
          onClose={closeImages}
        />
      )}
      {pastedTextsOpen && (
        <SessionPastedTextsPopover
          pastedTexts={pastedTexts}
          onCopy={onCopyPastedText}
          onOpen={onOpenPastedText}
          onClose={closePastedTexts}
        />
      )}
      {tasksOpen && (
        <SessionTasksPopover tasks={tasks ?? []} onClose={closeTasks} />
      )}
      {commitsOpen && (
        <SessionCommitsPopover
          commits={commits.commits}
          pullRequest={commits.pullRequest}
          onCopy={onCopyCommit}
          onOpen={onOpenCommit}
          onClose={closeCommits}
        />
      )}
      <footer
        className="session-status"
        style={accentColor ? { borderTopColor: accentColor } : undefined}
      >
        <Tooltip className="ss-group" label={t("footer.status.modelTitle")}>
          <span
            className="material-symbols-outlined ss-icon"
            aria-hidden="true"
          >
            neurology
          </span>
          <StatusCell
            value={model ? fmtModel(model) : DASH}
            caption={t("footer.status.model")}
          />
        </Tooltip>

        <Tooltip className="ss-group" label={t("footer.status.tokensTitle")}>
          <span
            className="material-symbols-outlined ss-icon"
            aria-hidden="true"
          >
            generating_tokens
          </span>
          <StatusCell
            value={usage ? fmtTokens(usage.turnTokens) : DASH}
            caption={t("footer.status.turn")}
          />
          <StatusCell
            value={usage ? fmtTokens(usage.sessionTokens) : DASH}
            caption={t("footer.status.session")}
            severity={
              usage
                ? tokenSeverity(usage.sessionTokens, thresholds.sessionTokens)
                : undefined
            }
          />
        </Tooltip>

        <Tooltip
          className="ss-group"
          label={t("footer.status.agentTokensTitle")}
        >
          <span
            className="material-symbols-outlined ss-icon"
            aria-hidden="true"
          >
            {BG_AGENT_GLYPH}
          </span>
          <StatusCell
            value={usage ? fmtTokens(usage.subagentTokens) : DASH}
            caption={t("footer.status.agents")}
          />
        </Tooltip>

        <Tooltip className="ss-group" label={t("footer.status.elapsedTitle")}>
          <span
            className="material-symbols-outlined ss-icon"
            aria-hidden="true"
          >
            schedule
          </span>
          <StatusCell
            value={usage ? fmtDuration(now - usage.turnStartedAt) : DASH}
            caption={t("footer.status.turn")}
            severity={
              usage
                ? durationSeverity(
                    now - usage.turnStartedAt,
                    thresholds.elapsedMs,
                  )
                : undefined
            }
          />
          <StatusCell
            value={usage ? fmtDuration(now - usage.sessionStartedAt) : DASH}
            caption={t("footer.status.session")}
            severity={
              usage
                ? durationSeverity(
                    now - usage.sessionStartedAt,
                    thresholds.elapsedMs,
                  )
                : undefined
            }
          />
        </Tooltip>

        {usage?.beforeCompaction && (
          <BeforeCompaction
            totals={usage.beforeCompaction}
            open={beforeCompactionOpen}
            onToggle={onToggleBeforeCompaction}
          />
        )}

        <Tooltip className="ss-group ss-links" label={t("footer.links.title")}>
          <button
            type="button"
            className="ss-links-button"
            aria-expanded={linksOpen}
            aria-label={t("footer.links.title")}
            onClick={() => (linksOpen ? closeLinks() : setOpenPopover("links"))}
          >
            <span
              className="material-symbols-outlined ss-icon"
              aria-hidden="true"
            >
              link
            </span>
            <span className="ss-val">{distinctLinkCount(links)}</span>
          </button>
        </Tooltip>

        {imageUrl !== undefined && (
          <Tooltip className="ss-group" label={t("footer.images.title")}>
            <button
              type="button"
              className="ss-links-button"
              aria-expanded={imagesOpen}
              aria-label={t("footer.images.title")}
              onClick={() =>
                imagesOpen ? closeImages() : setOpenPopover("images")
              }
            >
              <span
                className="material-symbols-outlined ss-icon"
                aria-hidden="true"
              >
                image
              </span>
              <span className="ss-val">{images.length}</span>
            </button>
          </Tooltip>
        )}

        {onOpenPastedText !== undefined && (
          <Tooltip className="ss-group" label={t("footer.pastedTexts.title")}>
            <button
              type="button"
              className="ss-links-button"
              aria-expanded={pastedTextsOpen}
              aria-label={t("footer.pastedTexts.title")}
              onClick={() =>
                pastedTextsOpen
                  ? closePastedTexts()
                  : setOpenPopover("pastedTexts")
              }
            >
              <span
                className="material-symbols-outlined ss-icon"
                aria-hidden="true"
              >
                content_paste
              </span>
              <span className="ss-val">{pastedTexts.length}</span>
            </button>
          </Tooltip>
        )}

        {hasTasks && (
          <Tooltip className="ss-group" label={t("footer.tasks.title")}>
            <button
              type="button"
              className="ss-links-button"
              aria-expanded={tasksOpen}
              aria-label={t("footer.tasks.title")}
              onClick={() =>
                tasksOpen ? closeTasks() : setOpenPopover("tasks")
              }
            >
              <span
                className="material-symbols-outlined ss-icon"
                aria-hidden="true"
              >
                checklist
              </span>
              <span className="ss-val">
                {tasks === undefined
                  ? DASH
                  : fmtTaskProgress(taskProgress(tasks))}
              </span>
            </button>
          </Tooltip>
        )}

        {onOpenCommit !== undefined && (
          <Tooltip className="ss-group" label={t("footer.commits.title")}>
            <button
              type="button"
              className="ss-links-button"
              aria-expanded={commitsOpen}
              aria-label={t("footer.commits.title")}
              onClick={() =>
                commitsOpen ? closeCommits() : setOpenPopover("commits")
              }
            >
              <span
                className="material-symbols-outlined ss-icon"
                aria-hidden="true"
              >
                commit
              </span>
              <span
                className={
                  hasUnpushedCommit(commits.commits)
                    ? "ss-val ss-val-attention"
                    : "ss-val"
                }
              >
                {commits.commits.length}
              </span>
            </button>
          </Tooltip>
        )}

        {onOpenStats !== undefined && (
          <Tooltip className="ss-group" label={t("sessionStats.open")}>
            <button
              type="button"
              className="ss-links-button"
              aria-label={t("sessionStats.open")}
              onClick={onOpenStats}
            >
              <span
                className="material-symbols-outlined ss-icon"
                aria-hidden="true"
              >
                query_stats
              </span>
            </button>
          </Tooltip>
        )}
      </footer>
    </div>
  );
}

function BeforeCompaction({
  totals,
  open,
  onToggle,
}: {
  totals: UsageBeforeCompaction;
  open: boolean;
  onToggle?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <span className="ss-before-compaction">
      <button
        type="button"
        className="ss-toggle"
        aria-expanded={open}
        aria-label={t(
          open
            ? "footer.status.hideBeforeCompaction"
            : "footer.status.showBeforeCompaction",
        )}
        onClick={onToggle}
      >
        <span className="material-symbols-outlined ss-icon" aria-hidden="true">
          history
        </span>
      </button>
      {open && (
        <Tooltip
          className="ss-group"
          label={t("footer.status.beforeCompactionTitle")}
        >
          <span className="ss-cap">{t("footer.status.beforeCompaction")}</span>
          <StatusCell
            value={fmtTokens(totals.sessionTokens)}
            caption={t("footer.status.session")}
          />
          <StatusCell
            value={fmtTokens(totals.subagentTokens)}
            caption={t("footer.status.agents")}
          />
          <span
            className="material-symbols-outlined ss-icon"
            aria-hidden="true"
          >
            schedule
          </span>
          <StatusCell
            value={fmtDuration(totals.elapsedMs)}
            caption={t("footer.status.session")}
          />
        </Tooltip>
      )}
    </span>
  );
}
