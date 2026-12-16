import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { TEXT_ENCODINGS, type TextEncoding } from "@zashiki/shared";
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import {
  loadViewerLineWrap,
  saveViewerLineWrap,
} from "../lib/viewer-line-wrap.js";
import { formatFileSize, type TooLargeFile } from "../viewer/large-file.js";
import { renderMarkdown } from "../viewer/markdown.js";
import { renderMermaidBlocks } from "../viewer/mermaid.js";
import { isTableFile } from "../viewer/table-file.js";
import {
  encodingOf,
  isHtml,
  isMarkdown,
  type MediaSource,
  type ViewerBuffer,
} from "../viewer/viewer-model.js";
import { DelimitedTable } from "./DelimitedTable.js";
import { HtmlFrame } from "./HtmlFrame.js";
import { Loading } from "./Loading.js";
import { TerminalFindBar } from "./TerminalFindBar.js";
import { isFindShortcut } from "./terminal-key-handler.js";
import { usePreviewFind } from "./usePreviewFind.js";
import { useRepoFileList } from "./useRepoFileList.js";
import { viewerEditorExtensions } from "./viewer-editor.js";

/**
 * The second rendering a file offers, toggled from the toolbar. For a binary file it is the raw
 * text, shown in place of the "cannot be previewed" message; for media, in place of the media.
 */
type AlternateView =
  | "markdownPreview"
  | "htmlPreview"
  | "table"
  | "binaryText"
  | "mediaText";

const TOGGLE_LABEL: Record<AlternateView, { show: string; hide: string }> = {
  markdownPreview: { show: "viewer.preview", hide: "viewer.code" },
  htmlPreview: { show: "viewer.preview", hide: "viewer.code" },
  table: { show: "viewer.table", hide: "viewer.text" },
  binaryText: { show: "viewer.text", hide: "viewer.text" },
  mediaText: { show: "viewer.text", hide: "viewer.text" },
};

const ENCODING_LABEL: Record<TextEncoding, string> = {
  utf8: "UTF-8",
  shift_jis: "Shift_JIS",
  euc_jp: "EUC-JP",
};

const NO_REMOTE_IMAGES: ReadonlySet<string> = new Set();
const NO_REMOTE_DIAGRAMS: ReadonlySet<string> = new Set();

function clickedRemoteDiagram(event: MouseEvent): HTMLElement | null {
  if (!(event.target instanceof Element)) return null;
  if (event.target.closest(".viewer-mermaid-remote") === null) return null;
  return event.target.closest<HTMLElement>(".viewer-mermaid");
}

function clickedFileLink(event: MouseEvent): HTMLElement | null {
  if (!(event.target instanceof Element)) return null;
  return event.target.closest<HTMLElement>(
    "a.viewer-wikilink, a[data-repo-path]",
  );
}

function clickedRemoteImageSrc(event: MouseEvent): string | null {
  if (!(event.target instanceof Element)) return null;
  return (
    event.target
      .closest(".viewer-remote-image")
      ?.getAttribute("data-remote-src") ?? null
  );
}

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function lineWrapExtension(lineWrap: boolean) {
  return lineWrap ? EditorView.lineWrapping : [];
}

function isBinary(content: string | null): boolean {
  return content?.includes("\0") ?? false;
}

function alternateView(
  relPath: string,
  content: string | null,
  media: MediaSource | undefined,
): AlternateView | null {
  if (media !== undefined) return "mediaText";
  if (isMarkdown(relPath)) return "markdownPreview";
  if (isHtml(relPath)) return "htmlPreview";
  if (isTableFile(relPath)) return "table";
  if (isBinary(content)) return "binaryText";
  return null;
}

