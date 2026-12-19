// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PhotoShelf } from "./PhotoShelf.js";
import type { PhotoShelf as PhotoShelfModel } from "./usePhotoShelf.js";

afterEach(cleanup);

function shelf(over: Partial<PhotoShelfModel> = {}): PhotoShelfModel {
  return {
    shown: true,
    folder: "~/Downloads",
    photos: [
      { name: "b.HEIC", arrivedMs: 2, arrived: true },
      { name: "a.png", arrivedMs: 1, arrived: true },
    ],
    arrivedCount: 1,
    selection: { selected: ["b.HEIC"], offered: ["b.HEIC"] },
    opened: false,
    pasting: false,
    failed: false,
    toggle: vi.fn(),
    paste: vi.fn(),
    ignore: vi.fn(),
    ...over,
  };
}

describe("PhotoShelf", () => {
  it("numbers the selected thumbnails and leaves the others unmarked", () => {
    render(<PhotoShelf shelf={shelf()} thumbnailUrl={(n) => `/t/${n}`} />);
    const selected = screen.getByRole("button", { name: "b.HEIC" });
    expect(selected.getAttribute("aria-pressed")).toBe("true");
    expect(selected.textContent).toBe("1");
    const other = screen.getByRole("button", { name: "a.png" });
    expect(other.getAttribute("aria-pressed")).toBe("false");
    expect(other.querySelector("img")?.getAttribute("src")).toBe("/t/a.png");
  });

  it("wires the thumbnails and buttons to the shelf", () => {
    const model = shelf();
    render(<PhotoShelf shelf={model} thumbnailUrl={(n) => n} />);
    fireEvent.click(screen.getByRole("button", { name: "a.png" }));
    expect(model.toggle).toHaveBeenCalledWith("a.png");
    fireEvent.click(screen.getByRole("button", { name: /1枚貼り付け/ }));
    expect(model.paste).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "無視" }));
    expect(model.ignore).toHaveBeenCalled();
  });

  it("cannot paste with nothing selected", () => {
    render(
      <PhotoShelf
        shelf={shelf({ selection: { selected: [], offered: [] } })}
        thumbnailUrl={(n) => n}
      />,
    );
    expect(
      (screen.getByRole("button", { name: /0枚貼り付け/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("titles a bar opened by hand without new arrivals as recent photos", () => {
    render(
      <PhotoShelf
        shelf={shelf({ arrivedCount: 0, opened: true })}
        thumbnailUrl={(n) => n}
      />,
    );
    expect(screen.getByText("最近の写真")).toBeTruthy();
  });
});
