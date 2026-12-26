export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export interface ScrollEdges {
  moreAbove: boolean;
  moreBelow: boolean;
}

/** WebKit reports fractional scroll positions on zoomed or Retina displays, so an end can sit up to a pixel short. */
const END_TOLERANCE_PX = 1;

export function scrollEdges({
  scrollTop,
  scrollHeight,
  clientHeight,
}: ScrollMetrics): ScrollEdges {
  return {
    moreAbove: scrollTop > END_TOLERANCE_PX,
    moreBelow: scrollTop + clientHeight < scrollHeight - END_TOLERANCE_PX,
  };
}
