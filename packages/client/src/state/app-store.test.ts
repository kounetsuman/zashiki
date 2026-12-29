import type { CockpitTerminalInfo, ServerMessage } from "@zashiki/shared";
import { describe, expect, it } from "vitest";

import i18n from "../i18n/index.js";
import type { Notifier, NotifyOptions } from "../lib/notify.js";
import { ControlClient } from "../ws/control.js";
import { fakeWebSocketFactory } from "../ws/fake-websocket.js";
import { createAppStore, newestAddedCockpitTerminalId } from "./app-store.js";

function fakeControl() {
  const handlers = new Set<(m: ServerMessage) => void>();
  return {
    handlers,
    onMessage(fn: (m: ServerMessage) => void): () => void {
      handlers.add(fn);
      return () => handlers.delete(fn);
    },
    emit(m: ServerMessage): void {
      for (const fn of [...handlers]) fn(m);
    },
  };
}

function fakeNotifier() {
  const notified: NotifyOptions[] = [];
  const sounds: string[] = [];
  const notifier: Notifier = {
    isEnabled: () => true,
    setEnabled: () => undefined,
    applyServerConfig: () => undefined,
    permission: () => "granted",
    requestPermission: () => Promise.resolve("granted"),
    notify: (opts) => void notified.push(opts),
    playSound: (kind) => void sounds.push(kind),
    shouldShow: () => true,
  };
  return { notifier, notified, sounds };
}

const session: CockpitTerminalInfo = {
  cockpitTerminalId: "@1",
  name: "myrepo",
  org: "o",
  repo: "myrepo",
  state: "idle",
  title: "最初のプロンプト",
  active: true,
};

function sessionWith(cockpitTerminalId: string): CockpitTerminalInfo {
  return { ...session, cockpitTerminalId };
}

function setup() {
  const control = fakeControl();
  const { notifier, notified, sounds } = fakeNotifier();
  const selected: string[] = [];
  const focused: number[] = [];
  const reconnects: number[] = [];
  const lostTermRetries: number[] = [];
  let currentTermId: string | null = "term-current";
  const store = createAppStore({
    control,
    session: {
      select: (id) => void selected.push(id),
      reconnect: () => void reconnects.push(1),
      retryLostTerm: () => void lostTermRetries.push(1),
      getTermId: () => currentTermId,
    },
    notifier,
    focusWindow: () => void focused.push(1),
  });
  const changes: number[] = [];
  const unsubscribe = store.subscribe(() => void changes.push(1));
  return {
    control,
    notified,
    sounds,
    selected,
    focused,
    reconnects,
    lostTermRetries,
    store,
    changes,
    unsubscribe,
    setTermId: (id: string | null) => {
      currentTermId = id;
    },
  };
}

describe("newestAddedCockpitTerminalId", () => {
  it("returns the largest @N among newly added windows", () => {
    expect(
      newestAddedCockpitTerminalId(
        [sessionWith("@1")],
        [sessionWith("@1"), sessionWith("@3"), sessionWith("@10")],
      ),
    ).toBe("@10");
  });

  it("returns null when there is no increment", () => {
    expect(
      newestAddedCockpitTerminalId([sessionWith("@1")], [sessionWith("@1")]),
    ).toBeNull();
  });

  it("returns null when windows only decreased", () => {
    expect(
      newestAddedCockpitTerminalId(
        [sessionWith("@1"), sessionWith("@2")],
        [sessionWith("@1")],
      ),
    ).toBeNull();
  });

  it("returns the cockpitTerminalId for a single owned (UUID) addition (numeric @N assumptions cannot capture it)", () => {
    const uuid = "0954e103-14ff-4406-bc6c-325449ef07ba";
    expect(newestAddedCockpitTerminalId([], [sessionWith(uuid)])).toBe(uuid);
  });

  it("treats the last of next as newest for multiple simultaneous owned (UUID) additions", () => {
    const a = "0954e103-14ff-4406-bc6c-325449ef07ba";
    const b = "9fc5a92f-2222-4333-8444-555566667777";
    expect(
      newestAddedCockpitTerminalId([], [sessionWith(a), sessionWith(b)]),
    ).toBe(b);
  });
});

