import type { Page } from "@playwright/test";

import { expect, gotoApp, test } from "../harness/app.js";

// Feature: navigation-bar view switching and Cmd+B opening/closing the left area.
// Why guard this: single-select mutual exclusion and toggle-close are the paths users
// touch most. The contents of each view are guarded by unit tests, so here we only
// thinly check the "can open / can switch / can close" path.

const VIEWS = [
  { label: "Activity", view: "activity" },
  { label: "Background Tasks", view: "backgroundTasks" },
  { label: "Notifications", view: "notification" },
] as const;

function viewTab(page: Page, label: string) {
  return page
    .getByRole("radiogroup", { name: "Switch view" })
    .getByRole("radio", { name: label });
}

test.describe("Navigation view switching", () => {
  // Story: with nothing saved, the left area starts closed
  test("on initial display no view is selected", async ({ page }) => {
    await gotoApp(page);
    for (const { label, view } of VIEWS) {
      await expect(viewTab(page, label)).toHaveAttribute(
        "aria-checked",
        "false",
      );
      await expect(page.locator(`[data-view="${view}"]`)).toHaveCount(0);
    }
  });

  // Story: each view can be switched to
  for (const { label, view } of VIEWS) {
    test(`switching to "${label}" displays the ${view} view`, async ({
      page,
    }) => {
      await gotoApp(page);
      await viewTab(page, label).click();
      await expect(viewTab(page, label)).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(page.locator(`[data-view="${view}"]`)).toBeVisible();
    });
  }

  // Story: re-clicking the icon of the currently selected view closes it (toggle close)
  test("re-clicking the currently shown view closes it", async ({ page }) => {
    await gotoApp(page);
    await viewTab(page, "Notifications").click();
    await expect(page.locator('[data-view="notification"]')).toBeVisible();
    await viewTab(page, "Notifications").click();
    await expect(viewTab(page, "Notifications")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(page.locator('[data-view="notification"]')).toHaveCount(0);
  });

  // Story: Cmd+B opens the first view, closes it, and reopens the view last opened
  test("Cmd+B toggles the left area and reopens the last opened view", async ({
    page,
  }) => {
    await gotoApp(page);
    await page.keyboard.press("Meta+b");
    await expect(page.locator('[data-view="activity"]')).toBeVisible();

    await viewTab(page, "Notifications").click();
    await page.keyboard.press("Meta+b");
    await expect(page.locator('[data-view="notification"]')).toHaveCount(0);

    await page.keyboard.press("Meta+b");
    await expect(page.locator('[data-view="notification"]')).toBeVisible();
  });

  // Story: Help is a pinned modal (not a switchable view); its button opens and closes the dialog
  test("the Help button opens the help modal and Close dismisses it", async ({
    page,
  }) => {
    await gotoApp(page);
    const dialog = page.getByRole("dialog", { name: "Help" });
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Help" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
  });
});
