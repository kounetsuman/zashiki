import type { SessionTask } from "@zashiki/shared";
import { useTranslation } from "react-i18next";

import {
  fmtTaskProgress,
  taskProgress,
  taskProgressRatio,
} from "../session/session-tasks.js";
import { FooterPopover } from "./FooterPopover.js";

import "./SessionTasksPopover.css";

export interface SessionTasksPopoverProps {
  tasks: readonly SessionTask[];
  onClose(): void;
}

const STATUS_GLYPH: Record<SessionTask["status"], string> = {
  completed: "check_circle",
  in_progress: "progress_activity",
  pending: "radio_button_unchecked",
};

/** Claude's task list for the active Claude Session, read-only, in the order the tasks were created. */
export function SessionTasksPopover({
  tasks,
  onClose,
}: SessionTasksPopoverProps) {
  const { t } = useTranslation();
  const progress = taskProgress(tasks);
  return (
    <FooterPopover
      icon="checklist"
      title={t("footer.tasks.title")}
      closeLabel={t("footer.tasks.close")}
      headerDetail={
        <span className="tk-count">{fmtTaskProgress(progress)}</span>
      }
      onClose={onClose}
    >
      <div
        className="tk-progress"
        role="progressbar"
        aria-label={t("footer.tasks.progress")}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.done}
      >
        <div
          className="tk-progress-fill"
          style={{ width: `${taskProgressRatio(progress) * 100}%` }}
        />
      </div>
      <ul className="tk-list">
        {tasks.map((task) => (
          <li key={task.id} className={`tk-row tk-${task.status}`}>
            <span
              className="material-symbols-outlined tk-icon"
              aria-hidden="true"
            >
              {STATUS_GLYPH[task.status]}
            </span>
            <span className="tk-text">
              <span className="tk-subject">{task.subject}</span>
              {task.status === "in_progress" &&
                task.activeForm !== undefined && (
                  <span className="tk-active-form">{task.activeForm}</span>
                )}
            </span>
          </li>
        ))}
      </ul>
    </FooterPopover>
  );
}
