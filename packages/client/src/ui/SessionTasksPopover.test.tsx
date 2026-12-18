// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { SessionTask } from "@zashiki/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionStatusFooter } from "./SessionStatusFooter.js";

afterEach(cleanup);

const TASKS: SessionTask[] = [
  { id: "1", subject: "Read the code", status: "completed" },
  {
    id: "2",
    subject: "Write the fix",
    activeForm: "Writing the fix",
    status: "in_progress",
  },
  {
    id: "3",
    subject: "Run the tests",
    activeForm: "Running the tests",
    status: "pending",
  },
];

function tasksButton() {
  return screen.getByRole("button", { name: "タスク" });
}

function popover() {
  return screen.queryByRole("dialog", { name: "タスク" });
}

function open(tasks: SessionTask[] = TASKS, onTasksClosed = vi.fn()) {
  render(
    <SessionStatusFooter
      usage={null}
      tasks={tasks}
      onTasksClosed={onTasksClosed}
    />,
  );
  fireEvent.click(tasksButton());
}

function rows(): HTMLElement[] {
  return Array.from((popover() as HTMLElement).querySelectorAll(".tk-row"));
}

describe("tasks button", () => {
  it("shows how many tasks are done out of all of them", () => {
    render(<SessionStatusFooter usage={null} tasks={TASKS} />);
    expect(within(tasksButton()).getByText("1/3")).toBeTruthy();
  });

  it("is not shown while Claude has no task", () => {
    render(<SessionStatusFooter usage={null} tasks={[]} />);
    expect(screen.queryByRole("button", { name: "タスク" })).toBeNull();
  });

  it("toggles the popover and marks itself pressed while it is open", () => {
    open();
    expect(popover()).not.toBeNull();
    expect(tasksButton().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(tasksButton());
    expect(popover()).toBeNull();
    expect(tasksButton().getAttribute("aria-expanded")).toBe("false");
  });

  it("hands focus back to the terminal however it closes", () => {
    const closeBy = [
      () => fireEvent.click(screen.getByRole("button", { name: "閉じる" })),
      () => fireEvent.click(tasksButton()),
      () => fireEvent.keyDown(popover() as HTMLElement, { key: "Escape" }),
    ];
    for (const close of closeBy) {
      const onTasksClosed = vi.fn();
      open(TASKS, onTasksClosed);
      close();
      expect(popover()).toBeNull();
      expect(onTasksClosed).toHaveBeenCalledOnce();
      cleanup();
    }
  });

  it("closes the popover and hands focus back when the task list empties, and does not reopen it when tasks come back", () => {
    const onTasksClosed = vi.fn();
    const { rerender } = render(
      <SessionStatusFooter
        usage={null}
        tasks={TASKS}
        onTasksClosed={onTasksClosed}
      />,
    );
    fireEvent.click(tasksButton());
    rerender(
      <SessionStatusFooter
        usage={null}
        tasks={[]}
        onTasksClosed={onTasksClosed}
      />,
    );
    expect(popover()).toBeNull();
    expect(onTasksClosed).toHaveBeenCalledOnce();
    rerender(
      <SessionStatusFooter
        usage={null}
        tasks={TASKS}
        onTasksClosed={onTasksClosed}
      />,
    );
    expect(popover()).toBeNull();
    expect(tasksButton().getAttribute("aria-expanded")).toBe("false");
    expect(onTasksClosed).toHaveBeenCalledOnce();
  });

  it("keeps the button and the open popover while another terminal's list loads, then closes on a loaded empty list", () => {
    const onTasksClosed = vi.fn();
    const footer = (tasks: readonly SessionTask[] | undefined) => (
      <SessionStatusFooter
        usage={null}
        tasks={tasks}
        onTasksClosed={onTasksClosed}
      />
    );
    const { rerender } = render(footer(TASKS));
    fireEvent.click(tasksButton());
    rerender(footer(undefined));
    expect(popover()).not.toBeNull();
    expect(tasksButton().getAttribute("aria-expanded")).toBe("true");
    expect(within(tasksButton()).getByText("–")).toBeTruthy();
    expect(rows()).toEqual([]);
    expect(onTasksClosed).not.toHaveBeenCalled();

    rerender(footer([]));
    expect(popover()).toBeNull();
    expect(screen.queryByRole("button", { name: "タスク" })).toBeNull();
    expect(onTasksClosed).toHaveBeenCalledOnce();
  });

  it("keeps the closed button shown while another terminal's list loads", () => {
    const { rerender } = render(
      <SessionStatusFooter usage={null} tasks={TASKS} />,
    );
    rerender(<SessionStatusFooter usage={null} tasks={undefined} />);
    expect(tasksButton().getAttribute("aria-expanded")).toBe("false");
    rerender(<SessionStatusFooter usage={null} tasks={TASKS.slice(0, 1)} />);
    expect(within(tasksButton()).getByText("1/1")).toBeTruthy();
  });

  it("offers no button before the first list has loaded", () => {
    render(<SessionStatusFooter usage={null} tasks={undefined} />);
    expect(screen.queryByRole("button", { name: "タスク" })).toBeNull();
  });

  it("does not hand focus away when the task list empties while the popover is closed", () => {
    const onTasksClosed = vi.fn();
    const { rerender } = render(
      <SessionStatusFooter
        usage={null}
        tasks={TASKS}
        onTasksClosed={onTasksClosed}
      />,
    );
    rerender(
      <SessionStatusFooter
        usage={null}
        tasks={[]}
        onTasksClosed={onTasksClosed}
      />,
    );
    expect(onTasksClosed).not.toHaveBeenCalled();
  });
});

describe("SessionTasksPopover", () => {
  it("takes focus when it opens and has no tabs", () => {
    open();
    expect(document.activeElement).toBe(popover());
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("shows the progress in its header and as a bar", () => {
    open();
    const dialog = popover() as HTMLElement;
    expect(within(dialog).getByText("1/3")).toBeTruthy();
    const bar = within(dialog).getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("1");
    expect(bar.getAttribute("aria-valuemax")).toBe("3");
    const fill = bar.querySelector(".tk-progress-fill") as HTMLElement;
    expect(fill.style.width).toBe(`${(1 / 3) * 100}%`);
  });

  it("lists the tasks in the order they were created, each marked by its status", () => {
    open();
    expect(
      rows().map((row) => [
        row.querySelector(".tk-subject")?.textContent,
        row.querySelector(".tk-icon")?.textContent,
      ]),
    ).toEqual([
      ["Read the code", "check_circle"],
      ["Write the fix", "progress_activity"],
      ["Run the tests", "radio_button_unchecked"],
    ]);
    expect(rows().map((row) => row.className)).toEqual([
      "tk-row tk-completed",
      "tk-row tk-in_progress",
      "tk-row tk-pending",
    ]);
  });

  it("shows what Claude is doing only under the task in progress", () => {
    open();
    expect(
      rows().map((row) => row.querySelector(".tk-active-form")?.textContent),
    ).toEqual([undefined, "Writing the fix", undefined]);
  });

  it("offers no buttons on its rows", () => {
    open();
    for (const row of rows()) {
      expect(within(row).queryAllByRole("button")).toEqual([]);
    }
  });
});