describe("createAppStore", () => {
  it("mirrors notifications.sync into the snapshot (full replacement)", () => {
    const t = setup();
    const items = [
      {
        id: "restart-required",
        level: "warn" as const,
        title: "設定変更",
        body: null,
        createdAt: 1,
        sticky: true,
        dismissible: false,
      },
    ];
    t.control.emit({ t: "notifications.sync", items });
    expect(t.store.getSnapshot().notifications).toEqual(items);
    // An empty sync wipes them all (retraction).
    t.control.emit({ t: "notifications.sync", items: [] });
    expect(t.store.getSnapshot().notifications).toEqual([]);
  });

  it("lists the orgs from a state.sync that arrived before the store subscribed, without selecting a terminal", () => {
    const factory = fakeWebSocketFactory();
    const control = new ControlClient({
      url: "ws://127.0.0.1:8790/ws/control?token=t",
      createWebSocket: factory.create,
    });
    control.connect();
    const ws = factory.instances[0];
    if (!ws) throw new Error("ws missing");
    ws.emitOpen();
    ws.emitMessage(
      JSON.stringify({
        t: "state.sync",
        cockpitTerminals: [],
        orgs: ["alpha", "beta"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    const selected: string[] = [];
    const store = createAppStore({
      control,
      session: {
        select: (id) => void selected.push(id),
        reconnect: () => undefined,
        retryLostTerm: () => undefined,
        getTermId: () => null,
      },
      notifier: fakeNotifier().notifier,
    });
    store.subscribe(() => undefined);
    expect(store.getSnapshot().orgs).toEqual(["alpha", "beta"]);
    expect(store.getSnapshot().selectedCockpitTerminalId).toBeNull();
    expect(selected).toEqual([]);
    control.dispose();
  });

  it("mirrors state.sync / error into the snapshot and notifies subscribers", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: { o: "#7aa2f7" },
      orgAliases: { o: "Octagon" },
    });
    expect(t.store.getSnapshot().cockpitTerminals).toEqual([session]);
    expect(t.store.getSnapshot().orgs).toEqual(["o"]);
    expect(t.store.getSnapshot().orgColors).toEqual({ o: "#7aa2f7" });
    expect(t.store.getSnapshot().orgAliases).toEqual({ o: "Octagon" });
    t.control.emit({ t: "error", code: "x", message: "boom" });
    expect(t.store.getSnapshot().lastError).toBe("x: boom");
    expect(t.changes.length).toBeGreaterThanOrEqual(2);
  });

  it("surfaces invalid_message as an actionable outdated-server hint (not the raw code)", () => {
    const t = setup();
    t.control.emit({
      t: "error",
      code: "invalid_message",
      message: "invalid client message",
    });
    const shown = t.store.getSnapshot().lastError;
    expect(shown).toBe(i18n.t("errorDialog.outdatedServer"));
    expect(shown).not.toContain("invalid_message");
  });

  it("does not surface unknown_term in a dialog and retries the current term with backoff", () => {
    const t = setup();
    t.control.emit({
      t: "error",
      code: "unknown_term",
      message: "termId term-current is not open",
    });
    // A desync caused by a server restart cannot be fixed by user action, so it is not surfaced in a dialog.
    expect(t.store.getSnapshot().lastError).toBeNull();
    // Retried with backoff: an immediate reattach loops when the term is lost again on every reopen.
    expect(t.lostTermRetries).toEqual([1]);
    expect(t.reconnects).toEqual([]);
  });

  it("ignores unknown_term targeting an already-reattached stale term (prevents double reattach)", () => {
    const t = setup();
    // The current term already has the new termId. A late error targeting a past termId must not trigger a reattach.
    t.control.emit({
      t: "error",
      code: "unknown_term",
      message: "termId term-stale is not open",
    });
    expect(t.store.getSnapshot().lastError).toBeNull();
    expect(t.lostTermRetries).toEqual([]);
  });

  it("clearError clears lastError and notifies subscribers", () => {
    const t = setup();
    t.control.emit({ t: "error", code: "x", message: "boom" });
    expect(t.store.getSnapshot().lastError).toBe("x: boom");
    const before = t.changes.length;
    t.store.clearError();
    expect(t.store.getSnapshot().lastError).toBeNull();
    expect(t.changes.length).toBeGreaterThan(before);
  });

  it("selectCockpitTerminal updates the selection state and calls session.select", () => {
    const t = setup();
    t.store.selectCockpitTerminal("@2");
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBe("@2");
    expect(t.selected).toEqual(["@2"]);
  });

  it("resizeNonce is 0 in the initial snapshot", () => {
    const t = setup();
    expect(t.store.getSnapshot().resizeNonce).toBe(0);
  });

  it("selectCockpitTerminal advances resizeNonce (on window switch, resends resize with the current view's actual size to reclaim a shared window)", () => {
    const t = setup();
    expect(t.store.getSnapshot().resizeNonce).toBe(0);
    t.store.selectCockpitTerminal("@2");
    expect(t.store.getSnapshot().resizeNonce).toBe(1);
    t.store.selectCockpitTerminal("@3");
    expect(t.store.getSnapshot().resizeNonce).toBe(2);
  });

  it("deselect resets selectedCockpitTerminalId to null", () => {
    const t = setup();
    t.store.selectCockpitTerminal("@2");
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBe("@2");
    const before = t.changes.length;
    t.store.deselect();
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBeNull();
    expect(t.changes.length).toBeGreaterThan(before);
  });

  it("deselect does not notify when already unselected (avoids a wasteful re-render)", () => {
    const t = setup();
    const before = t.changes.length;
    t.store.deselect();
    expect(t.changes.length).toBe(before);
  });

  it("calls session.reconnect on a term.reconnect that names this term", () => {
    const t = setup();
    t.control.emit({ t: "term.reconnect", termIds: ["term-current"] });
    expect(t.reconnects).toEqual([1]);
  });

  it("answers a refused restart in the user's language, not the server's sentence", () => {
    const t = setup();
    t.control.emit({
      t: "error",
      code: "restart_busy",
      message:
        "cockpit terminal 579fa8cf-4901-45cb-b9ec-17e229231a37 is running again",
    });
    const shown = t.store.getSnapshot().lastError;
    expect(shown).not.toBeNull();
    expect(shown).not.toContain("579fa8cf");
    expect(shown).not.toContain("restart_busy");
  });

  it("answers a restart that is already running the same way", () => {
    const t = setup();
    t.control.emit({
      t: "error",
      code: "restart_in_progress",
      message: "cockpit terminal x is already being restarted",
    });
    const shown = t.store.getSnapshot().lastError;
    expect(shown).not.toBeNull();
    expect(shown).not.toContain("restart_in_progress");
  });

  it("ignores a term.reconnect that names only other terms", () => {
    const t = setup();
    t.control.emit({ t: "term.reconnect", termIds: ["other-term"] });
    expect(t.reconnects).toEqual([]);
  });

  it("plays the sound and adds a session toast (org alias + summary) on notify", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: { o: "Org One" },
    });
    t.control.emit({
      t: "notify",
      kind: "waiting",
      cockpitTerminalId: "@1",
      title: "myrepo",
    });
    expect(t.sounds).toEqual(["waiting"]);
    expect(t.notified).toHaveLength(0);
    expect(t.store.getSnapshot().sessionToasts).toEqual([
      {
        cockpitTerminalId: "@1",
        kind: "waiting",
        org: "Org One",
        title: "最初のプロンプト",
      },
    ]);
  });

  it("does not toast for the already-selected terminal (still plays the sound)", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: [],
      orgColors: {},
      orgAliases: {},
    });
    t.store.selectCockpitTerminal("@1");
    t.control.emit({
      t: "notify",
      kind: "done",
      cockpitTerminalId: "@1",
      title: "myrepo",
    });
    expect(t.sounds).toEqual(["done"]);
    expect(t.store.getSnapshot().sessionToasts).toEqual([]);
  });

  it("activating a session toast brings to front, selects, and clears it", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: [],
      orgColors: {},
      orgAliases: {},
    });
    t.control.emit({
      t: "notify",
      kind: "done",
      cockpitTerminalId: "@1",
      title: "myrepo",
    });
    expect(t.store.getSnapshot().sessionToasts).toHaveLength(1);
    t.store.activateSessionToast("@1");
    expect(t.focused).toEqual([1]);
    expect(t.selected).toEqual(["@1"]);
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBe("@1");
    expect(t.store.getSnapshot().sessionToasts).toEqual([]);
  });

  it("drops a session toast when its terminal closes, and on manual dismiss", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@2")],
      orgs: [],
      orgColors: {},
      orgAliases: {},
    });
    t.control.emit({
      t: "notify",
      kind: "waiting",
      cockpitTerminalId: "@1",
      title: "",
    });
    t.control.emit({
      t: "notify",
      kind: "waiting",
      cockpitTerminalId: "@2",
      title: "",
    });
    expect(t.store.getSnapshot().sessionToasts).toHaveLength(2);
    t.store.dismissSessionToast("@2");
    expect(
      t.store.getSnapshot().sessionToasts.map((x) => x.cockpitTerminalId),
    ).toEqual(["@1"]);
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [sessionWith("@2")],
      orgs: [],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().sessionToasts).toEqual([]);
  });

  it("brings to front and selects the window on select, without notifying", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: [],
      orgColors: {},
      orgAliases: {},
    });
    t.control.emit({ t: "select", cockpitTerminalId: "@1" });
    expect(t.focused).toEqual([1]);
    expect(t.selected).toEqual(["@1"]);
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBe("@1");
    expect(t.notified).toHaveLength(0);
  });

  it("ignores select for an unknown (already-closed) window", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: [],
      orgColors: {},
      orgAliases: {},
    });
    t.control.emit({ t: "select", cockpitTerminalId: "@2" });
    expect(t.focused).toEqual([]);
    expect(t.selected).toEqual([]);
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBeNull();
  });

  it("auto-selects the newest added window on state.sync after markNewRequested", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.store.markNewRequested();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@5")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBe("@5");
    expect(t.selected).toEqual(["@5"]);
  });

  it("answers refused new-session options in the user's language and drops the pending new", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.store.markNewRequested();
    t.control.emit({
      t: "error",
      code: "new_options_refused",
      message: "--resume is set by Zashiki or cannot run in a Zashiki terminal",
    });
    expect(t.store.getSnapshot().lastError).toBe(
      i18n.t("errorDialog.newOptionsRefused"),
    );
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@5")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.selected).toEqual([]);
  });

  it("answers refused restart options like the other restart refusals, keeping a pending new", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.store.markNewRequested();
    t.control.emit({
      t: "error",
      code: "restart_options_refused",
      message: "--resume is set by Zashiki or cannot run in a Zashiki terminal",
    });
    expect(t.store.getSnapshot().lastError).toBe(
      i18n.t("errorDialog.restartOptionsRefused"),
    );
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@5")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.selected).toEqual(["@5"]);
  });

  it("still auto-selects the added window when an unknown_term arrives while the new request is pending", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.store.markNewRequested();
    t.control.emit({
      t: "error",
      code: "unknown_term",
      message: "termId term-current is not open",
    });
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@5")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBe("@5");
  });

  it("selects the largest @N (newest) when multiple windows are added at once", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.store.markNewRequested();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@7"), sessionWith("@3")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBe("@7");
  });

  it("does not auto-select on state.sync without markNewRequested", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@5")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBeNull();
    expect(t.selected).toEqual([]);
  });

  it("holds the selection when a sync adds no window after a new request, and selects once one is added next", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.store.markNewRequested();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBeNull();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@9")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBe("@9");
  });

  it("clears the pending new request on receiving error (prevents mistaking a failed request)", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.store.markNewRequested();
    t.control.emit({ t: "error", code: "unknown_org", message: "x" });
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@5")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().selectedCockpitTerminalId).toBeNull();
  });

  it("focusNonce is 0 in the initial snapshot", () => {
    const t = setup();
    expect(t.store.getSnapshot().focusNonce).toBe(0);
  });

  it("increments focusNonce by 1 when a new request is reflected and auto-selected", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().focusNonce).toBe(0);
    t.store.markNewRequested();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@5")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().focusNonce).toBe(1);
  });

  it("increments focusNonce each time a window is added across consecutive new requests", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.store.markNewRequested();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@2")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().focusNonce).toBe(1);
    t.store.markNewRequested();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@2"), sessionWith("@3")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().focusNonce).toBe(2);
  });

  it("does not increment focusNonce on a normal sync without markNewRequested", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@5")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().focusNonce).toBe(0);
  });

  it("does not increment focusNonce when a sync adds no window after a new request", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.store.markNewRequested();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().focusNonce).toBe(0);
  });

  it("focusTerminal increments focusNonce by 1 (double-clicking the list focuses the terminal)", () => {
    const t = setup();
    expect(t.store.getSnapshot().focusNonce).toBe(0);
    t.store.focusTerminal();
    expect(t.store.getSnapshot().focusNonce).toBe(1);
    t.store.focusTerminal();
    expect(t.store.getSnapshot().focusNonce).toBe(2);
  });

  it("does not increment focusNonce on selectCockpitTerminal (list/notification click)", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@2")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.store.selectCockpitTerminal("@2");
    expect(t.store.getSnapshot().focusNonce).toBe(0);
  });

  it("does not increment focusNonce when the pending release is triggered by an error", () => {
    const t = setup();
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    t.store.markNewRequested();
    t.control.emit({ t: "error", code: "unknown_org", message: "x" });
    t.control.emit({
      t: "state.sync",
      cockpitTerminals: [session, sessionWith("@5")],
      orgs: ["o"],
      orgColors: {},
      orgAliases: {},
    });
    expect(t.store.getSnapshot().focusNonce).toBe(0);
  });

  it("marks an account action in flight and clears it when account.status arrives", () => {
    const t = setup();
    expect(t.store.getSnapshot().accountRefreshing).toBe(false);

    t.store.beginAccountAction();
    expect(t.store.getSnapshot().accountRefreshing).toBe(true);

    t.control.emit({
      t: "account.status",
      loggedIn: true,
      email: "new@example.com",
    });
    const snap = t.store.getSnapshot();
    expect(snap.accountRefreshing).toBe(false);
    expect(snap.account).toEqual({ loggedIn: true, email: "new@example.com" });
  });

  it("attaches the real subscription to control on the first subscribe and detaches it on the last unsubscribe", () => {
    const control = fakeControl();
    const { notifier } = fakeNotifier();
    const store = createAppStore({
      control,
      session: {
        select: () => undefined,
        reconnect: () => undefined,
        retryLostTerm: () => undefined,
        getTermId: () => null,
      },
      notifier,
    });
    expect(control.handlers.size).toBe(0);
    const off1 = store.subscribe(() => undefined);
    const off2 = store.subscribe(() => undefined);
    expect(control.handlers.size).toBe(1);
    off1();
    expect(control.handlers.size).toBe(1);
    off2();
    expect(control.handlers.size).toBe(0);
  });
});