export interface ViewerProps {
  buffer: ViewerBuffer;
  onTogglePreview(): void;
  /** Shows the encoding picker for a repo text file (an external or media buffer has no re-read). */
  onEncodingChange?(encoding: TextEncoding): void;
  /** The copy button at the header's left edge copies the file's absolute path. */
  onCopyPath(): void;
  /** Reads a file held back for its size (the button shown while it waits for confirmation). */
  onOpenAnyway?(): void;
  /**
   * Request counter for focusing the viewer. Each time it changes, focuses the section.
   * App bumps it when a file is opened so opening a file focuses the viewer even on re-open
   * of the same file.
   */
  focusNonce?: number;
  /** 1-based line to scroll to and select once content is ready (from search / quick-open). */
  revealLine?: number;
  /** Bumped alongside revealLine so the same line can be re-revealed on a re-open. */
  revealNonce?: number;
  /** Called once a pending reveal has been applied, so the owner can clear it (no re-scroll on remount). */
  onRevealed?(): void;
  /** Lists a repo's files (repo-relative) for the Markdown preview's wiki links to resolve against. */
  listRepoFiles?(repoPath: string): Promise<readonly string[]>;
  /** Opens a repo file in the Viewer (a link to it in the Markdown preview was clicked). */
  onOpenFile?(repoPath: string, relPath: string): void;
}

function TooLargeMessage({
  tooLarge,
  onOpenAnyway,
}: {
  tooLarge: TooLargeFile;
  onOpenAnyway?(): void;
}) {
  const { t } = useTranslation();
  if (tooLarge.reason === "failedAfterConfirm") {
    return (
      <div className="viewer-message viewer-error" role="alert">
        {t("viewer.largeFileFailed")}
      </div>
    );
  }
  if (tooLarge.reason === "overMax") {
    return (
      <div className="viewer-message" role="status">
        {t("viewer.largeFileOverMax", {
          size: formatFileSize(tooLarge.size),
          max: formatFileSize(tooLarge.maxBytes),
        })}
      </div>
    );
  }
  return (
    <div className="viewer-message viewer-large-file" role="status">
      <span>
        {t("viewer.largeFileConfirm", { size: formatFileSize(tooLarge.size) })}
      </span>
      {onOpenAnyway !== undefined && (
        <button
          type="button"
          className="viewer-toggle viewer-open-anyway"
          onClick={onOpenAnyway}
        >
          {t("viewer.openAnyway")}
        </button>
      )}
    </div>
  );
}

/**
 * The CodeMirror instance (read-only; it just displays content). When polling
 * changes the content, the doc is swapped out. Editing is disabled, so cursor
 * position is not a concern.
 */
