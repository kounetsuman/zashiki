/** How long the wheel rests before a gesture counts as over; trackpad momentum keeps it turning for up to a second. */
export const GESTURE_PAUSE_MS = 150;

/** When the wheel gesture that opened a view last turned, or `null` once that gesture is over. */
export type OpeningGesture = number | null;

/** The opening gesture after a wheel event at `now`: still going if the wheel has not rested since. */
export function wheelAfterOpening(
  gesture: OpeningGesture,
  now: number,
): OpeningGesture {
  return gesture !== null && now - gesture < GESTURE_PAUSE_MS ? now : null;
}
