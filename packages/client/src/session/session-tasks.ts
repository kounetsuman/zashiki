import type { SessionTask } from "@zashiki/shared";

export interface TaskProgress {
  done: number;
  total: number;
}

export function taskProgress(tasks: readonly SessionTask[]): TaskProgress {
  return {
    done: tasks.filter((task) => task.status === "completed").length,
    total: tasks.length,
  };
}

/** How far along the list is, from 0 to 1; an empty list has not started. */
export function taskProgressRatio({ done, total }: TaskProgress): number {
  return total === 0 ? 0 : done / total;
}

/** `done/total`, as the footer button and the popover header show it. */
export function fmtTaskProgress({ done, total }: TaskProgress): string {
  return `${done}/${total}`;
}