function CodeMirrorHost({
  buffer,
  lineWrap,
  revealLine,
  revealNonce,
  onRevealed,
}: Pick<ViewerProps, "buffer" | "revealLine" | "revealNonce" | "onRevealed"> & {
  lineWrap: boolean;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lineWrapCompartment = useRef(new Compartment()).current;
  const lineWrapRef = useRef(lineWrap);
  lineWrapRef.current = lineWrap;
  const revealedRef = useRef<number | undefined>(undefined);
  // Read the initial doc via a ref so the closure is fixed at view creation
  // time (avoid recreating the view on content changes; the content-sync effect
  // below swaps it out instead).
  const contentRef = useRef(buffer.content);
  contentRef.current = buffer.content;

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const language = new Compartment();
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: contentRef.current ?? "",
        extensions: [
          viewerEditorExtensions(language),
          lineWrapCompartment.of(lineWrapExtension(lineWrapRef.current)),
        ],
      }),
    });
    viewRef.current = view;
    // Infer the language from the file extension and load it asynchronously
    // (stays plain if none is found).
    const desc = LanguageDescription.matchFilename(languages, buffer.relPath);
    let cancelled = false;
    if (desc !== null) {
      void desc.load().then((support) => {
        if (!cancelled)
          view.dispatch({ effects: language.reconfigure(support) });
      });
    }
    return () => {
      cancelled = true;
      viewRef.current = null;
      view.destroy();
    };
    // Recreate only per relPath (do not recreate on content changes, so scroll
    // position is preserved).
  }, [buffer.relPath, lineWrapCompartment]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: lineWrapCompartment.reconfigure(lineWrapExtension(lineWrap)),
    });
  }, [lineWrap, lineWrapCompartment]);

  useEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    const next = buffer.content ?? "";
    if (view.state.doc.toString() === next) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: next },
    });
  }, [buffer.content]);

  // Scroll to and select the requested line once the doc is populated. Keyed on revealNonce so a
  // re-open with the same line re-scrolls, while content polling (buffer.content) never re-scrolls.
  // biome-ignore lint/correctness/useExhaustiveDependencies: buffer.content is a re-run trigger so the scroll can fire once the async read populates the doc.
  useEffect(() => {
    const view = viewRef.current;
    if (view === null || revealNonce === undefined || revealLine === undefined)
      return;
    if (revealedRef.current === revealNonce) return;
    const lineNo = Math.min(Math.max(revealLine, 1), view.state.doc.lines);
    const line = view.state.doc.line(lineNo);
    revealedRef.current = revealNonce;
    view.dispatch({
      selection: { anchor: line.from, head: line.to },
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
    onRevealed?.();
  }, [revealNonce, revealLine, buffer.content, onRevealed]);

  return <div className="viewer-cm" ref={hostRef} />;
}

function unloadVideo(video: HTMLVideoElement): void {
  video.pause();
  video.removeAttribute("src");
  video.load();
}

/** WebKit leaves a paused video's Live Text overlay on screen unless the video is unloaded while still attached. */
function VideoHost({ url, relPath }: { url: string; relPath: string }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  useLayoutEffect(() => {
    const video = videoRef.current;
    if (video === null) return;
    video.src = url;
    return () => unloadVideo(video);
  }, [url]);
  return (
    // biome-ignore lint/a11y/useMediaCaption: local media preview has no caption track
    <video ref={videoRef} className="viewer-media" controls>
      {relPath}
    </video>
  );
}

function AudioHost({ url, relPath }: { url: string; relPath: string }) {
  const { t } = useTranslation();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (failedUrl === url)
    return <div className="viewer-message">{t("viewer.audioUnsupported")}</div>;
  return (
    // biome-ignore lint/a11y/useMediaCaption: local media preview has no caption track
    <audio
      className="viewer-media viewer-audio"
      src={url}
      controls
      onError={() => setFailedUrl(url)}
    >
      {relPath}
    </audio>
  );
}

const FONT_SAMPLE_LATIN_GLYPHS = [
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  "abcdefghijklmnopqrstuvwxyz",
  "0123456789 !?&@#%*()[]{}<>",
];

const FONT_SAMPLE_SIZES = [12, 16, 24, 36, 48, 72];

/** After this long a still-loading font is reported as unloadable; it is still shown if it finishes later. */
const FONT_LOAD_TIMEOUT_MS = 8000;

let fontPreviewCount = 0;

/** A family name unique to one preview, so two open fonts (or a reloaded one) never share a face. */
function nextFontPreviewFamily(): string {
  fontPreviewCount += 1;
  return `zashiki-font-preview-${fontPreviewCount}`;
}

function FontHost({ url }: { url: string }) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<{ url: string; family: string } | null>(
    null,
  );
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useEffect(() => {
    const face = new FontFace(nextFontPreviewFamily(), `url("${url}")`);
    let active = true;
    const timer = setTimeout(() => setFailedUrl(url), FONT_LOAD_TIMEOUT_MS);
    face.load().then(
      () => {
        if (!active) return;
        clearTimeout(timer);
        document.fonts.add(face);
        setLoaded({ url, family: face.family });
      },
      () => {
        if (!active) return;
        clearTimeout(timer);
        setFailedUrl(url);
      },
    );
    return () => {
      active = false;
      clearTimeout(timer);
      document.fonts.delete(face);
    };
  }, [url]);
  if (loaded?.url !== url) {
    return failedUrl === url ? (
      <div className="viewer-message">{t("viewer.fontUnsupported")}</div>
    ) : (
      <Loading />
    );
  }
  const fontFamily = `"${loaded.family}"`;
  const glyphs = [...FONT_SAMPLE_LATIN_GLYPHS, t("viewer.fontSampleCjk")];
  return (
    <div className="viewer-font">
      <div className="viewer-font-glyphs" style={{ fontFamily }}>
        {glyphs.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      {FONT_SAMPLE_SIZES.map((size) => (
        <div key={size} className="viewer-font-sample">
          <span className="viewer-font-size">{size}px</span>
          <p style={{ fontFamily, fontSize: size }}>
            {t("viewer.fontSampleSentence")}
          </p>
        </div>
      ))}
    </div>
  );
}

function MediaHost({
  media,
  relPath,
}: {
  media: MediaSource;
  relPath: string;
}) {
  if (media.kind === "video") {
    return <VideoHost url={media.url} relPath={relPath} />;
  }
  if (media.kind === "audio")
    return <AudioHost url={media.url} relPath={relPath} />;
  if (media.kind === "font") return <FontHost url={media.url} />;
  if (media.kind === "pdf") {
    return (
      <iframe className="viewer-pdf-frame" title={relPath} src={media.url} />
    );
  }
  return <img className="viewer-media" src={media.url} alt={relPath} />;
}

/**
 * File viewer. Overlays the main-area body only while the viewer tab in the
 * unified tab bar is active. Displays read-only via CodeMirror 6 (line numbers,
 * extension-based syntax highlighting, one-dark); Markdown and HTML toggle
 * between code and preview. File editing is delegated to claude code and is not
 * done here (realtime updates come from polling on the App side).
 */
export function Viewer({
  buffer,
  onTogglePreview,
  onEncodingChange,
  onCopyPath,
  onOpenAnyway,
  focusNonce = 0,
  revealLine,
  revealNonce,
  onRevealed,
  listRepoFiles,
  onOpenFile,
}: ViewerProps) {
  const { t } = useTranslation();
  const sectionRef = useRef<HTMLElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const alternate = useMemo(
    () => alternateView(buffer.relPath, buffer.content, buffer.media),
    [buffer.relPath, buffer.content, buffer.media],
  );
  const showAlternate = alternate !== null && buffer.preview;
  const showsBinaryMessage = alternate === "binaryText" && !showAlternate;
  const showsMedia = alternate === "mediaText" && !showAlternate;
  const alternateIsText =
    alternate === "binaryText" || alternate === "mediaText";
  const showsCode =
    buffer.status === "ready" &&
    (alternateIsText ? showAlternate : !showAlternate);
  const [lineWrap, setLineWrap] = useState(() =>
    loadViewerLineWrap(browserStorage()),
  );
  const fileKey = `${buffer.repoPath}\0${buffer.relPath}`;
  const [loadedRemoteImages, setLoadedRemoteImages] =
    useState(NO_REMOTE_IMAGES);
  const [loadedRemoteImagesFile, setLoadedRemoteImagesFile] = useState(fileKey);
  const [renderedRemoteDiagrams, setRenderedRemoteDiagrams] =
    useState(NO_REMOTE_DIAGRAMS);
  if (loadedRemoteImagesFile !== fileKey) {
    setLoadedRemoteImagesFile(fileKey);
    setLoadedRemoteImages(NO_REMOTE_IMAGES);
    setRenderedRemoteDiagrams(NO_REMOTE_DIAGRAMS);
  }
  const showsMarkdownPreview = showAlternate && alternate === "markdownPreview";
  const wikiLinkFiles = useRepoFileList(
    listRepoFiles,
    buffer.repoPath,
    showsMarkdownPreview &&
      buffer.external !== true &&
      (buffer.content?.includes("[[") ?? false),
  );
  const previewHtml = useMemo(
    () =>
      showsMarkdownPreview
        ? renderMarkdown(buffer.content ?? "", {
            loadedRemoteImages,
            remoteImageLabel: (host) => t("viewer.loadRemoteImage", { host }),
            relPath: buffer.external === true ? undefined : buffer.relPath,
            wikiLinkFiles,
            wikiLinkMissingLabel: (target) =>
              t("viewer.wikiLinkMissing", { target }),
          })
        : "",
    [
      showsMarkdownPreview,
      buffer.content,
      buffer.relPath,
      buffer.external,
      loadedRemoteImages,
      wikiLinkFiles,
      t,
    ],
  );

  // A fresh object would make React re-set innerHTML on every render, wiping drawn diagrams and
  // the find bar's matches.
  const previewMarkup = useMemo(() => ({ __html: previewHtml }), [previewHtml]);

  const previewFind = usePreviewFind(
    previewRef,
    fileKey,
    buffer.status === "ready" &&
      showAlternate &&
      alternate === "markdownPreview",
  );

  const refocusPreviewOnRender = useRef(false);
  const loadClickedRemoteContent = useCallback((event: MouseEvent) => {
    const diagram = clickedRemoteDiagram(event);
    if (diagram !== null) {
      event.preventDefault();
      const source = diagram.dataset.mermaidSource ?? "";
      delete diagram.dataset.mermaidState;
      previewRef.current?.focus({ preventScroll: true });
      setRenderedRemoteDiagrams((prev) => new Set([...prev, source]));
      return;
    }
    const src = clickedRemoteImageSrc(event);
    if (src === null) return;
    event.preventDefault();
    refocusPreviewOnRender.current = true;
    setLoadedRemoteImages((prev) => new Set([...prev, src]));
  }, []);

  const handlePreviewClick = useCallback(
    (event: MouseEvent) => {
      const fileLink = clickedFileLink(event);
      if (fileLink !== null && clickedRemoteImageSrc(event) === null) {
        event.preventDefault();
        const path = fileLink.dataset.repoPath;
        if (path !== undefined) onOpenFile?.(buffer.repoPath, path);
        return;
      }
      loadClickedRemoteContent(event);
    },
    [onOpenFile, buffer.repoPath, loadClickedRemoteContent],
  );

  // The re-rendered HTML replaces the activated button, which would drop focus to the body.
  // biome-ignore lint/correctness/useExhaustiveDependencies: previewHtml is a re-run trigger, not read in the body.
  useLayoutEffect(() => {
    if (!refocusPreviewOnRender.current) return;
    refocusPreviewOnRender.current = false;
    previewRef.current?.focus({ preventScroll: true });
  }, [previewHtml]);

  const focusTarget = useCallback(
    () =>
      sectionRef.current?.querySelector<HTMLElement>(
        ".cm-content, .delimited-table, .viewer-html-frame",
      ) ?? null,
    [],
  );

  const toggleLineWrap = useCallback(() => {
    setLineWrap((prev) => {
      saveViewerLineWrap(browserStorage(), !prev);
      return !prev;
    });
    focusTarget()?.focus({ preventScroll: true });
  }, [focusTarget]);

  // Focus the content (not the section) on open, so the find keymap (Cmd+F) reaches the editor
  // and the keys that scroll reach whichever element owns the scroll. A first (uncached) open
  // mounts that element only once the read resolves, after the nonce bump, so status is a
  // trigger too. preventScroll avoids fighting a pending reveal-line scroll.
  // biome-ignore lint/correctness/useExhaustiveDependencies: focusNonce / buffer.status are re-run triggers, not read in the body.
  useEffect(() => {
    (focusTarget() ?? sectionRef.current)?.focus({ preventScroll: true });
  }, [focusNonce, buffer.status, focusTarget]);

  // The toggle hands the scroll and the find keymap to another element, so focus follows it —
  // to a real one only, leaving the toggle button focused where the rendering has none of its own.
  // biome-ignore lint/correctness/useExhaustiveDependencies: buffer.preview is a re-run trigger, not read in the body.
  useEffect(() => {
    focusTarget()?.focus({ preventScroll: true });
  }, [buffer.preview, focusTarget]);

  // Runs after every commit (no dep array): the preview div can remount with
  // value-identical HTML (e.g. a transient read error and recovery), which a
  // previewHtml-keyed effect would miss. renderMermaidBlocks claims blocks
  // synchronously and skips processed ones, so repeated calls are cheap no-ops.
  useEffect(() => {
    const host = previewRef.current;
    if (host === null) return;
    void renderMermaidBlocks(host, {
      renderedRemoteDiagrams,
      remoteDiagramLabel: (hosts) => t("viewer.remoteDiagram", { hosts }),
      remoteDiagramAction: t("viewer.renderRemoteDiagram"),
      diagramTitle: t("viewer.mermaidDiagram"),
    });
  });

  function readyContent() {
    if (showsMedia && buffer.media !== undefined)
      return <MediaHost media={buffer.media} relPath={buffer.relPath} />;
    if (showAlternate && alternate === "markdownPreview")
      return (
        // markdown-it escapes raw HTML with html:false (mitigates XSS).
        // biome-ignore lint/a11y/useKeyWithClickEvents: delegates clicks from the rendered load buttons and links, which handle the keyboard themselves
        // biome-ignore lint/a11y/noStaticElementInteractions: same delegation; the div itself is not interactive
        <div
          key={fileKey}
          ref={previewRef}
          tabIndex={-1}
          className="viewer-preview markdown-body"
          onClick={handlePreviewClick}
          // biome-ignore lint/security/noDangerouslySetInnerHtml: rendering already sanitized by markdown-it(html:false)
          dangerouslySetInnerHTML={previewMarkup}
        />
      );
    if (showAlternate && alternate === "htmlPreview")
      return (
        <HtmlFrame
          className="viewer-html-frame"
          title={buffer.relPath}
          html={buffer.content ?? ""}
        />
      );
    if (showsBinaryMessage)
      return (
        <div className="viewer-message">{t("viewer.binaryNoPreview")}</div>
      );
    if (showAlternate && alternate === "table")
      return (
        <DelimitedTable
          relPath={buffer.relPath}
          content={buffer.content ?? ""}
        />
      );
    return (
      <CodeMirrorHost
        buffer={buffer}
        lineWrap={lineWrap}
        revealLine={revealLine}
        revealNonce={revealNonce}
        onRevealed={onRevealed}
      />
    );
  }

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      className="viewer-view"
      aria-label={t("viewer.viewerLabel", { path: buffer.relPath })}
      onKeyDown={(e) => {
        // The code view's CodeMirror claims Cmd+F itself; the find bar claims it to close.
        if (e.defaultPrevented || !isFindShortcut(e)) return;
        if (!previewFind.open && previewRef.current === null) return;
        e.preventDefault();
        previewFind.toggleFind();
      }}
    >
      <div className="viewer-toolbar">
        {buffer.external !== true && (
          <button
            type="button"
            className="viewer-copy"
            aria-label={t("viewer.copyPathLabel")}
            title={t("common.copyAbsPath")}
            onClick={onCopyPath}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              content_copy
            </span>
          </button>
        )}
        <span className="viewer-path" title={buffer.relPath}>
          {buffer.relPath}
        </span>
        {showsCode && (
          <button
            type="button"
            className={`viewer-wrap${lineWrap ? " is-active" : ""}`}
            aria-label={t("viewer.lineWrap")}
            aria-pressed={lineWrap}
            title={t("viewer.lineWrap")}
            onClick={toggleLineWrap}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              wrap_text
            </span>
          </button>
        )}
        {onEncodingChange !== undefined &&
          buffer.external !== true &&
          buffer.media === undefined && (
            <select
              className="viewer-encoding"
              aria-label={t("viewer.encoding")}
              title={t("viewer.encoding")}
              value={encodingOf(buffer)}
              onChange={(e) => onEncodingChange(e.target.value as TextEncoding)}
            >
              {TEXT_ENCODINGS.map((encoding) => (
                <option key={encoding} value={encoding}>
                  {ENCODING_LABEL[encoding]}
                </option>
              ))}
            </select>
          )}
        {alternate !== null && (
          <button
            type="button"
            className={`viewer-toggle${showAlternate ? " is-active" : ""}`}
            aria-pressed={showAlternate}
            onClick={onTogglePreview}
          >
            {t(TOGGLE_LABEL[alternate][showAlternate ? "hide" : "show"])}
          </button>
        )}
      </div>
      <div className="viewer-body">
        {buffer.status === "loading" && <Loading />}
        {buffer.status === "error" && (
          <div className="viewer-message viewer-error" role="alert">
            {t("viewer.openFailed", { error: buffer.error })}
          </div>
        )}
        {buffer.status === "tooLarge" && buffer.tooLarge !== undefined && (
          <TooLargeMessage
            tooLarge={buffer.tooLarge}
            onOpenAnyway={onOpenAnyway}
          />
        )}
        {buffer.status === "ready" && readyContent()}
        {previewFind.open && (
          <TerminalFindBar
            labelScope="find"
            query={previewFind.query}
            results={previewFind.results}
            onQueryChange={previewFind.onQueryChange}
            onNext={() => previewFind.step("next")}
            onPrevious={() => previewFind.step("previous")}
            onClose={previewFind.closeFind}
          />
        )}
      </div>
    </section>
  );
}
