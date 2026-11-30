import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PastedImage, PastedText } from "../lib/paste-placeholder.js";
import { formatBytes } from "../lib/paste-preview-layout.js";
import type { PastePreview } from "./usePastePreview.js";
import "./PastePreviewPopover.css";

const MAX_TEXT_LINES = 2000;

function ImageBody({ number, image }: { number: number; image: PastedImage }) {
  const { t } = useTranslation();
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const caption = [
    t("terminal.pastePreview.image", { number }),
    size ? `${size.width}×${size.height}` : null,
    formatBytes(image.bytes),
  ].filter((part) => part !== null);
  return (
    <>
      <img
        className="paste-preview-image"
        src={image.url}
        alt={caption[0]}
        onLoad={(e) =>
          setSize({
            width: e.currentTarget.naturalWidth,
            height: e.currentTarget.naturalHeight,
          })
        }
      />
      <div className="paste-preview-caption">{caption.join(" · ")}</div>
    </>
  );
}

function linesBelow(el: HTMLElement): number {
  const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight) || 20;
  return Math.ceil(
    (el.scrollHeight - el.scrollTop - el.clientHeight) / lineHeight,
  );
}

function TextBody({ number, text }: { number: number; text: PastedText }) {
  const { t } = useTranslation();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [below, setBelow] = useState(0);
  const lines = text.text.split("\n");
  const shown = lines.slice(0, MAX_TEXT_LINES);
  const notShown = lines.length - shown.length;

  useLayoutEffect(() => {
    if (bodyRef.current) setBelow(linesBelow(bodyRef.current));
  }, []);

  return (
    <>
      <div className="paste-preview-header">
        <span className="paste-preview-title">
          {t("terminal.pastePreview.text", { number })}
        </span>
        <span className="paste-preview-meta">
          {t("terminal.pastePreview.lines", { count: lines.length })} ·{" "}
          {formatBytes(new TextEncoder().encode(text.text).length)}
        </span>
        {below > 0 && (
          <span className="paste-preview-hint">
            {t("terminal.pastePreview.scrollHint")}
          </span>
        )}
      </div>
      <div
        ref={bodyRef}
        className="paste-preview-text"
        onScroll={(e) => setBelow(linesBelow(e.currentTarget))}
      >
        {shown.map((line, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows are a fixed, positional listing.
          <div key={i} className="paste-preview-row">
            <span className="paste-preview-lineno">{i + 1}</span>
            <span className="paste-preview-line">{line}</span>
          </div>
        ))}
        {notShown > 0 && (
          <div className="paste-preview-row paste-preview-truncated">
            {t("terminal.pastePreview.notShown", { count: notShown })}
          </div>
        )}
      </div>
      {below > 0 && (
        <div className="paste-preview-more">
          {t("terminal.pastePreview.moreLines", { count: below })}
        </div>
      )}
    </>
  );
}

/** The content of a pasted placeholder, shown beside it while the pointer rests on either. */
export function PastePreviewPopover({
  preview,
  onPointerEnter,
  onPointerLeave,
}: {
  preview: PastePreview;
  onPointerEnter(): void;
  onPointerLeave(): void;
}) {
  const { placeholder, content, placement } = preview;
  return (
    <div
      className={`paste-preview paste-preview-${content.kind}`}
      role="tooltip"
      style={{
        left: placement.left,
        width: placement.width,
        top: placement.top,
        bottom: placement.bottom,
        maxHeight: placement.maxHeight,
      }}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
    >
      {content.kind === "image" ? (
        <ImageBody number={placeholder.number} image={content} />
      ) : (
        <TextBody number={placeholder.number} text={content} />
      )}
    </div>
  );
}
