import {
  appearedPlaceholders,
  countPlaceholders,
  type PastedContent,
  type PastedImage,
  type PastePlaceholder,
  type PasteStore,
  type PlaceholderCounts,
  pastedLineCounts,
  previewedPastedText,
} from "./paste-placeholder.js";

/** How long a paste waits for Claude Code to show its placeholder before it is given up. */
export const PASTE_BIND_TIMEOUT_MS = 10_000;

/** How soon Claude Code shows the placeholder of an image paste it accepted. */
export const IMAGE_PASTE_SHOWN_WITHIN_MS = 3_000;

export interface PasteBinderDeps {
  now(): number;
  /** The terminal lines where Claude Code draws its prompt (the bottom screen). */
  readScreen(): string[];
  store: PasteStore;
  revoke(url: string): void;
}

interface Pending {
  cockpitTerminalId: string;
  kind: PastePlaceholder["kind"];
  before: PlaceholderCounts;
  pastedAt: number;
  deadline: number;
  lineCounts: number[];
  placeholder: PastePlaceholder | null;
  /** undefined while the image is still being read; null when there was none to read. */
  content: PastedContent | null | undefined;
}

/**
 * Ties each paste zashiki sees to the placeholder Claude Code shows for it: the one that newly
 * appears on the screen after the paste. Claude Code numbers pastes itself (images and texts share
 * the count, and it does not always start at 1), so the number is read off the screen, not counted.
 */
export class PasteBinder {
  private pendings: Pending[] = [];

  constructor(private readonly deps: PasteBinderDeps) {}

  get waiting(): boolean {
    return this.pendings.length > 0;
  }

  /**
   * An image paste still without a placeholder well after it was made was dropped by Claude Code
   * (a dialog had the keys), so the next one gives it up rather than let it take its placeholder.
   */
  expectImage(
    cockpitTerminalId: string,
    image: Promise<PastedImage | null>,
  ): void {
    this.screenChanged();
    const droppedBefore = this.deps.now() - IMAGE_PASTE_SHOWN_WITHIN_MS;
    for (const dropped of this.pendings.filter(
      (p) =>
        p.kind === "image" &&
        p.placeholder === null &&
        p.pastedAt < droppedBefore,
    )) {
      this.release(dropped.content);
      this.remove(dropped);
    }
    const pending = this.open(cockpitTerminalId, "image", []);
    pending.content = undefined;
    void image.then(
      (content) => this.resolveImage(pending, content),
      () => this.resolveImage(pending, null),
    );
  }

  /**
   * A text paste Claude Code shows inline never gets a placeholder, so a text paste still waiting
   * when the next one arrives is given up rather than left to take the next one's placeholder.
   */
  expectText(cockpitTerminalId: string, text: string): void {
    this.screenChanged();
    for (const waiting of this.pendings.filter((p) => p.kind === "text")) {
      this.remove(waiting);
    }
    const pending = this.open(
      cockpitTerminalId,
      "text",
      pastedLineCounts(text),
    );
    pending.content = {
      kind: "text",
      text: previewedPastedText(text),
      lines: 0,
    };
  }

  screenChanged(): void {
    this.expire();
    if (!this.pendings.some((p) => p.placeholder === null)) return;
    const screen = this.deps.readScreen();
    for (const pending of this.pendings) {
      if (pending.placeholder !== null) continue;
      pending.placeholder = placeholderFor(
        pending,
        appearedPlaceholders(pending.before, screen),
      );
      if (pending.placeholder !== null)
        this.countAsSeenByOtherPendings(pending.placeholder);
    }
    for (const pending of [...this.pendings]) this.bind(pending);
  }

  /** Gives up every paste still waiting: the screen it was measured against is gone. */
  dispose(): void {
    for (const pending of this.pendings) this.release(pending.content);
    this.pendings = [];
  }

  private open(
    cockpitTerminalId: string,
    kind: Pending["kind"],
    lineCounts: number[],
  ): Pending {
    this.expire();
    const pastedAt = this.deps.now();
    const pending: Pending = {
      cockpitTerminalId,
      kind,
      before: countPlaceholders(this.deps.readScreen()),
      pastedAt,
      deadline: pastedAt + PASTE_BIND_TIMEOUT_MS,
      lineCounts,
      placeholder: null,
      content: null,
    };
    this.pendings.push(pending);
    return pending;
  }

  private resolveImage(pending: Pending, content: PastedImage | null): void {
    if (!this.pendings.includes(pending)) {
      this.release(content);
      return;
    }
    pending.content = content;
    if (content === null) this.remove(pending);
    else this.bind(pending);
  }

  private countAsSeenByOtherPendings(placeholder: PastePlaceholder): void {
    for (const other of this.pendings) {
      if (other.placeholder !== null) continue;
      other.before.set(
        placeholder.text,
        (other.before.get(placeholder.text) ?? 0) + 1,
      );
    }
  }

  private bind(pending: Pending): void {
    const { placeholder, content } = pending;
    if (placeholder === null || content === undefined || content === null) {
      return;
    }
    const bound =
      content.kind === "text" && placeholder.kind === "text"
        ? { ...content, lines: placeholder.lines }
        : content;
    this.deps.store.set(pending.cockpitTerminalId, placeholder, bound);
    this.remove(pending);
  }

  private expire(): void {
    const now = this.deps.now();
    for (const pending of [...this.pendings]) {
      if (now <= pending.deadline) continue;
      this.release(pending.content);
      this.remove(pending);
    }
  }

  private remove(pending: Pending): void {
    this.pendings = this.pendings.filter((p) => p !== pending);
  }

  private release(content: PastedContent | null | undefined): void {
    if (content?.kind === "image") this.deps.revoke(content.url);
  }
}

/**
 * Image pastes wait in paste order and take the new placeholders in screen order. Only the latest
 * text paste waits, so it takes the last new placeholder with its line count: the newest number.
 */
function placeholderFor(
  pending: Pending,
  appeared: PastePlaceholder[],
): PastePlaceholder | null {
  if (pending.kind === "image") {
    return appeared.find((p) => p.kind === "image") ?? null;
  }
  return (
    [...appeared]
      .reverse()
      .find((p) => p.kind === "text" && pending.lineCounts.includes(p.lines)) ??
    null
  );
}
