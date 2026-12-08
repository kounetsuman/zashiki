import type { ConversationItem } from "@zashiki/shared";
import {
  memo,
  type RefObject,
  type UIEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type WheelEvent,
} from "react";
import { useTranslation } from "react-i18next";
import type { NumberedItem } from "../lib/conversation-window.js";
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

/**
 * Keeps what the reader looks at in place while entries above it change height, as entries skipped
 * by `content-visibility` do once first drawn. WebKit has no scroll anchoring of its own.
 */
function useScrollAnchor(
  scrollRef: RefObject<HTMLDivElement | null>,
  items: readonly NumberedItem[],
): void {
  const observerRef = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const heights = new WeakMap<Element, number>();
    const observer = new ResizeObserver((entries) => {
      let shift = 0;
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        const height = target.offsetHeight;
        const before = heights.get(target);
        heights.set(target, height);
        if (before !== undefined && target.offsetTop + before <= el.scrollTop)
          shift += height - before;
      }
      if (shift !== 0) el.scrollTop += shift;
    });
    observerRef.current = observer;
    return () => observer.disconnect();
  }, [scrollRef]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new page brings entries to watch.
  useEffect(() => {
    const el = scrollRef.current;
    const observer = observerRef.current;
    if (el === null || observer === null) return;
    for (const entry of el.querySelectorAll(".conversation-entry"))
      observer.observe(entry);
  }, [items]);
}

/**
 * The earlier conversation of a Claude Session, read-only and laid over its terminal. Opens at its
 * newest end; scrolling down past it returns to the terminal, scrolling up loads older pages.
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
  // Kept across prepends so the reader stays on the same line; null opens at the newest end.
  const fromBottomRef = useRef<number | null>(null);
  useScrollAnchor(scrollRef, items);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a prepended page is what moves the content under the reader.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el === null) return;
    el.scrollTop = el.scrollHeight - (fromBottomRef.current ?? el.clientHeight);
    if (fromBottomRef.current === null) el.focus();
    if (el.scrollTop < LOAD_OLDER_WITHIN_PX) onLoadOlder();
  }, [items]);

  const onScroll = (e: UIEvent<HTMLDivElement>): void => {
    const el = e.currentTarget;
    fromBottomRef.current = el.scrollHeight - el.scrollTop;
    if (el.scrollTop < LOAD_OLDER_WITHIN_PX) onLoadOlder();
  };

  const onWheel = (e: WheelEvent<HTMLDivElement>): void => {
    const el = e.currentTarget;
    if (e.deltaY > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1)
      onClose();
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
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the wheel past the newest end returns to the terminal; Escape and the button do the same from the keyboard */}
      <div
        ref={scrollRef}
        className="conversation-history-scroll"
        tabIndex={-1}
        onScroll={onScroll}
        onWheel={onWheel}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
        onClick={(e) => {
          const link = (e.target as HTMLElement).closest("a");
          if (link?.getAttribute("href") === "#") e.preventDefault();
        }}
      >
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
    </section>
  );
}
