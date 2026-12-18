import type { SessionTask } from "@zashiki/shared";
import { useEffect, useState } from "react";

import type { CockpitTerminalsApi } from "../api/cockpit-terminals.js";

export const SESSION_TASKS_POLL_MS = 5_000;

const NO_TASKS: SessionTask[] = [];

/**
 * The task list of the active Cockpit Terminal's Claude Session, fetched when it becomes active
 * and again a poll interval after each fetch settles while it stays so. An answer arriving after the
 * terminal changed is dropped, and a failed poll keeps the last list shown. `undefined` until the first
 * answer for the active terminal arrives, so a list still loading is told apart from an empty one.
 */
export function useSessionTasks(
  api: Pick<CockpitTerminalsApi, "tasks"> | undefined,
  cockpitTerminalId: string | null,
): SessionTask[] | undefined {
  const [tasks, setTasks] = useState<{
    cockpitTerminalId: string;
    tasks: SessionTask[];
  } | null>(null);

  useEffect(() => {
    if (api === undefined || cockpitTerminalId === null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const fresh = await api
        .tasks(cockpitTerminalId, controller.signal)
        .catch(() => null);
      if (controller.signal.aborted) return;
      if (fresh !== null) setTasks({ cockpitTerminalId, tasks: fresh });
      timer = setTimeout(poll, SESSION_TASKS_POLL_MS);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, cockpitTerminalId]);

  if (api === undefined || cockpitTerminalId === null) return NO_TASKS;
  return tasks !== null && tasks.cockpitTerminalId === cockpitTerminalId
    ? tasks.tasks
    : undefined;
}
