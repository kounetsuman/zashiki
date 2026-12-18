import type { SessionCommit, SessionPullRequest } from "@zashiki/shared";
import { useTranslation } from "react-i18next";

import {
  commitGroups,
  latestCommitBranch,
} from "../session/session-commits.js";
import { fmtImageTime } from "../session/session-images.js";
import { FooterPopover } from "./FooterPopover.js";
import { PR_ICON_PATH } from "./SessionLinksPopover.js";

import "./SessionCommitsPopover.css";

export interface SessionCommitsPopoverProps {
  commits: readonly SessionCommit[];
  pullRequest?: SessionPullRequest;
  onCopy(commit: SessionCommit): void;
  onOpen(commit: SessionCommit): void;
  onClose(): void;
}

/** The commits the active Claude Session made, not pushed first, and the pull request it created. */
export function SessionCommitsPopover({
  commits,
  pullRequest,
  onCopy,
  onOpen,
  onClose,
}: SessionCommitsPopoverProps) {
  const { t } = useTranslation();
  const groups = commitGroups(commits);
  const branch = latestCommitBranch(commits);
  return (
    <FooterPopover
      icon="commit"
      title={t("footer.commits.title")}
      closeLabel={t("footer.commits.close")}
      headerDetail={
        branch !== undefined && (
          <span className="cm-branch" title={t("footer.commits.branch")}>
            <span
              className="material-symbols-outlined cm-branch-icon"
              aria-hidden="true"
            >
              fork_right
            </span>
            {branch}
          </span>
        )
      }
      onClose={onClose}
    >
      {commits.length === 0 ? (
        <p className="fp-empty">{t("footer.commits.empty")}</p>
      ) : (
        <div className="cm-list">
          <CommitGroup
            className="cm-group-not-pushed"
            label={t("footer.commits.notPushed")}
            commits={groups.notPushed}
            onCopy={onCopy}
            onOpen={onOpen}
          />
          <CommitGroup
            label={t("footer.commits.pushed")}
            commits={groups.pushed}
            onCopy={onCopy}
            onOpen={onOpen}
          />
        </div>
      )}
      {pullRequest !== undefined && (
        <>
          <div className="fp-divider" />
          <a
            className="cm-pr"
            href={pullRequest.url}
            target="_blank"
            rel="noreferrer"
          >
            <svg
              className="cm-pr-icon"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              aria-hidden="true"
            >
              <path d={PR_ICON_PATH} fill="currentColor" />
            </svg>
            <span className="cm-pr-number">#{pullRequest.number}</span>
            {pullRequest.title !== undefined && (
              <span className="cm-pr-title">{pullRequest.title}</span>
            )}
          </a>
        </>
      )}
    </FooterPopover>
  );
}

function CommitGroup({
  className,
  label,
  commits,
  onCopy,
  onOpen,
}: {
  className?: string;
  label: string;
  commits: readonly SessionCommit[];
  onCopy(commit: SessionCommit): void;
  onOpen(commit: SessionCommit): void;
}) {
  if (commits.length === 0) return null;
  return (
    <section aria-label={label} className={className}>
      <h3 className="cm-group">
        {label}
        <span className="cm-group-count">{commits.length}</span>
      </h3>
      <ul className="cm-rows">
        {commits.map((commit) => (
          <CommitRow
            key={commit.sha}
            commit={commit}
            onCopy={onCopy}
            onOpen={onOpen}
          />
        ))}
      </ul>
    </section>
  );
}

function CommitRow({
  commit,
  onCopy,
  onOpen,
}: {
  commit: SessionCommit;
  onCopy(commit: SessionCommit): void;
  onOpen(commit: SessionCommit): void;
}) {
  const { t } = useTranslation();
  return (
    <li className="cm-row">
      <span className="material-symbols-outlined cm-icon" aria-hidden="true">
        commit
      </span>
      <span className="cm-text">
        <span className="cm-subject">{commit.subject}</span>
        <span className="cm-detail">
          {commit.shortSha} · {fmtImageTime(commit.timestamp)}
          {commit.merge && (
            <span className="cm-merge">{t("footer.commits.merge")}</span>
          )}
          <span className="cm-added">+{commit.added}</span>
          <span className="cm-removed">−{commit.removed}</span>
        </span>
      </span>
      <span className="cm-actions">
        <button
          type="button"
          className="fp-icon-button"
          aria-label={t("footer.commits.open")}
          onClick={() => onOpen(commit)}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            open_in_new
          </span>
        </button>
        <button
          type="button"
          className="fp-icon-button"
          aria-label={t("footer.commits.copy")}
          onClick={() => onCopy(commit)}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            content_copy
          </span>
        </button>
      </span>
    </li>
  );
}
