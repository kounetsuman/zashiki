import type { SessionTask } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import {
  fmtTaskProgress,
  taskProgress,
  taskProgressRatio,
} from "./session-tasks.js";

function task(id: string, status: SessionTask["status"]): SessionTask {
  return { id, subject: id, status };
}

const TASKS = [
  task("1", "completed"),
  task("2", "in_progress"),
  task("3", "pending"),
  task("4", "completed"),
];

describe("taskProgress", () => {
  it("counts the completed tasks out of all of them", () => {
    expect(taskProgress(TASKS)).toEqual({ done: 2, total: 4 });
  });

  it("counts nothing in an empty list", () => {
    expect(taskProgress([])).toEqual({ done: 0, total: 0 });
  });
});

describe("taskProgressRatio", () => {
  it("is the share of completed tasks", () => {
    expect(taskProgressRatio({ done: 2, total: 4 })).toBe(0.5);
    expect(taskProgressRatio({ done: 3, total: 3 })).toBe(1);
  });

  it("is zero for an empty list", () => {
    expect(taskProgressRatio({ done: 0, total: 0 })).toBe(0);
  });
});

describe("fmtTaskProgress", () => {
  it("shows done over total", () => {
    expect(fmtTaskProgress({ done: 3, total: 7 })).toBe("3/7");
  });
});
