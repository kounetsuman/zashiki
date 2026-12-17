// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { htmlFrameUrl } from "../lib/html-frame.js";
import type { ViewerBuffer } from "../viewer/viewer-model.js";
import { Viewer } from "./Viewer.js";

const base: ViewerBuffer = {
  repoPath: "/ws/repo",
  relPath: "src/app.ts",
  status: "ready",
  content: "export {}\n",
  preview: false,
};

const noop = () => undefined;

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(async () => ({ svg: "<svg data-in-app></svg>" })),
}));
vi.mock("mermaid", () => ({ default: mermaid }));

const probe = vi.hoisted(() => ({
  probeMermaid: vi.fn(async () => ({
    kind: "remote" as const,
    hosts: ["img.example"],
    svg: null,
  })),
  renderRemoteMermaid: vi.fn(async () => ({
    kind: "remote" as const,
    hosts: ["img.example"],
    svg: "<svg data-drawn></svg>",
  })),
}));
vi.mock("../viewer/mermaid-probe.js", () => probe);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "fonts");
});

describe("Viewer", () => {
  it("shows the shared loading UI while loading", () => {
    render(
      <Viewer
        buffer={{ ...base, status: "loading", content: null }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("読み込み中");
  });

  it("shows the error message on error", () => {
    render(
      <Viewer
        buffer={{ ...base, status: "error", error: "file not found" }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("file not found");
  });

  it("shows a file held back for its size with its size and an Open anyway button", () => {
    const onOpenAnyway = vi.fn();
    render(
      <Viewer
        buffer={{
          ...base,
          relPath: "dump.html",
          status: "tooLarge",
          content: null,
          tooLarge: { reason: "confirm", size: 30 * 1024 * 1024 },
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
        onOpenAnyway={onOpenAnyway}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("30 MB");
    fireEvent.click(screen.getByRole("button", { name: "それでも開く" }));
    expect(onOpenAnyway).toHaveBeenCalledOnce();
  });

  it("says a file over the maximum is over it, naming the maximum, with no Open anyway", () => {
    render(
      <Viewer
        buffer={{
          ...base,
          status: "tooLarge",
          content: null,
          tooLarge: {
            reason: "overMax",
            size: 300 * 1024 * 1024,
            maxBytes: 200 * 1024 * 1024,
          },
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
        onOpenAnyway={noop}
      />,
    );
    const text = screen.getByRole("status").textContent;
    expect(text).toContain("300 MB");
    expect(text).toContain("200 MB");
    expect(screen.queryByRole("button", { name: "それでも開く" })).toBeNull();
  });

  it("says a file opened anyway that could not be read is too large to open", () => {
    render(
      <Viewer
        buffer={{
          ...base,
          status: "tooLarge",
          content: null,
          tooLarge: { reason: "failedAfterConfirm" },
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "このファイルは大きすぎて開けません。",
    );
  });

  it("has no save button since it is read-only", () => {
    render(<Viewer buffer={base} onTogglePreview={noop} onCopyPath={noop} />);
    expect(screen.queryByRole("button", { name: /保存/ })).toBeNull();
  });

  it("has no refresh button since it is read-only (realtime is polling)", () => {
    render(<Viewer buffer={base} onTogglePreview={noop} onCopyPath={noop} />);
    expect(screen.queryByRole("button", { name: "更新" })).toBeNull();
  });

  it("calls onCopyPath via the copy button", () => {
    const onCopyPath = vi.fn();
    render(
      <Viewer buffer={base} onTogglePreview={noop} onCopyPath={onCopyPath} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "パスをコピー" }));
    expect(onCopyPath).toHaveBeenCalled();
  });

  it("hides the copy button for an external buffer (no absolute path to copy)", () => {
    render(
      <Viewer
        buffer={{ ...base, repoPath: "", relPath: "README.md", external: true }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(screen.queryByRole("button", { name: "パスをコピー" })).toBeNull();
  });

  it("does not show the preview toggle for non-Markdown", () => {
    render(<Viewer buffer={base} onTogglePreview={noop} onCopyPath={noop} />);
    expect(screen.queryByRole("button", { name: "プレビュー" })).toBeNull();
  });

  it("shows the toggle for Markdown and renders with markdown-it in preview mode", () => {
    render(
      <Viewer
        buffer={{
          ...base,
          relPath: "README.md",
          content: "# 見出し\n",
          preview: true,
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    // In preview mode the toggle shows "Code".
    expect(screen.getByRole("button", { name: "コード" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain(
      "見出し",
    );
  });

  describe("relative links in the Markdown preview", () => {
    const note: ViewerBuffer = {
      ...base,
      relPath: "notes/b.md",
      content: "see [other](./a.md)\n",
      preview: true,
    };

    function clickLink(buffer: ViewerBuffer) {
      const onOpenFile = vi.fn();
      render(
        <Viewer
          buffer={buffer}
          onTogglePreview={noop}
          onCopyPath={noop}
          onOpenFile={onOpenFile}
        />,
      );
      const link = screen.getByText("other");
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      link.dispatchEvent(click);
      return { link, click, onOpenFile };
    }

    it("opens the linked file in the Viewer instead of leaving the app", () => {
      const { click, onOpenFile } = clickLink(note);
      expect(click.defaultPrevented).toBe(true);
      expect(onOpenFile).toHaveBeenCalledWith("/ws/repo", "notes/a.md");
    });

    it("loads a remote image inside a link instead of following the link", () => {
      const onOpenFile = vi.fn();
      const { container } = render(
        <Viewer
          buffer={{
            ...note,
            content: "[![badge](https://img.example/b.svg)](LICENSE)\n",
          }}
          onTogglePreview={noop}
          onCopyPath={noop}
          onOpenFile={onOpenFile}
        />,
      );
      fireEvent.click(
        container.querySelector(".viewer-remote-image") as Element,
      );
      expect(onOpenFile).not.toHaveBeenCalled();
      const image = container.querySelector("a[data-repo-path] img");
      expect(image?.getAttribute("src")).toBe("https://img.example/b.svg");
      fireEvent.click(image as Element);
      expect(onOpenFile).toHaveBeenCalledWith("/ws/repo", "notes/LICENSE");
    });

    it("leads nowhere in a file opened from outside a repo", () => {
      const { link, onOpenFile } = clickLink({ ...note, external: true });
      expect(link.hasAttribute("href")).toBe(false);
      expect(onOpenFile).not.toHaveBeenCalled();
    });
  });

  describe("wiki links in the Markdown preview", () => {
    const note: ViewerBuffer = {
      ...base,
      relPath: "notes/b.md",
      content: "see [[a]] and [[missing]]\n",
      preview: true,
    };

    it("lists the repo's files once and opens a found link's file on click", async () => {
      const listRepoFiles = vi.fn(async () => ["notes/a.md", "notes/b.md"]);
      const onOpenFile = vi.fn();
      render(
        <Viewer
          buffer={note}
          onTogglePreview={noop}
          onCopyPath={noop}
          listRepoFiles={listRepoFiles}
          onOpenFile={onOpenFile}
        />,
      );
      const link = await screen.findByTitle("notes/a.md");
      expect(listRepoFiles).toHaveBeenCalledTimes(1);
      expect(listRepoFiles).toHaveBeenCalledWith("/ws/repo");
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      link.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
      expect(onOpenFile).toHaveBeenCalledWith("/ws/repo", "notes/a.md");
    });

    it("shows a link with no matching file as unresolved, and clicking it opens nothing", async () => {
      const onOpenFile = vi.fn();
      const { container } = render(
        <Viewer
          buffer={note}
          onTogglePreview={noop}
          onCopyPath={noop}
          listRepoFiles={async () => ["notes/a.md"]}
          onOpenFile={onOpenFile}
        />,
      );
      await screen.findByTitle("notes/a.md");
      const missing = container.querySelector(".viewer-wikilink-unresolved");
      expect(missing?.textContent).toContain("missing");
      fireEvent.click(missing as Element);
      expect(onOpenFile).not.toHaveBeenCalled();
    });

    it("does not list files for a preview with no wiki links", () => {
      const listRepoFiles = vi.fn(async () => []);
      render(
        <Viewer
          buffer={{ ...note, content: "# plain\n" }}
          onTogglePreview={noop}
          onCopyPath={noop}
          listRepoFiles={listRepoFiles}
        />,
      );
      expect(listRepoFiles).not.toHaveBeenCalled();
    });

    it("does not list files for an external file, whose links stay unresolved", () => {
      const listRepoFiles = vi.fn(async () => ["notes/a.md"]);
      const { container } = render(
        <Viewer
          buffer={{ ...note, external: true }}
          onTogglePreview={noop}
          onCopyPath={noop}
          listRepoFiles={listRepoFiles}
        />,
      );
      expect(listRepoFiles).not.toHaveBeenCalled();
      expect(
        container.querySelectorAll(".viewer-wikilink-unresolved"),
      ).toHaveLength(2);
    });

    it("shows links as unresolved once listing the files fails", async () => {
      const { container } = render(
        <Viewer
          buffer={note}
          onTogglePreview={noop}
          onCopyPath={noop}
          listRepoFiles={async () => {
            throw new Error("down");
          }}
        />,
      );
      await vi.waitFor(() =>
        expect(
          container.querySelectorAll(".viewer-wikilink-unresolved"),
        ).toHaveLength(2),
      );
    });
  });

  it("renders HTML in a sandboxed iframe in preview mode, with the toggle back to code", () => {
    const { container } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "site/demo.html",
          content: "<h1>hi</h1>",
          preview: true,
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(screen.getByRole("button", { name: "コード" })).toBeTruthy();
    const frame = container.querySelector("iframe");
    expect(frame?.getAttribute("title")).toBe("site/demo.html");
    // Scripts run in an opaque origin: no same-origin access, popups, or top navigation.
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame?.getAttribute("src")).toBe(
      htmlFrameUrl(window.location.origin),
    );
  });

  it("shows the HTML source in CodeMirror when toggled off preview", () => {
    const { container } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "site/demo.html",
          content: "<h1>hi</h1>",
          preview: false,
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(screen.getByRole("button", { name: "プレビュー" })).toBeTruthy();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector(".viewer-cm")).toBeTruthy();
  });

  it("renders a csv as a sortable table, with the toggle back to text", () => {
    render(
      <Viewer
        buffer={{
          ...base,
          relPath: "data/report.csv",
          content: "name,size\nb,2\na,10\n",
          preview: true,
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(screen.getByRole("button", { name: "テキスト" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "size で並べ替え" }),
    ).toBeTruthy();
  });

  it("renders a jsonl as a table whose columns are the objects' keys", () => {
    render(
      <Viewer
        buffer={{
          ...base,
          relPath: "logs/run.jsonl",
          content: '{"type":"user","n":2}\n{"type":"assistant","n":10}\n',
          preview: true,
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(screen.getByRole("button", { name: "テキスト" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "type で並べ替え" }),
    ).toBeTruthy();
    expect(screen.getByRole("cell", { name: "assistant" })).toBeTruthy();
  });

  it("shows a csv as raw text once the table is toggled off", () => {
    render(
      <Viewer
        buffer={{
          ...base,
          relPath: "data/report.csv",
          content: "name,size\nb,2\n",
          preview: false,
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("button", { name: "テーブル" })).toBeTruthy();
  });

  it("leaves focus on the toggle when the Markdown preview has nothing to focus", () => {
    const md = { ...base, relPath: "README.md", content: "# t\n" };
    const { rerender } = render(
      <Viewer buffer={md} onTogglePreview={noop} onCopyPath={noop} />,
    );
    const toggle = screen.getByRole("button", { name: "プレビュー" });
    toggle.focus();
    rerender(
      <Viewer
        buffer={{ ...md, preview: true }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(document.activeElement).toBe(toggle);
  });

  it("focuses the text of a csv switched off the table, so Cmd+F reaches it", () => {
    const csv = {
      ...base,
      relPath: "data/report.csv",
      content: "name,size\nb,2\n",
      preview: true,
    };
    const { container, rerender } = render(
      <Viewer buffer={csv} onTogglePreview={noop} onCopyPath={noop} />,
    );
    rerender(
      <Viewer
        buffer={{ ...csv, preview: false }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(document.activeElement).toBe(container.querySelector(".cm-content"));
  });

  it("focuses the table of a csv, so the keys that scroll reach it", () => {
    const { container, rerender } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "data/report.csv",
          content: "name,size\nb,2\n",
          preview: true,
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
        focusNonce={0}
      />,
    );
    rerender(
      <Viewer
        buffer={{
          ...base,
          relPath: "data/report.csv",
          content: "name,size\nb,2\n",
          preview: true,
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
        focusNonce={1}
      />,
    );
    expect(document.activeElement).toBe(
      container.querySelector(".delimited-table"),
    );
  });

  it("focuses the editor content when the focus nonce changes (so Cmd+F reaches it)", () => {
    const { container, rerender } = render(
      <Viewer
        buffer={base}
        onTogglePreview={noop}
        onCopyPath={noop}
        focusNonce={0}
      />,
    );

    rerender(
      <Viewer
        buffer={base}
        onTogglePreview={noop}
        onCopyPath={noop}
        focusNonce={1}
      />,
    );
    expect(document.activeElement).toBe(container.querySelector(".cm-content"));
  });

  it("focuses the editor once content becomes ready after a first (uncached) open", () => {
    const { container, rerender } = render(
      <Viewer
        buffer={{ ...base, status: "loading", content: null }}
        onTogglePreview={noop}
        onCopyPath={noop}
        focusNonce={1}
      />,
    );
    // The editor is not mounted while loading, so there is nothing to focus yet.
    expect(container.querySelector(".cm-content")).toBeNull();

    // Same nonce: the refocus must be driven by the ready transition, not the nonce.
    rerender(
      <Viewer
        buffer={base}
        onTogglePreview={noop}
        onCopyPath={noop}
        focusNonce={1}
      />,
    );
    expect(document.activeElement).toBe(container.querySelector(".cm-content"));
  });

  it("falls back to focusing the section when there is no editor (preview)", () => {
    const { container, rerender } = render(
      <Viewer
        buffer={{ ...base, relPath: "README.md", preview: true }}
        onTogglePreview={noop}
        onCopyPath={noop}
        focusNonce={0}
      />,
    );
    const section = container.querySelector(".viewer-view");
    expect(section?.getAttribute("tabindex")).toBe("-1");

    rerender(
      <Viewer
        buffer={{ ...base, relPath: "README.md", preview: true }}
        onTogglePreview={noop}
        onCopyPath={noop}
        focusNonce={1}
      />,
    );
    expect(document.activeElement).toBe(section);
  });

  it("calls onTogglePreview on toggle click", () => {
    const onTogglePreview = vi.fn();
    render(
      <Viewer
        buffer={{ ...base, relPath: "README.md" }}
        onTogglePreview={onTogglePreview}
        onCopyPath={noop}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "プレビュー" }));
    expect(onTogglePreview).toHaveBeenCalled();
  });

  it("re-reads a CSV with the encoding picked next to the Text / Table toggle", () => {
    const onEncodingChange = vi.fn();
    render(
      <Viewer
        buffer={{ ...base, relPath: "data.csv", encoding: "shift_jis" }}
        onTogglePreview={noop}
        onEncodingChange={onEncodingChange}
        onCopyPath={noop}
      />,
    );
    const picker = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "文字コード",
    });
    expect(picker.value).toBe("shift_jis");
    expect(picker.nextElementSibling?.classList).toContain("viewer-toggle");
    fireEvent.change(picker, { target: { value: "euc_jp" } });
    expect(onEncodingChange).toHaveBeenCalledWith("euc_jp");
  });

  it("offers no encoding picker for a buffer that cannot be re-read from the repo", () => {
    const external = { ...base, repoPath: "", external: true };
    const media = { ...base, media: { kind: "image", url: "blob:x" } } as const;
    for (const buffer of [external, media]) {
      render(
        <Viewer
          buffer={buffer}
          onTogglePreview={noop}
          onEncodingChange={noop}
          onCopyPath={noop}
        />,
      );
      expect(screen.queryByRole("combobox", { name: "文字コード" })).toBeNull();
      cleanup();
    }
  });

  it("renders an image buffer as <img> pointing at the media URL", () => {
    const { container } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "assets/logo.png",
          content: null,
          media: { kind: "image", url: "blob:img-1" },
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    const img = container.querySelector("img.viewer-media");
    expect(img?.getAttribute("src")).toBe("blob:img-1");
  });

  it("renders a video buffer as <video controls>", () => {
    const { container } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "clip.mp4",
          content: null,
          media: { kind: "video", url: "blob:vid-1" },
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    const video = container.querySelector("video.viewer-media");
    expect(video?.getAttribute("src")).toBe("blob:vid-1");
    expect(video?.hasAttribute("controls")).toBe(true);
  });

  it("pauses and unloads the video while it is still in the document when the Viewer closes", () => {
    const seen: { connected: boolean; src: string | null }[] = [];
    function record(this: HTMLMediaElement) {
      seen.push({ connected: this.isConnected, src: this.getAttribute("src") });
    }
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(record);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(record);
    const { unmount } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "clip.webm",
          content: null,
          media: { kind: "video", url: "blob:vid-1" },
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    unmount();
    expect(seen).toEqual([
      { connected: true, src: "blob:vid-1" },
      { connected: true, src: null },
    ]);
  });

  it("keeps the video source after StrictMode re-runs the mount", () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(noop);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(noop);
    const { container } = render(
      <StrictMode>
        <Viewer
          buffer={{
            ...base,
            relPath: "clip.webm",
            content: null,
            media: { kind: "video", url: "blob:vid-1" },
          }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />
      </StrictMode>,
    );
    const video = container.querySelector("video.viewer-media");
    expect(video?.getAttribute("src")).toBe("blob:vid-1");
  });

  it("renders an audio buffer as <audio controls>", () => {
    const { container } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "voice.mp3",
          content: null,
          media: { kind: "audio", url: "blob:aud-1" },
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    const audio = container.querySelector("audio");
    expect(audio?.getAttribute("src")).toBe("blob:aud-1");
    expect(audio?.hasAttribute("controls")).toBe(true);
  });

  it("says the audio cannot be played when the webview fails to decode it", () => {
    const { container } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "voice.opus",
          content: null,
          media: { kind: "audio", url: "blob:aud-2" },
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    const audio = container.querySelector("audio");
    if (audio === null) throw new Error("no <audio>");
    fireEvent.error(audio);
    expect(container.querySelector("audio")).toBeNull();
    expect(screen.getByText("この形式の音声は再生できません")).toBeTruthy();
  });

  function stubFontLoading(load: () => Promise<void>) {
    const faces: { family: string; source: string }[] = [];
    const fonts = { add: vi.fn(), delete: vi.fn() };
    vi.stubGlobal(
      "FontFace",
      class {
        constructor(
          readonly family: string,
          readonly source: string,
        ) {
          faces.push({ family, source });
        }
        load = load;
      },
    );
    Object.defineProperty(document, "fonts", {
      value: fonts,
      configurable: true,
    });
    return { faces, fonts };
  }

  const fontBuffer: ViewerBuffer = {
    ...base,
    relPath: "fonts/Inter.woff2",
    content: null,
    media: { kind: "font", url: "blob:font-1" },
  };

  it("draws the sample text in the font loaded from the media URL", async () => {
    const { faces, fonts } = stubFontLoading(async () => undefined);
    const { container } = render(
      <Viewer buffer={fontBuffer} onTogglePreview={noop} onCopyPath={noop} />,
    );
    expect(
      await screen.findAllByText(
        "The quick brown fox jumps over the lazy dog. いろはにほへと 色は匂へど",
      ),
    ).toHaveLength(6);
    expect(faces).toHaveLength(1);
    expect(faces[0]?.source).toBe('url("blob:font-1")');
    expect(fonts.add).toHaveBeenCalledTimes(1);
    const families = [
      ...container.querySelectorAll<HTMLElement>(".viewer-font [style]"),
    ].map((el) => el.style.fontFamily);
    expect(families.length).toBeGreaterThan(1);
    expect(new Set(families)).toEqual(new Set([`"${faces[0]?.family}"`]));
  });

  it("says the font cannot be loaded when the webview rejects it", async () => {
    stubFontLoading(() => Promise.reject(new Error("bad font")));
    render(
      <Viewer buffer={fontBuffer} onTogglePreview={noop} onCopyPath={noop} />,
    );
    expect(
      await screen.findByText("このフォントは読み込めません"),
    ).toBeTruthy();
  });

  it("says the font cannot be loaded when loading never finishes", async () => {
    vi.useFakeTimers();
    stubFontLoading(() => new Promise<void>(noop));
    render(
      <Viewer buffer={fontBuffer} onTogglePreview={noop} onCopyPath={noop} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(screen.getByText("このフォントは読み込めません")).toBeTruthy();
  });

  it("shows a slow font once it finishes loading after the timeout", async () => {
    vi.useFakeTimers();
    let finish: () => void = noop;
    stubFontLoading(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <Viewer buffer={fontBuffer} onTogglePreview={noop} onCopyPath={noop} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(screen.getByText("このフォントは読み込めません")).toBeTruthy();
    await act(async () => {
      finish();
    });
    expect(screen.queryByText("このフォントは読み込めません")).toBeNull();
    expect(
      screen.getAllByText(
        "The quick brown fox jumps over the lazy dog. いろはにほへと 色は匂へど",
      ),
    ).toHaveLength(6);
  });

  it("removes the loaded font from the document when the tab closes", async () => {
    const { fonts } = stubFontLoading(async () => undefined);
    const { unmount } = render(
      <Viewer buffer={fontBuffer} onTogglePreview={noop} onCopyPath={noop} />,
    );
    await screen.findAllByText(
      "The quick brown fox jumps over the lazy dog. いろはにほへと 色は匂へど",
    );
    unmount();
    expect(fonts.delete).toHaveBeenCalledWith(fonts.add.mock.calls[0]?.[0]);
  });

  it("shows a placeholder instead of the raw bytes of a binary file", () => {
    const { container } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "clip.mkv",
          content: "\u001aE\u0000\u0000x",
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    expect(screen.getByText("このファイルはプレビューできません")).toBeTruthy();
    expect(container.querySelector(".viewer-cm")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "折り返して全体を表示" }),
    ).toBeNull();
  });

  it("toggles a binary file to its raw text from the toolbar", () => {
    const onTogglePreview = vi.fn();
    const { container, rerender } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "clip.mkv",
          content: "\u001aE\u0000\u0000x",
        }}
        onTogglePreview={onTogglePreview}
        onCopyPath={noop}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "テキスト" }));
    expect(onTogglePreview).toHaveBeenCalled();
    rerender(
      <Viewer
        buffer={{
          ...base,
          relPath: "clip.mkv",
          content: "\u001aE\u0000\u0000x",
          preview: true,
        }}
        onTogglePreview={onTogglePreview}
        onCopyPath={noop}
      />,
    );
    expect(container.querySelector(".viewer-cm")).not.toBeNull();
    expect(screen.queryByText("このファイルはプレビューできません")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "テキスト" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("toggles an image, video, audio or pdf to its raw text from the toolbar", () => {
    for (const kind of ["image", "video", "audio", "pdf"] as const) {
      const media = { kind, url: `blob:${kind}` };
      const onTogglePreview = vi.fn();
      const { container, rerender, unmount } = render(
        <Viewer
          buffer={{ ...base, relPath: "a.bin", content: null, media }}
          onTogglePreview={onTogglePreview}
          onCopyPath={noop}
        />,
      );
      const toggle = screen.getByRole("button", { name: "テキスト" });
      expect(toggle.getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(toggle);
      expect(onTogglePreview).toHaveBeenCalled();
      rerender(
        <Viewer
          buffer={{
            ...base,
            relPath: "a.bin",
            content: "\u0000raw",
            preview: true,
            media,
          }}
          onTogglePreview={onTogglePreview}
          onCopyPath={noop}
        />,
      );
      expect(container.querySelector(".viewer-cm")).not.toBeNull();
      expect(
        container.querySelector(".viewer-media, .viewer-pdf-frame"),
      ).toBeNull();
      expect(
        screen
          .getByRole("button", { name: "テキスト" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      expect(
        screen.getByRole("button", { name: "折り返して全体を表示" }),
      ).toBeTruthy();
      unmount();
    }
  });

  it("shows a text file without NUL characters as code with no toggle", () => {
    render(<Viewer buffer={base} onTogglePreview={noop} onCopyPath={noop} />);
    expect(screen.queryByText("このファイルはプレビューできません")).toBeNull();
    expect(screen.queryByRole("button", { name: "テキスト" })).toBeNull();
  });

  it("renders a pdf buffer in an iframe pointing at the media URL", () => {
    const { container } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "docs/spec.pdf",
          content: null,
          media: { kind: "pdf", url: "blob:pdf-1" },
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
      />,
    );
    const frame = container.querySelector("iframe.viewer-pdf-frame");
    expect(frame?.getAttribute("src")).toBe("blob:pdf-1");
    expect(frame?.getAttribute("title")).toBe("docs/spec.pdf");
  });

  it("keeps focus on the section when a pdf opens, so app shortcuts still reach the window", () => {
    const { container } = render(
      <Viewer
        buffer={{
          ...base,
          relPath: "docs/spec.pdf",
          content: null,
          media: { kind: "pdf", url: "blob:pdf-1" },
        }}
        onTogglePreview={noop}
        onCopyPath={noop}
        focusNonce={1}
      />,
    );
    expect(document.activeElement).toBe(
      container.querySelector(".viewer-view"),
    );
  });

  describe("remote images in the Markdown preview", () => {
    const md: ViewerBuffer = {
      ...base,
      relPath: "README.md",
      content:
        "![chart](https://img.example/a.png)\n\n![other](https://img.example/b.png)\n\n![local](docs/c.png)\n",
      preview: true,
    };

    function remoteSrcs(container: HTMLElement) {
      return Array.from(container.querySelectorAll("img")).map((img) =>
        img.getAttribute("src"),
      );
    }

    it("shows a load button instead of fetching a remote image", () => {
      const { container } = render(
        <Viewer buffer={md} onTogglePreview={noop} onCopyPath={noop} />,
      );
      expect(remoteSrcs(container)).toEqual(["docs/c.png"]);
      expect(
        screen.getByRole("button", { name: /chart/ }).getAttribute("title"),
      ).toBe("img.example から画像を読み込む");
    });

    it("loads only the clicked image, and keeps it loaded when the file changes", () => {
      const { container, rerender } = render(
        <Viewer buffer={md} onTogglePreview={noop} onCopyPath={noop} />,
      );
      fireEvent.click(screen.getByRole("button", { name: /chart/ }));
      expect(remoteSrcs(container)).toEqual([
        "https://img.example/a.png",
        "docs/c.png",
      ]);

      rerender(
        <Viewer
          buffer={{ ...md, content: `${md.content}\nmore\n` }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />,
      );
      expect(remoteSrcs(container)).toEqual([
        "https://img.example/a.png",
        "docs/c.png",
      ]);
    });

    it("keeps keyboard focus in the preview after a load button is activated", () => {
      const { container } = render(
        <Viewer buffer={md} onTogglePreview={noop} onCopyPath={noop} />,
      );
      const button = screen.getByRole("button", { name: /chart/ });
      button.focus();
      fireEvent.click(button);
      expect(document.activeElement).toBe(
        container.querySelector(".viewer-preview"),
      );
    });

    it("forgets loaded images when another file opens, even on returning to the first", () => {
      const { container, rerender } = render(
        <Viewer buffer={md} onTogglePreview={noop} onCopyPath={noop} />,
      );
      fireEvent.click(screen.getByRole("button", { name: /chart/ }));
      rerender(
        <Viewer
          buffer={{ ...md, relPath: "docs/OTHER.md" }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />,
      );
      expect(remoteSrcs(container)).toEqual(["docs/c.png"]);
      rerender(<Viewer buffer={md} onTogglePreview={noop} onCopyPath={noop} />);
      expect(remoteSrcs(container)).toEqual(["docs/c.png"]);
    });
  });

  describe("Mermaid diagrams that load remote content", () => {
    const md: ViewerBuffer = {
      ...base,
      relPath: "README.md",
      content:
        '```mermaid\nflowchart TD\n  A@{ img: "https://img.example/a.png" }\n```\n',
      preview: true,
    };

    afterEach(() => vi.clearAllMocks());

    const DRAWN_REMOTE_DIAGRAM =
      'iframe.viewer-mermaid-frame[srcdoc*="<svg data-drawn>"]';

    it("shows a button naming the host instead of drawing the diagram", async () => {
      const { container } = render(
        <Viewer buffer={md} onTogglePreview={noop} onCopyPath={noop} />,
      );
      const button = await screen.findByRole("button", {
        name: /img\.example/,
      });
      expect(button.textContent).toContain(
        "この図は img.example からコンテンツを読み込みます",
      );
      expect(container.querySelector("svg")).toBeNull();
      expect(mermaid.render).not.toHaveBeenCalled();
    });

    it("draws the diagram once its button is clicked, and keeps it drawn when the file changes", async () => {
      const { container, rerender } = render(
        <Viewer buffer={md} onTogglePreview={noop} onCopyPath={noop} />,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: /img\.example/ }),
      );
      await vi.waitFor(() =>
        expect(container.querySelector(DRAWN_REMOTE_DIAGRAM)).not.toBeNull(),
      );
      expect(document.activeElement).toBe(
        container.querySelector(".viewer-preview"),
      );

      rerender(
        <Viewer
          buffer={{ ...md, content: `${md.content}\nmore\n` }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />,
      );
      await vi.waitFor(() =>
        expect(container.querySelector(DRAWN_REMOTE_DIAGRAM)).not.toBeNull(),
      );
      expect(screen.queryByRole("button", { name: /img\.example/ })).toBeNull();
    });

    it("forgets drawn diagrams when another file with the same content opens", async () => {
      const { container, rerender } = render(
        <Viewer buffer={md} onTogglePreview={noop} onCopyPath={noop} />,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: /img\.example/ }),
      );
      await vi.waitFor(() =>
        expect(container.querySelector(DRAWN_REMOTE_DIAGRAM)).not.toBeNull(),
      );
      rerender(
        <Viewer
          buffer={{ ...md, relPath: "docs/OTHER.md" }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />,
      );
      await screen.findByRole("button", { name: /img\.example/ });
      expect(container.querySelector(DRAWN_REMOTE_DIAGRAM)).toBeNull();
    });
  });

  describe("line wrap toggle", () => {
    afterEach(() => localStorage.clear());

    it("explains itself in a tooltip and starts unwrapped", () => {
      const { container } = render(
        <Viewer buffer={base} onTogglePreview={noop} onCopyPath={noop} />,
      );
      const button = screen.getByRole("button", {
        name: "折り返して全体を表示",
      });
      expect(button.getAttribute("title")).toBe("折り返して全体を表示");
      expect(button.getAttribute("aria-pressed")).toBe("false");
      expect(container.querySelector(".cm-lineWrapping")).toBeNull();
    });

    it("wraps the code and unwraps it again", () => {
      const { container } = render(
        <Viewer buffer={base} onTogglePreview={noop} onCopyPath={noop} />,
      );
      const button = screen.getByRole("button", {
        name: "折り返して全体を表示",
      });
      fireEvent.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("true");
      expect(
        container.querySelector(".cm-content.cm-lineWrapping"),
      ).not.toBeNull();
      fireEvent.click(button);
      expect(container.querySelector(".cm-lineWrapping")).toBeNull();
    });

    it("keeps the same editor and hands focus back to it", () => {
      const { container } = render(
        <Viewer buffer={base} onTogglePreview={noop} onCopyPath={noop} />,
      );
      const editor = container.querySelector(".cm-editor");
      const button = screen.getByRole("button", {
        name: "折り返して全体を表示",
      });
      button.focus();
      expect(document.activeElement).toBe(button);
      fireEvent.click(button);
      expect(container.querySelector(".cm-editor")).toBe(editor);
      expect(document.activeElement).toBe(
        container.querySelector(".cm-content"),
      );
    });

    it("is absent until the file has loaded", () => {
      render(
        <Viewer
          buffer={{ ...base, status: "loading", content: null }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />,
      );
      expect(
        screen.queryByRole("button", { name: "折り返して全体を表示" }),
      ).toBeNull();
    });

    it("keeps the choice for the next file opened", () => {
      const first = render(
        <Viewer buffer={base} onTogglePreview={noop} onCopyPath={noop} />,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "折り返して全体を表示" }),
      );
      first.unmount();
      const { container } = render(
        <Viewer
          buffer={{ ...base, relPath: "src/other.ts" }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />,
      );
      expect(
        container.querySelector(".cm-content.cm-lineWrapping"),
      ).not.toBeNull();
    });

    it("is absent while a preview or media is shown", () => {
      const { rerender } = render(
        <Viewer
          buffer={{ ...base, relPath: "README.md", preview: true }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />,
      );
      expect(
        screen.queryByRole("button", { name: "折り返して全体を表示" }),
      ).toBeNull();
      rerender(
        <Viewer
          buffer={{ ...base, media: { kind: "image", url: "blob:img-1" } }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />,
      );
      expect(
        screen.queryByRole("button", { name: "折り返して全体を表示" }),
      ).toBeNull();
    });
  });
  describe("Markdown preview find", () => {
    const mdPreview: ViewerBuffer = {
      ...base,
      relPath: "README.md",
      content: "# Alpha\n\nalpha **beta** and ALPHA again\n",
      preview: true,
    };

    function pressFind(target: Element) {
      fireEvent.keyDown(target, { key: "f", metaKey: true });
    }

    it("opens a find bar on Cmd+F, counts matches, and steps through them", () => {
      const { container } = render(
        <Viewer buffer={mdPreview} onTogglePreview={noop} onCopyPath={noop} />,
      );
      const preview = container.querySelector(".viewer-preview");
      if (preview === null) throw new Error("preview not rendered");
      pressFind(preview);
      const input = screen.getByRole("textbox", { name: "検索" });
      fireEvent.change(input, { target: { value: "alpha" } });
      expect(screen.getByText("1 / 3")).toBeTruthy();
      fireEvent.keyDown(input, { key: "Enter" });
      expect(screen.getByText("2 / 3")).toBeTruthy();
      fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
      fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
      expect(screen.getByText("3 / 3")).toBeTruthy();
    });

    it("does not count icon glyph names as matches", () => {
      const { container } = render(
        <Viewer
          buffer={{
            ...mdPreview,
            content: "![pic](https://img.example/a.png)\n",
          }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />,
      );
      pressFind(container.querySelector(".viewer-preview") as Element);
      fireEvent.change(screen.getByRole("textbox", { name: "検索" }), {
        target: { value: "image" },
      });
      expect(screen.getByText("一致なし")).toBeTruthy();
    });

    it("does not scroll back to the active match when the file is re-read", async () => {
      const rangeProto = Range.prototype as Range;
      const original = rangeProto.getBoundingClientRect;
      rangeProto.getBoundingClientRect = () => new DOMRect(0, 500, 10, 10);
      try {
        const { container, rerender } = render(
          <Viewer
            buffer={mdPreview}
            onTogglePreview={noop}
            onCopyPath={noop}
          />,
        );
        const preview = container.querySelector(
          ".viewer-preview",
        ) as HTMLElement;
        pressFind(preview);
        fireEvent.change(screen.getByRole("textbox", { name: "検索" }), {
          target: { value: "alpha" },
        });
        preview.scrollTop = 123;
        rerender(
          <Viewer
            buffer={{ ...mdPreview, content: `${mdPreview.content}alpha\n` }}
            onTogglePreview={noop}
            onCopyPath={noop}
          />,
        );
        await vi.waitFor(() => expect(screen.getByText("1 / 4")).toBeTruthy());
        expect(preview.scrollTop).toBe(123);
      } finally {
        rangeProto.getBoundingClientRect = original;
      }
    });

    function withMatchesBelowThePane(run: () => Promise<void>) {
      const rangeProto = Range.prototype as Range;
      const original = rangeProto.getBoundingClientRect;
      rangeProto.getBoundingClientRect = () => new DOMRect(0, 500, 10, 10);
      return run().finally(() => {
        rangeProto.getBoundingClientRect = original;
      });
    }

    it("scrolls back to the only match when Enter is pressed", () =>
      withMatchesBelowThePane(async () => {
        const { container } = render(
          <Viewer
            buffer={mdPreview}
            onTogglePreview={noop}
            onCopyPath={noop}
          />,
        );
        const preview = container.querySelector(
          ".viewer-preview",
        ) as HTMLElement;
        pressFind(preview);
        const input = screen.getByRole("textbox", { name: "検索" });
        fireEvent.change(input, { target: { value: "again" } });
        expect(screen.getByText("1 / 1")).toBeTruthy();
        preview.scrollTop = 0;
        fireEvent.keyDown(input, { key: "Enter" });
        expect(preview.scrollTop).toBeGreaterThan(0);
      }));

    it("does not scroll when a query with no matches later gains one on a re-read", () =>
      withMatchesBelowThePane(async () => {
        const { container, rerender } = render(
          <Viewer
            buffer={mdPreview}
            onTogglePreview={noop}
            onCopyPath={noop}
          />,
        );
        const preview = container.querySelector(
          ".viewer-preview",
        ) as HTMLElement;
        pressFind(preview);
        fireEvent.change(screen.getByRole("textbox", { name: "検索" }), {
          target: { value: "zzz" },
        });
        preview.scrollTop = 42;
        rerender(
          <Viewer
            buffer={{ ...mdPreview, content: "zzz\n" }}
            onTogglePreview={noop}
            onCopyPath={noop}
          />,
        );
        await vi.waitFor(() => expect(screen.getByText("1 / 1")).toBeTruthy());
        expect(preview.scrollTop).toBe(42);
      }));

    it("matches text split by inline markup", () => {
      const { container } = render(
        <Viewer buffer={mdPreview} onTogglePreview={noop} onCopyPath={noop} />,
      );
      pressFind(container.querySelector(".viewer-preview") as Element);
      fireEvent.change(screen.getByRole("textbox", { name: "検索" }), {
        target: { value: "alpha beta" },
      });
      expect(screen.getByText("1 / 1")).toBeTruthy();
    });

    it("keeps the rendered preview DOM when the viewer re-renders with the same file", () => {
      const { container, rerender } = render(
        <Viewer buffer={mdPreview} onTogglePreview={noop} onCopyPath={noop} />,
      );
      const heading = container.querySelector(".viewer-preview h1");
      rerender(
        <Viewer
          buffer={{ ...mdPreview }}
          onTogglePreview={noop}
          onCopyPath={noop}
          focusNonce={1}
        />,
      );
      expect(container.querySelector(".viewer-preview h1")).toBe(heading);
    });

    it("re-counts when the previewed file changes", () => {
      const { container, rerender } = render(
        <Viewer buffer={mdPreview} onTogglePreview={noop} onCopyPath={noop} />,
      );
      pressFind(container.querySelector(".viewer-preview") as Element);
      fireEvent.change(screen.getByRole("textbox", { name: "検索" }), {
        target: { value: "alpha" },
      });
      rerender(
        <Viewer
          buffer={{ ...mdPreview, content: "alpha only\n" }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />,
      );
      return vi.waitFor(() => expect(screen.getByText("1 / 1")).toBeTruthy());
    });

    it("closes on Escape and on Cmd+F again", () => {
      const { container } = render(
        <Viewer buffer={mdPreview} onTogglePreview={noop} onCopyPath={noop} />,
      );
      const preview = container.querySelector(".viewer-preview") as Element;
      pressFind(preview);
      fireEvent.keyDown(screen.getByRole("textbox", { name: "検索" }), {
        key: "Escape",
      });
      expect(screen.queryByRole("textbox", { name: "検索" })).toBeNull();
      pressFind(preview);
      pressFind(screen.getByRole("textbox", { name: "検索" }));
      expect(screen.queryByRole("textbox", { name: "検索" })).toBeNull();
    });

    it("does not open over the code view", () => {
      const { container } = render(
        <Viewer
          buffer={{ ...mdPreview, preview: false }}
          onTogglePreview={noop}
          onCopyPath={noop}
        />,
      );
      pressFind(container.querySelector(".viewer-view") as Element);
      expect(container.querySelector(".terminal-find")).toBeNull();
    });
  });
});
