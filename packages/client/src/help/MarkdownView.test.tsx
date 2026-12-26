// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MarkdownView } from "./MarkdownView.js";

afterEach(cleanup);

describe("MarkdownView", () => {
  it("draws an icon token as the session-list icon", () => {
    const { container } = render(
      <MarkdownView source="See :icon:watching: here" />,
    );
    const glyph = container.querySelector(
      ".help-md-p .state-watching.material-symbols-outlined",
    );
    expect(glyph?.textContent).toBe("visibility");
  });

  it("leaves an unknown icon token as its text", () => {
    const { container } = render(<MarkdownView source=":icon:nope:" />);
    expect(container.textContent).toBe(":icon:nope:");
  });

  it("renders a pipe table with a header row and body rows", () => {
    const { container } = render(
      <MarkdownView
        source={[
          "| Icon | Name |",
          "| :-: | --- |",
          "| :icon:idle: | Idle |",
        ].join("\n")}
      />,
    );
    const headers = [...container.querySelectorAll(".help-md-table th")].map(
      (th) => th.textContent,
    );
    expect(headers).toEqual(["Icon", "Name"]);
    const cells = container.querySelectorAll(".help-md-table tbody td");
    expect(cells[0]?.querySelector(".state-idle")?.textContent).toBe("check");
    expect(cells[1]?.textContent).toBe("Idle");
  });

  it("highlights a query inside a table cell", () => {
    const { container } = render(
      <MarkdownView
        source={["| a |", "|---|", "| Running |"].join("\n")}
        query="run"
      />,
    );
    expect(container.querySelector(".help-md-table mark")?.textContent).toBe(
      "Run",
    );
  });

  it("plays a known clip muted and looping, with its poster and controls", () => {
    const { container } = render(
      <MarkdownView source=":clip:click-copy-link:" />,
    );
    const video = container.querySelector<HTMLVideoElement>(
      ".help-md-clip video",
    );
    expect(video?.getAttribute("src")).toMatch(/click-copy-link\.mp4/);
    expect(video?.getAttribute("poster")).toMatch(/click-copy-link\.jpg/);
    expect(video?.muted).toBe(true);
    expect(video?.loop).toBe(true);
    expect(video?.controls).toBe(true);
  });

  it("leaves an unknown clip token as its text", () => {
    const { container } = render(<MarkdownView source=":clip:nope:" />);
    expect(container.querySelector("video")).toBeNull();
    expect(container.textContent).toBe(":clip:nope:");
  });
});
