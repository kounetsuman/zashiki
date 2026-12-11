/** A load finishing within this is shown without any loading indicator. */
export const SLOW_LOAD_MS = 200;
/** A load running past this says it may take longer still. */
export const LONG_LOAD_MS = 5000;

/** What the viewer is waiting for: history above the cached screen, output below it, or the live terminal. */
export type LoadKind = "earlier" | "newer" | "live";

/**
 * Whether the main area shows the live terminal or the cached screen of the Cockpit Terminal just
 * switched to. The cached screen stays until the switched-to terminal's history has been rebuilt
 * behind it (`ready`) and either the viewer scrolls or types (a `request`) or it shows the terminal's
 * `current` screen, which the live one would show as well.
 */
export type SwitchPreview =
  | { readonly phase: "live" }
  | {
      readonly phase: "cached";
      readonly cockpitTerminalId: string;
      readonly ready: boolean;
      readonly current: boolean;
      readonly request: {
        readonly kind: LoadKind;
        readonly since: number;
      } | null;
    };

export const LIVE: SwitchPreview = { phase: "live" };

/**
 * Switching shows the cached screen at once. A terminal with no cached screen has nothing to show
 * meanwhile, so it asks for the live one right away.
 */
export function switched(
  cockpitTerminalId: string,
  hasSnapshot: boolean,
  now: number,
): SwitchPreview {
  return {
    phase: "cached",
    cockpitTerminalId,
    ready: false,
    current: false,
    request: hasSnapshot ? null : { kind: "live", since: now },
  };
}

/** The viewer scrolled or typed: the wait starts at the first of these, the latest one says where. */
export function interacted(
  state: SwitchPreview,
  kind: LoadKind,
  now: number,
): SwitchPreview {
  if (state.phase === "live") return state;
  return { ...state, request: { kind, since: state.request?.since ?? now } };
}

/** The terminal came back into view: the viewer waits from now on. */
export function returned(state: SwitchPreview, now: number): SwitchPreview {
  if (state.phase === "live" || state.request === null) return state;
  return { ...state, request: { ...state.request, since: now } };
}

export function replayReady(state: SwitchPreview): SwitchPreview {
  return state.phase === "live" ? state : { ...state, ready: true };
}

/** A replay began arriving: whatever was ready behind the cached screen is being rebuilt again. */
export function replayStarted(state: SwitchPreview): SwitchPreview {
  return state.phase === "live" ? state : { ...state, ready: false };
}

/** The cached screen now shows the switched-to terminal as it is, not as it was left. */
export function currentScreenShown(
  state: SwitchPreview,
  cockpitTerminalId: string,
): SwitchPreview {
  if (state.phase === "live" || state.cockpitTerminalId !== cockpitTerminalId) {
    return state;
  }
  return { ...state, current: true };
}

export function shouldReveal(state: SwitchPreview): boolean {
  return (
    state.phase === "cached" &&
    state.ready &&
    (state.request !== null || state.current)
  );
}

/** The wait to show, once it has run past `SLOW_LOAD_MS`. */
export function slowLoad(
  state: SwitchPreview,
  now: number,
): { cockpitTerminalId: string; kind: LoadKind; elapsedMs: number } | null {
  if (state.phase === "live" || state.ready || state.request === null) {
    return null;
  }
  const elapsedMs = now - state.request.since;
  if (elapsedMs < SLOW_LOAD_MS) return null;
  return {
    cockpitTerminalId: state.cockpitTerminalId,
    kind: state.request.kind,
    elapsedMs,
  };
}

/** Input is dropped only once the wait is due on screen, so nothing typed before it shows is lost unseen. */
export function blocksInput(state: SwitchPreview, now: number): boolean {
  return slowLoad(state, now) !== null;
}

/** A wheel turn toward older history asks for what is above; toward newer, for what is below. */
export function wheelLoadKind(lines: number): LoadKind {
  return lines < 0 ? "earlier" : "newer";
}
