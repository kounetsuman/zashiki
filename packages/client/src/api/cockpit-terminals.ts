import {
  type BackgroundTask,
  backgroundTasksResponseSchema,
  type CockpitTerminalHistoryResponse,
  type CockpitTerminalLastActivityResponse,
  cockpitTerminalHistoryResponseSchema,
  cockpitTerminalLastActivityResponseSchema,
  cockpitTerminalTailResponseSchema,
  type PastedText,
  type SessionCommitsResponse,
  type SessionEvent,
  type SessionImage,
  type SessionLink,
  type SessionSearchTerminal,
  type SessionTask,
  sessionCommitsResponseSchema,
  sessionImagesResponseSchema,
  sessionLinksResponseSchema,
  sessionPastedTextsResponseSchema,
  sessionSearchResponseSchema,
  sessionStatsResponseSchema,
  sessionTasksResponseSchema,
} from "@zashiki/shared";

import { authHeaders } from "../lib/token.js";
import { sessionImageUrl, sessionLinkFaviconUrl } from "../lib/url.js";

/** The read REST for how long each Cockpit Terminal has been left alone, what it last showed, and
 * the links and activity of its Claude Session. */
export interface CockpitTerminalsApi {
  lastActivity(
    signal?: AbortSignal,
  ): Promise<CockpitTerminalLastActivityResponse>;
  tail(cockpitTerminalId: string, signal?: AbortSignal): Promise<string[]>;
  /** `details` adds GitHub titles and states and other sites' page titles and favicons as far as the
   * server has looked them up, and starts looking up the rest; leave it off for polls that only need
   * the count. */
  links(
    cockpitTerminalId: string,
    signal?: AbortSignal,
    options?: { details?: boolean },
  ): Promise<SessionLink[]>;
  /** The images pasted into or returned to the Claude Session, oldest first, without their bytes. */
  images(
    cockpitTerminalId: string,
    signal?: AbortSignal,
  ): Promise<SessionImage[]>;
  /** The URL of one listed image's bytes, for `<img>`. */
  imageUrl(cockpitTerminalId: string, key: string): string;
  /** One listed image's bytes, typed by the server. */
  image(
    cockpitTerminalId: string,
    key: string,
    signal?: AbortSignal,
  ): Promise<Blob>;
  /** The texts pasted into the Claude Session, oldest first, without their full text. */
  pastedTexts(
    cockpitTerminalId: string,
    signal?: AbortSignal,
  ): Promise<PastedText[]>;
  /** One listed paste's full text. */
  pastedText(
    cockpitTerminalId: string,
    key: string,
    signal?: AbortSignal,
  ): Promise<string>;
  /** The task list Claude keeps for the Claude Session, in creation order. */
  tasks(
    cockpitTerminalId: string,
    signal?: AbortSignal,
  ): Promise<SessionTask[]>;
  /** The commits the Claude Session made, in the order it made them, and the pull request it created.
   * `details` adds the pull request's title as far as the server has looked it up. */
  commits(
    cockpitTerminalId: string,
    signal?: AbortSignal,
    options?: { details?: boolean },
  ): Promise<SessionCommitsResponse>;
  /** `git show --stat --patch` of one listed commit, by its full sha. */
  commitPatch(
    cockpitTerminalId: string,
    sha: string,
    signal?: AbortSignal,
  ): Promise<string>;
  /** What the Claude Session did, oldest first, for the Session Stats View. */
  stats(
    cockpitTerminalId: string,
    signal?: AbortSignal,
  ): Promise<SessionEvent[]>;
  /** What one subagent of the Claude Session did, read from its own transcript, oldest first. */
  subagentStats(
    cockpitTerminalId: string,
    agentId: string,
    signal?: AbortSignal,
  ): Promise<SessionEvent[]>;
  /** A page of the Claude Session's conversation read from its transcript, oldest first: the
   * newest page when `before` is omitted, else the one ending just before that item. */
  history(
    cockpitTerminalId: string,
    page: { before?: number; limit?: number },
    signal?: AbortSignal,
  ): Promise<CockpitTerminalHistoryResponse>;
  /** The Timeline events of every open Cockpit Terminal's Claude Session that hold `query`, by
   * terminal, the newest conversation first. */
  search(query: string, signal?: AbortSignal): Promise<SessionSearchTerminal[]>;
  /** The image URL for a link's `faviconOrigin`. */
  faviconUrl(origin: string): string;
  /** Every Cockpit Terminal's background tasks, running or not. */
  backgroundTasks(signal?: AbortSignal): Promise<BackgroundTask[]>;
}

