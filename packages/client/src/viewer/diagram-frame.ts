import { paletteColor } from "../lib/palette.js";
/** The app's global rules a diagram inherits, so it measures and draws as it would in the app. */
export const DIAGRAM_BASE_CSS = `* { box-sizing: border-box; }
html, body { margin: 0; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans", sans-serif;
  font-size: 13px;
}`;

const previewCss =
  (): string => `html, body { overflow: hidden; background: transparent; }
body { color: ${paletteColor("--ui-text-body")}; }
body > svg { display: block; width: 100%; height: auto; }`;

/** Which images a framed diagram may load: only those inlined in it, or also ones from the web. */
export type DiagramImages = "inline" | "remote";

const FRAME_POLICY: Record<DiagramImages, string> = {
  inline:
    "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:",
  remote:
    "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob: https: http:; font-src data:",
};

function escapeAttribute(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/** A page holding only the diagram, whose policy lets it load no script and no other content. */
export function diagramFrameDocument(
  svg: string,
  images: DiagramImages = "inline",
): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeAttribute(
    FRAME_POLICY[images],
  )}"><style>${DIAGRAM_BASE_CSS}\n${previewCss()}</style></head><body>${svg}</body></html>`;
}

export interface DiagramFrameSize {
  /** CSS `max-width`, or null to fill the preview. */
  maxWidth: string | null;
  /** CSS `aspect-ratio`, or null when the drawing has no proportions to keep. */
  aspectRatio: string | null;
  /** CSS `height` for a drawing of fixed height. */
  height: string | null;
}

function pixels(value: string | null): number | null {
  if (value === null || !/^\s*[\d.]+(px)?\s*$/.test(value)) return null;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** How large the frame must be to show the drawing as the SVG itself asks to be shown. */
export function diagramFrameSize(svg: string): DiagramFrameSize {
  const element = new DOMParser()
    .parseFromString(svg, "text/html")
    .querySelector("svg");
  const size: DiagramFrameSize = {
    maxWidth: null,
    aspectRatio: null,
    height: null,
  };
  if (element === null) return size;
  const width = pixels(element.getAttribute("width"));
  const height = pixels(element.getAttribute("height"));
  const [, , boxWidth, boxHeight] = (element.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const maxWidth = pixels(element.style.maxWidth || null);
  if (maxWidth !== null) size.maxWidth = `${maxWidth}px`;
  else if (width !== null) size.maxWidth = `${width}px`;
  if (
    boxWidth !== undefined &&
    boxHeight !== undefined &&
    boxWidth > 0 &&
    boxHeight > 0
  ) {
    size.aspectRatio = `${boxWidth} / ${boxHeight}`;
  } else if (width !== null && height !== null) {
    size.aspectRatio = `${width} / ${height}`;
  } else if (height !== null) {
    size.height = `${height}px`;
  }
  return size;
}

/**
 * Shows a drawn diagram in a frame of its own that runs no script and fetches nothing but the
 * images `images` allows. The frame takes neither focus nor the pointer, so the app's keys keep
 * working and nothing in the read-only diagram can be followed.
 */
export function diagramFrame(
  svg: string,
  title: string,
  images: DiagramImages = "inline",
): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.className = "viewer-mermaid-frame";
  frame.setAttribute("sandbox", "");
  frame.title = title;
  frame.tabIndex = -1;
  frame.style.pointerEvents = "none";
  frame.srcdoc = diagramFrameDocument(svg, images);
  const { maxWidth, aspectRatio, height } = diagramFrameSize(svg);
  if (maxWidth !== null) frame.style.maxWidth = maxWidth;
  if (aspectRatio !== null) frame.style.aspectRatio = aspectRatio;
  if (height !== null) frame.style.height = height;
  return frame;
}
