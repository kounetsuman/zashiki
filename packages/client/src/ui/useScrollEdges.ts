import { type RefObject, useEffect, useState } from "react";
import { type ScrollEdges, scrollEdges } from "./scroll-edges.js";

const NOTHING_HIDDEN: ScrollEdges = { moreAbove: false, moreBelow: false };

/** Rows added, removed, or collapsed change the height without a scroll event, so `contentRef` is observed too. */
export function useScrollEdges(
  scrollRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
): ScrollEdges {
  const [edges, setEdges] = useState<ScrollEdges>(NOTHING_HIDDEN);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const update = () => {
      const next = scrollEdges(scroller);
      setEdges((prev) =>
        prev.moreAbove === next.moreAbove && prev.moreBelow === next.moreBelow
          ? prev
          : next,
      );
    };
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    resizeObserver?.observe(scroller);
    if (contentRef.current) resizeObserver?.observe(contentRef.current);
    return () => {
      scroller.removeEventListener("scroll", update);
      resizeObserver?.disconnect();
    };
  }, [scrollRef, contentRef]);

  return edges;
}