export function createCockpitTerminalsApi(
  base: string,
  token: string,
  fetchFn: typeof fetch = fetch,
): CockpitTerminalsApi {
  const getJson = async (path: string, signal?: AbortSignal) => {
    const res = await fetchFn(`${base}${path}`, {
      headers: authHeaders(token),
      signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as unknown;
  };
  return {
    async lastActivity(signal) {
      return cockpitTerminalLastActivityResponseSchema.parse(
        await getJson("/api/cockpit-terminals/last-activity", signal),
      );
    },
    async tail(cockpitTerminalId, signal) {
      const query = new URLSearchParams({ id: cockpitTerminalId });
      const body = cockpitTerminalTailResponseSchema.parse(
        await getJson(`/api/cockpit-terminals/tail?${query}`, signal),
      );
      return body.lines;
    },
    async links(cockpitTerminalId, signal, options) {
      const query = new URLSearchParams({ id: cockpitTerminalId });
      if (options?.details === true) query.set("details", "1");
      const body = sessionLinksResponseSchema.parse(
        await getJson(`/api/cockpit-terminals/links?${query}`, signal),
      );
      return body.links;
    },
    async images(cockpitTerminalId, signal) {
      const query = new URLSearchParams({ id: cockpitTerminalId });
      const body = sessionImagesResponseSchema.parse(
        await getJson(`/api/cockpit-terminals/images?${query}`, signal),
      );
      return body.images;
    },
    imageUrl(cockpitTerminalId, key) {
      return sessionImageUrl(base, cockpitTerminalId, key, token);
    },
    async image(cockpitTerminalId, key, signal) {
      const res = await fetchFn(
        sessionImageUrl(base, cockpitTerminalId, key, token),
        {
          signal,
        },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.blob();
    },
    async pastedTexts(cockpitTerminalId, signal) {
      const query = new URLSearchParams({ id: cockpitTerminalId });
      const body = sessionPastedTextsResponseSchema.parse(
        await getJson(`/api/cockpit-terminals/pasted-texts?${query}`, signal),
      );
      return body.pastedTexts;
    },
    async pastedText(cockpitTerminalId, key, signal) {
      const query = new URLSearchParams({ id: cockpitTerminalId, key });
      const res = await fetchFn(
        `${base}/api/cockpit-terminals/pasted-text?${query}`,
        { headers: authHeaders(token), signal },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    },
    async tasks(cockpitTerminalId, signal) {
      const query = new URLSearchParams({ id: cockpitTerminalId });
      const body = sessionTasksResponseSchema.parse(
        await getJson(`/api/cockpit-terminals/tasks?${query}`, signal),
      );
      return body.tasks;
    },
    async commits(cockpitTerminalId, signal, options) {
      const query = new URLSearchParams({ id: cockpitTerminalId });
      if (options?.details === true) query.set("details", "1");
      return sessionCommitsResponseSchema.parse(
        await getJson(`/api/cockpit-terminals/commits?${query}`, signal),
      );
    },
    async commitPatch(cockpitTerminalId, sha, signal) {
      const query = new URLSearchParams({ id: cockpitTerminalId, sha });
      const res = await fetchFn(
        `${base}/api/cockpit-terminals/commit-patch?${query}`,
        { headers: authHeaders(token), signal },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    },
    async stats(cockpitTerminalId, signal) {
      const query = new URLSearchParams({ id: cockpitTerminalId });
      const body = sessionStatsResponseSchema.parse(
        await getJson(`/api/cockpit-terminals/stats?${query}`, signal),
      );
      return body.events;
    },
    async subagentStats(cockpitTerminalId, agentId, signal) {
      const query = new URLSearchParams({ id: cockpitTerminalId, agentId });
      const body = sessionStatsResponseSchema.parse(
        await getJson(`/api/cockpit-terminals/subagent-stats?${query}`, signal),
      );
      return body.events;
    },
    async history(cockpitTerminalId, page, signal) {
      const query = new URLSearchParams({ id: cockpitTerminalId });
      if (page.before !== undefined) query.set("before", String(page.before));
      if (page.limit !== undefined) query.set("limit", String(page.limit));
      return cockpitTerminalHistoryResponseSchema.parse(
        await getJson(`/api/cockpit-terminals/history?${query}`, signal),
      );
    },
    async search(query, signal) {
      const params = new URLSearchParams({ q: query });
      const body = sessionSearchResponseSchema.parse(
        await getJson(`/api/cockpit-terminals/search?${params}`, signal),
      );
      return body.terminals;
    },
    faviconUrl(origin) {
      return sessionLinkFaviconUrl(base, origin, token);
    },
    async backgroundTasks(signal) {
      const body = backgroundTasksResponseSchema.parse(
        await getJson("/api/background-tasks", signal),
      );
      return body.tasks;
    },
  };
}
