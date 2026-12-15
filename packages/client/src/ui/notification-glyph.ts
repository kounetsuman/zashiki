import type { Notification, NotifyKind } from "@zashiki/shared";

/** normal = something finished or started, attention = the user is needed, failure = it could not be done. */
export type NotificationTone = "normal" | "attention" | "failure";

export interface NotificationGlyph {
  /** Material Symbols icon name. */
  icon: string;
  tone: NotificationTone;
}

const KIND_GLYPH: Record<NotifyKind, NotificationGlyph> = {
  waiting: { icon: "hourglass_empty", tone: "attention" },
  done: { icon: "check_circle", tone: "normal" },
  subagent_start: { icon: "smart_toy", tone: "normal" },
  subagent_end: { icon: "smart_toy", tone: "normal" },
  shell_start: { icon: "terminal", tone: "normal" },
  shell_end: { icon: "terminal", tone: "normal" },
};

const LEVEL_GLYPH: Record<Notification["level"], NotificationGlyph> = {
  info: { icon: "info", tone: "normal" },
  warn: { icon: "warning", tone: "attention" },
  error: { icon: "error", tone: "failure" },
};

/** Entries saved before the server sent a kind start with the kind's emoji instead. */
const LEGACY_EMOJI_KIND: ReadonlyArray<[string, NotifyKind]> = [
  ["⏳", "waiting"],
  ["✅", "done"],
  ["🤖", "subagent_start"],
  ["🐚", "shell_start"],
];

const LEADING_EMOJI =
  /^(?:(?![\u00A9\u00AE])\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}]|\uFE0F|\u200D)+\s*/u;

export function notifyKindGlyph(kind: NotifyKind): NotificationGlyph {
  return KIND_GLYPH[kind];
}

export function notificationGlyph(n: Notification): NotificationGlyph {
  if (n.notifyKind !== undefined) return KIND_GLYPH[n.notifyKind];
  const legacy = LEGACY_EMOJI_KIND.find(([emoji]) => n.title.startsWith(emoji));
  if (legacy !== undefined) return KIND_GLYPH[legacy[1]];
  return LEVEL_GLYPH[n.level];
}

/** The icon stands in for a leading emoji, so the title is shown without it. */
export function notificationTitleText(title: string): string {
  return title.replace(LEADING_EMOJI, "") || title;
}
