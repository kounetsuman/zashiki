// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PhotosApi } from "../api/photos.js";
import {
  type TerminalFileDropOptions,
  useTerminalFileDrop,
} from "./useTerminalFileDrop.js";

afterEach(cleanup);

const dragged = ["/in/IMG 2.HEIC", "/in/IMG_1.heic", "/docs/spec.pdf"];

function filesOf(names: string[]) {
  return {
    types: ["Files"],
    files: names.map((n) => new File(["x"], n)),
  };
}

function Slot({
  options,
  onWindowDrop,
}: {
  options: TerminalFileDropOptions;
  onWindowDrop(): void;
}) {
  const onDrop = useTerminalFileDrop(options);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: test stand-in for the window-wide receiver
    <div onDrop={onWindowDrop}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: test stand-in for the terminal slot */}
      <div data-testid="terminal" onDrop={onDrop} />
    </div>
  );
}

function setup(over: Partial<TerminalFileDropOptions> = {}) {
  const api: PhotosApi = {
    thumbnailUrl: () => "",
    prepare: vi.fn(async () => []),
    prepareDropped: vi.fn(async (paths: readonly string[]) => ({
      paths: paths.map((p) =>
        p.replace(/\.heic$/i, ".jpg").replace("/in/", "/tmp/"),
      ),
      skipped: 0,
    })),
  };
  const options: TerminalFileDropOptions = {
    api,
    target: "t1",
    draggedPaths: vi.fn(async () => dragged),
    attached: vi.fn(() => true),
    write: vi.fn(() => true),
    openInViewer: vi.fn(),
    onPasted: vi.fn(),
    onSkipped: vi.fn(),
    onFailed: vi.fn(),
    ...over,
  };
  const onWindowDrop = vi.fn();
  const view = render(<Slot options={options} onWindowDrop={onWindowDrop} />);
  const drop = (names: string[]) =>
    fireEvent.drop(view.getByTestId("terminal"), {
      dataTransfer: filesOf(names),
    });
  return { api, options, onWindowDrop, drop, rerender: view.rerender };
}

describe("useTerminalFileDrop", () => {
  it("pastes every dropped file in the dragged order as one paste without Enter, and keeps the drop from the Viewer", async () => {
    const { api, options, onWindowDrop, drop } = setup();
    drop(["spec.pdf", "IMG_1.heic", "IMG 2.HEIC"]);
    await waitFor(() => expect(options.write).toHaveBeenCalledTimes(1));
    expect(api.prepareDropped).toHaveBeenCalledWith(dragged);
    expect(options.write).toHaveBeenCalledWith(
      "\x1b[200~/tmp/IMG\\ 2.jpg /tmp/IMG_1.jpg /docs/spec.pdf\x1b[201~",
    );
    expect(options.onPasted).toHaveBeenCalled();
    expect(onWindowDrop).not.toHaveBeenCalled();
  });

  it("leaves the drop to the window where it cannot paste", () => {
    for (const over of [
      { target: null },
      { api: undefined },
      { draggedPaths: undefined },
    ]) {
      const { options, onWindowDrop, drop } = setup(over);
      drop(["spec.pdf"]);
      expect(onWindowDrop).toHaveBeenCalledTimes(1);
      expect(options.write).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("leaves the drop to the window when the shown terminal is not attached", () => {
    const { options, onWindowDrop, drop } = setup({
      attached: vi.fn(() => false),
    });
    drop(["spec.pdf"]);
    expect(onWindowDrop).toHaveBeenCalledTimes(1);
    expect(options.draggedPaths).not.toHaveBeenCalled();
    expect(options.write).not.toHaveBeenCalled();
    expect(options.onFailed).not.toHaveBeenCalled();
  });

  it("leaves a drag without files (such as a tab) to the window", () => {
    const { onWindowDrop, options, drop } = setup();
    drop([]);
    expect(onWindowDrop).toHaveBeenCalledTimes(1);
    expect(options.draggedPaths).not.toHaveBeenCalled();
  });

  it("opens files the Mac gives no paths for in the Viewer, without pasting or a failure notice", async () => {
    for (const draggedPaths of [async () => [], async () => dragged]) {
      const { api, options, drop } = setup({
        draggedPaths: vi.fn(draggedPaths),
      });
      drop(["IMG_0042.HEIC"]);
      await waitFor(() =>
        expect(options.openInViewer).toHaveBeenCalledTimes(1),
      );
      const [files] = vi.mocked(options.openInViewer).mock.calls[0] ?? [];
      expect(files?.map((f) => f.name)).toEqual(["IMG_0042.HEIC"]);
      expect(api.prepareDropped).not.toHaveBeenCalled();
      expect(options.write).not.toHaveBeenCalled();
      expect(options.onFailed).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("pastes the files among the dropped items and says how many folders were left out", async () => {
    const draggedPaths = vi.fn(async () => ["/in/Photos", "/docs/spec.pdf"]);
    const { api, options, drop } = setup({ draggedPaths });
    vi.mocked(api.prepareDropped).mockResolvedValueOnce({
      paths: ["/docs/spec.pdf"],
      skipped: 1,
    });
    drop(["Photos", "spec.pdf"]);
    await waitFor(() => expect(options.write).toHaveBeenCalledTimes(1));
    expect(options.write).toHaveBeenCalledWith(
      "\x1b[200~/docs/spec.pdf\x1b[201~",
    );
    expect(options.onSkipped).toHaveBeenCalledWith(1);
    expect(options.onFailed).not.toHaveBeenCalled();
  });

  it("pastes nothing and only says so when every dropped item is a folder", async () => {
    const { api, options, drop } = setup({
      draggedPaths: vi.fn(async () => ["/in/Photos"]),
    });
    vi.mocked(api.prepareDropped).mockResolvedValueOnce({
      paths: [],
      skipped: 1,
    });
    drop(["Photos"]);
    await waitFor(() => expect(options.onSkipped).toHaveBeenCalledWith(1));
    expect(options.write).not.toHaveBeenCalled();
    expect(options.onPasted).not.toHaveBeenCalled();
    expect(options.onFailed).not.toHaveBeenCalled();
  });

  it("pastes nothing when the server refuses or a path holds a control character", async () => {
    const { api, options, drop } = setup();
    vi.mocked(api.prepareDropped).mockRejectedValueOnce(new Error("400"));
    drop(["spec.pdf", "IMG_1.heic", "IMG 2.HEIC"]);
    await waitFor(() => expect(options.onFailed).toHaveBeenCalledTimes(1));
    vi.mocked(api.prepareDropped).mockResolvedValueOnce({
      paths: ["/in/a\x1b[201~\r"],
      skipped: 0,
    });
    drop(["spec.pdf", "IMG_1.heic", "IMG 2.HEIC"]);
    await waitFor(() => expect(options.onFailed).toHaveBeenCalledTimes(2));
    expect(options.write).not.toHaveBeenCalled();
  });

  it("does not paste into another terminal shown by the time the paths are ready", async () => {
    let release: (paths: string[]) => void = () => undefined;
    const draggedPaths = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          release = resolve;
        }),
    );
    const { options, onWindowDrop, drop, rerender } = setup({ draggedPaths });
    drop(["spec.pdf"]);
    rerender(
      <Slot
        options={{ ...options, target: "t2" }}
        onWindowDrop={onWindowDrop}
      />,
    );
    release(["/docs/spec.pdf"]);
    await waitFor(() => expect(options.onFailed).toHaveBeenCalled());
    expect(options.write).not.toHaveBeenCalled();
  });
});
