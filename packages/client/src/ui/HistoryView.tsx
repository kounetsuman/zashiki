import type { ConversationItem } from "@zashiki/shared";
import { memo, type UIEvent, useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { NumberedItem } from "../lib/conversation-window.js";
import {
  type OpeningGesture,
  wheelAfterOpening,
} from "../lib/opening-gesture.js";
import { renderMarkdown } from "../viewer/markdown.js";

/** How close to the top scrolling brings in the next older page. */
const LOAD_OLDER_WITHIN_PX = 400;

const ConversationEntry = memo(function ConversationEntry({
  item,
}: {
  item: ConversationItem;
}) {
  const { t } = useTranslation();
  const markup = useMemo(
    () =>
      item.kind === "assistant_text"
        ? { __html: renderMarkdown(item.text) }
        : null,
    [item],
  );
  const images = item.images ?? 0;
  return (
    <div className="conversation-entry" data-kind={item.kind}>
      {item.kind === "compact" && t("terminal.history.compacted")}
      {item.kind === "prompt" && (
        <div className="conversation-prompt">{item.text}</div>
      )}
      {markup !== null && (
        <div
          className="conversation-reply"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: rendering already sanitized by markdown-it(html:false)
          dangerouslySetInnerHTML={markup}
        />
      )}
      {item.kind === "tool_use" && (
        <div className="conversation-tool">
          <span className="conversation-tool-name">{item.tool}</span>
          <span className="conversation-tool-input">{item.text}</span>
        </div>
      )}
      {item.kind === "tool_result" && item.text !== "" && (
        <pre className="conversation-tool-result">{item.text}</pre>
      )}
      {images > 0 && (
        <span className="conversation-images">
          {t("terminal.history.images", { count: images })}
        </span>
      )}
    </div>
  );
});

/** How far up the reader has scrolled from the newest end; the scroller is laid out from its bottom. */
function distanceFromNewest(el: HTMLElement): number {
  return Math.abs(el.scrollTop);
}

function distanceFromOldest(el: HTMLElement): number {
  return el.scrollHeight - el.clientHeight - distanceFromNewest(el);
}

/**
 * The earlier conversation of a Claude Session, read-only and laid over its terminal. Opens at its
 * newest end; scrolling down past it returns to the terminal, scrolling up to the top loads the next
 * older page. The wheel gesture that opened it, trackpad momentum included, runs out without moving it.
 *
 * The scroller is laid out from its bottom (`column-reverse`), so it opens at the newest end and stays
 * on the same lines when older pages are prepended, without moving the scroll position by hand. Entries
 * are drawn at their real height: one growing below the reader would push the lines being read up.
 */
export function HistoryView({
  items,
  reachesFirst,
  loadingOlder,
  onLoadOlder,
  onClose,
}: {
  items: readonly NumberedItem[];
  reachesFirst: boolean;
  loadingOlder: boolean;
  onLoadOlder(): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const openingGesture = useRef<OpeningGesture>(performance.now());
  const latest = useRef({ onLoadOlder, onClose });
  latest.current = { onLoadOlder, onClose };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const onWheel = (e: WheelEvent): void => {
      openingGesture.current = wheelAfterOpening(
        openingGesture.current,
        performance.now(),
      );
      if (openingGesture.current !== null) e.preventDefault();
      else if (e.deltaY > 0 && distanceFromNewest(el) < 1)
        latest.current.onClose();
      else if (e.deltaY < 0 && distanceFromOldest(el) < LOAD_OLDER_WITHIN_PX)
        latest.current.onLoadOlder();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onScroll = (e: UIEvent<HTMLDivElement>): void => {
    if (distanceFromOldest(e.currentTarget) < LOAD_OLDER_WITHIN_PX)
      onLoadOlder();
  };

  return (
    <section
      className="conversation-history"
      aria-label={t("terminal.history.title")}
    >
      <header className="conversation-history-header">
        <span>{t("terminal.history.title")}</span>
        <button
          type="button"
          className="conversation-history-close"
          onClick={onClose}
          title={t("terminal.history.backHint")}
        >
          {t("terminal.history.back")}
        </button>
      </header>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape here and the button both return to the terminal; the click only keeps placeholder links from navigating */}
      <div
        ref={scrollRef}
        className="conversation-history-scroll"
        tabIndex={-1}
        onScroll={onScroll}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
        onClick={(e) => {
          const link = (e.target as HTMLElement).closest("a");
          if (link?.getAttribute("href") === "#") e.preventDefault();
        }}
      >
        <div className="conversation-history-content">
          <div className="conversation-history-edge">
            {reachesFirst
              ? t("terminal.history.start")
              : loadingOlder
                ? t("terminal.history.loading")
                : ""}
          </div>
          {items.map(({ number, item }) => (
            <ConversationEntry key={number} item={item} />
          ))}
        </div>
      </div>
    </section>
  );
}
