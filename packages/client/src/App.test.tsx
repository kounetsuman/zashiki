// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  type ClientMessage,
  type CockpitTerminalInfo,
  type DashboardSettings,
  DEFAULT_DASHBOARD_SETTINGS,
  DEFAULT_FILE_SIZE_LIMITS,
  DEFAULT_FOOTER_THRESHOLDS,
  DEFAULT_NOTIFICATION_SETTINGS,
  notifyNotification,
  type ServerMessage,
} from "@zashiki/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import type { CockpitTerminalsApi } from "./api/cockpit-terminals.js";
import type { CrashApi } from "./api/crash.js";
import type { FilesApi } from "./api/files.js";
import type { FilesListApi } from "./api/files-list.js";
import type { FsApi } from "./api/fs.js";
import type { GitApi } from "./api/git.js";
import type { ReposApi } from "./api/repos.js";
import type { ControlDebugSnapshot } from "./debug/debug-model.js";
import i18n from "./i18n/index.js";
import type {
  Notifier,
  NotifyOptions,
  NotifyPermission,
} from "./lib/notify.js";
import { ONBOARDING_SEEN_KEY } from "./lib/onboarding.js";
import type { PopOutApi } from "./lib/pop-out.js";
import type { ControlStatus } from "./ws/control.js";

// To guard the focusNonce wiring (store -> App -> TerminalView.props) at the App level,
// the mock mirrors the received nonce into a data attribute.
vi.mock("./ui/TerminalView.js", () => ({
  TerminalView: ({
    focusNonce,
    active,
    cockpitTerminalId,
  }: {
    focusNonce?: number;
    active?: boolean;
    cockpitTerminalId?: string | null;
  }) => (
    <div
      data-testid="terminal-view"
      data-focus-nonce={focusNonce ?? 0}
      data-active={String(active ?? true)}
      data-cockpit-terminal-id={cockpitTerminalId ?? undefined}
    />
  ),
}));

function terminalFocusNonce(): number {
  return Number(
    screen.getByTestId("terminal-view").getAttribute("data-focus-nonce"),
  );
}

function createFakeAppControl() {
  const sent: ClientMessage[] = [];
  const messageListeners = new Set<(m: ServerMessage) => void>();
  const statusListeners = new Set<(s: ControlStatus) => void>();
  return {
    sent,
    getStatus: (): ControlStatus => "open",
    send(msg: ClientMessage): boolean {
      sent.push(msg);
      return true;
    },
    onMessage(fn: (m: ServerMessage) => void): () => void {
      messageListeners.add(fn);
      return () => messageListeners.delete(fn);
    },
    onStatus(fn: (s: ControlStatus) => void): () => void {
      statusListeners.add(fn);
      return () => statusListeners.delete(fn);
    },
    debugSnapshot: (): ControlDebugSnapshot => ({
      status: "open",
      attempt: 0,
      lastCloseCode: null,
    }),
    onProtocol: () => () => undefined,
    emit(msg: ServerMessage): void {
      for (const fn of messageListeners) fn(msg);
    },
  };
}

const fakeGitApi: GitApi = {
  open: () => Promise.resolve(),
  diff: () =>
    Promise.resolve({
      oldText: "",
      newText: "",
      binary: false,
      tooLarge: false,
      added: 0,
      removed: 0,
    }),
};

const fakeFsApi: FsApi = {
  reveal: () => Promise.resolve(),
  rename: (_repoPath, _path, newName) => Promise.resolve(newName),
};

const fakeFilesApi: FilesApi = {
  read: () => Promise.resolve({ content: "", version: null }),
  mediaUrl: (repoPath, file) => `/api/media?repoPath=${repoPath}&file=${file}`,
};

const fakeFilesListApi: FilesListApi = {
  list: () => Promise.resolve({ truncated: false, home: "", files: [] }),
};

const fakeReposApi: ReposApi = {
  add: (path) => Promise.resolve({ org: path.split("/").pop() ?? path }),
  validate: (path) =>
    Promise.resolve({ status: "ok", org: path.split("/").pop() ?? path }),
  browse: () => Promise.resolve({ entries: [], truncated: false }),
  list: () => Promise.resolve({ orgs: [] }),
  setColor: () => Promise.resolve(),
  setAlias: () => Promise.resolve(),
  setOrgOrder: () => Promise.resolve(),
  setMemo: () => Promise.resolve(),
};

function fakeAppSession() {
  const selected: string[] = [];
  const reconnect = vi.fn();
  const retryLostTerm = vi.fn();
  const suspend = vi.fn();
  const resume = vi.fn();
  return {
    selected,
    reconnect,
    retryLostTerm,
    suspend,
    resume,
    session: {
      getStatus: () => "attached" as const,
      onStatus: () => () => undefined,
      debugSnapshot: () => ({
        status: "attached" as const,
        attempt: 0,
        pendingAck: 0,
        cockpitTerminalId: null,
        termId: null,
        suspended: false,
      }),
      onData: () => () => undefined,
      start: () => undefined,
      input: () => undefined,
      resize: () => undefined,
      notifyWritten: () => undefined,
      select: (cockpitTerminalId: string) =>
        void selected.push(cockpitTerminalId),
      getTermId: () => "term-current",
      getViewSize: () => ({ cols: 200, rows: 50 }),
      reconnect,
      retryLostTerm,
      suspend,
      resume,
    },
  };
}

function fakeNotifier(permission: NotifyPermission = "granted") {
  const notified: NotifyOptions[] = [];
  const sounds: string[] = [];
  let enabled = true;
  const requestPermission = vi.fn(() =>
    Promise.resolve("granted" as NotifyPermission),
  );
  const notifier: Notifier = {
    isEnabled: () => enabled,
    setEnabled: (v: boolean) => {
      enabled = v;
    },
    applyServerConfig: (settings) => {
      enabled = settings.enabled;
    },
    permission: () => permission,
    requestPermission,
    notify: (opts: NotifyOptions) => void notified.push(opts),
    playSound: (kind) => void sounds.push(kind),
    shouldShow: () => enabled,
  };
  return { notifier, notified, sounds, requestPermission };
}

const cockpitTerminals: CockpitTerminalInfo[] = [
  {
    cockpitTerminalId: "@1",
    name: "zashiki",
    org: "kilo",
    repo: "zashiki",
    state: "unknown",
    title: null,
    active: true,
  },
  {
    cockpitTerminalId: "@2",
    name: "tango",
    org: "kilo",
    repo: "tango",
    state: "unknown",
    title: null,
    active: false,
  },
];

const twoOrgSessions: CockpitTerminalInfo[] = [
  {
    cockpitTerminalId: "@1",
    name: "zashiki",
    org: "kilo",
    repo: "zashiki",
    state: "unknown",
    title: null,
    active: true,
  },
  {
    cockpitTerminalId: "@9",
    name: "app",
    org: "delta",
    repo: "app",
    state: "unknown",
    title: null,
    active: false,
  },
];

// The welcome onboarding auto-opens on a first run (no seen key). It has its own tests below;
// keep it inert for the rest of the suite by marking it seen before each render.
beforeEach(() => {
  localStorage.setItem(ONBOARDING_SEEN_KEY, "1");
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  // Reset the global side effect from the language-switch tests back to ja between tests.
  void i18n.changeLanguage("ja");
});

const ROW_ZASHIKI = /zashiki(?! を閉じる)/;
const ROW_TANGO = /tango(?! を閉じる)/;
const ROW_APP = /app(?! を閉じる)/;

function pressCmdN(): void {
  act(() =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "n", metaKey: true }),
    ),
  );
}

function pressCmdW(): void {
  act(() =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "w", metaKey: true }),
    ),
  );
}

/** Dispatch Cmd+R and return its keydown event (so defaultPrevented can be inspected). */
function pressCmdR(): KeyboardEvent {
  const ev = new KeyboardEvent("keydown", {
    key: "r",
    metaKey: true,
    cancelable: true,
  });
  act(() => void window.dispatchEvent(ev));
  return ev;
}

// Tab labels can be identical to session names, so row-button queries are
// scoped to the session list view.
function inList() {
  return within(screen.getByLabelText("セッション一覧"));
}

function listVisible(): boolean {
  return screen.queryByLabelText("セッション一覧") !== null;
}

describe("App", () => {
  it("suppresses the native right-click menu (except for implemented menus)", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    const ev = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    act(() => void document.body.dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(true);
  });

  it("the display language switches based on the language in config.sync", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "config.sync",
        notifySound: true,
        updateCheck: true,
        language: "en",
        accountUsage: false,
        editor: null,
        footerThresholds: DEFAULT_FOOTER_THRESHOLDS,
        notifications: DEFAULT_NOTIFICATION_SETTINGS,
        memoEnabled: false,
        dashboard: DEFAULT_DASHBOARD_SETTINGS,
        fileSizeLimits: DEFAULT_FILE_SIZE_LIMITS,
        logFileMaxMb: 10,
        serverLogEnabled: true,
        operationsLogEnabled: true,
        photoFolder: "~/Downloads",
        launchPresets: [],
      }),
    );
    expect(i18n.language).toBe("en");
  });

  it("selecting a language in SETTINGS and saving sends config.update and switches the display language", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "設定" }));
    fireEvent.change(screen.getByLabelText("表示言語"), {
      target: { value: "en" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(control.sent).toContainEqual({ t: "config.update", language: "en" });
    expect(i18n.language).toBe("en");
  });

  it("saving several org display names at once sends them to the server one at a time", async () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const pending: (() => void)[] = [];
    const setAlias = vi.fn(
      () => new Promise<void>((resolve) => pending.push(resolve)),
    );
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={{ ...fakeReposApi, setAlias }}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: [],
        orgs: ["kilo", "delta"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "設定" }));
    fireEvent.click(screen.getByRole("tab", { name: "組織" }));
    fireEvent.change(screen.getByLabelText("kilo の表示名"), {
      target: { value: "K" },
    });
    fireEvent.change(screen.getByLabelText("delta の表示名"), {
      target: { value: "D" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await act(async () => {});
    expect(setAlias).toHaveBeenCalledTimes(1);
    await act(async () => pending[0]?.());
    expect(setAlias).toHaveBeenCalledTimes(2);
    expect(setAlias.mock.calls).toEqual([
      ["kilo", "K"],
      ["delta", "D"],
    ]);
  });

  it("on state.sync, renders cockpitTerminals grouped by org in the session list view", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(screen.getByText("kilo (2)")).toBeTruthy();
    expect(inList().getByRole("button", { name: ROW_ZASHIKI })).toBeTruthy();
    expect(inList().getByRole("button", { name: ROW_TANGO })).toBeTruthy();
  });

  it("orgs are shown even with 0 cockpitTerminals (all orgs from repos.conf)", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: [],
        orgs: ["kilo", "delta"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(screen.getByText("delta (0)")).toBeTruthy();
  });

  it("when nothing is selected, the active window of work is highlighted", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: [],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(
      inList()
        .getByRole("button", { name: ROW_ZASHIKI })
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it("double-clicking a window calls session.select and moves the highlight", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: [],
        orgColors: {},
        orgAliases: {},
      }),
    );
    fireEvent.doubleClick(inList().getByRole("button", { name: ROW_TANGO }));
    // On startup the active window (@1) is auto-opened as one tab, so @1 comes
    // first (bootstrap). The double click then selects @2.
    expect(f.selected).toEqual(["@1", "@2"]);
    expect(
      inList()
        .getByRole("button", { name: ROW_TANGO })
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it("right-clicking an org sends session.new, and right-clicking a row then Delete sends session.close", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    fireEvent.contextMenu(screen.getByText(/kilo \(/));
    fireEvent.click(screen.getByRole("menuitem", { name: "新規セッション" }));
    fireEvent.contextMenu(
      screen.getByRole("button", { name: /tango(?! を閉じる)/ }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "削除" }));
    expect(control.sent).toEqual([
      { t: "cockpitTerminal.new", org: "kilo", termId: "term-current" },
      { t: "cockpitTerminal.close", cockpitTerminalId: "@2" },
    ]);
  });

  it("restarting a terminal names this window's view, so it restarts at this view's size", async () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: [
          {
            cockpitTerminalId: "11111111-2222-4333-8444-555566667777",
            name: "tango",
            org: "kilo",
            repo: "tango",
            state: "exited",
            title: null,
            active: false,
          },
        ],
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    fireEvent.contextMenu(inList().getByRole("button", { name: ROW_TANGO }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "ターミナルを再起動" }),
    );
    const confirm = () =>
      screen.getByRole("menuitem", {
        name: "ターミナルを再起動（確定）",
      }) as HTMLButtonElement;
    await waitFor(() => expect(confirm().disabled).toBe(false));
    fireEvent.click(confirm());
    expect(control.sent).toContainEqual({
      t: "cockpitTerminal.restart",
      cockpitTerminalId: "11111111-2222-4333-8444-555566667777",
      termId: "term-current",
    });
  });

  it("a new session from a window with no terminal view open carries the window's measured size", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={{ ...session, getTermId: () => null }}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    fireEvent.contextMenu(screen.getByText(/kilo \(/));
    fireEvent.click(screen.getByRole("menuitem", { name: "新規セッション" }));
    expect(control.sent).toContainEqual({
      t: "cockpitTerminal.new",
      org: "kilo",
      cols: 200,
      rows: 50,
    });
  });

  it("a new session from a window that has neither a terminal view nor a measured size names no size", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={{ ...session, getTermId: () => null, getViewSize: () => null }}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    fireEvent.contextMenu(screen.getByText(/kilo \(/));
    fireEvent.click(screen.getByRole("menuitem", { name: "新規セッション" }));
    expect(control.sent).toContainEqual({
      t: "cockpitTerminal.new",
      org: "kilo",
    });
  });

  it("offers the presets from config.sync in the options form, and a preset saved there is added to them", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() => {
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      });
      control.emit({
        t: "config.sync",
        notifySound: true,
        updateCheck: true,
        language: null,
        accountUsage: false,
        memoEnabled: false,
        editor: null,
        footerThresholds: DEFAULT_FOOTER_THRESHOLDS,
        notifications: DEFAULT_NOTIFICATION_SETTINGS,
        dashboard: DEFAULT_DASHBOARD_SETTINGS,
        fileSizeLimits: DEFAULT_FILE_SIZE_LIMITS,
        logFileMaxMb: 10,
        serverLogEnabled: true,
        operationsLogEnabled: true,
        photoFolder: "~/Downloads",
        launchPresets: [{ name: "Chrome", args: "--chrome" }],
      });
    });
    fireEvent.contextMenu(screen.getByText(/kilo \(/));
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "オプションを付けて新規セッション",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Chrome/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "プリセットとして保存" }),
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "プリセットの名前" }),
      {
        target: { value: "Chrome again" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(control.sent).toContainEqual({
      t: "config.setLaunchPresets",
      launchPresets: [
        { name: "Chrome", args: "--chrome" },
        { name: "Chrome again", args: "--chrome" },
      ],
    });
    expect(screen.getByRole("button", { name: /^Chrome again/ })).toBeTruthy();
  });

  it("when creating a new session switches to the new window, focusNonce is passed to TerminalView (store -> App -> TerminalView wiring)", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(terminalFocusNonce()).toBe(0);

    fireEvent.contextMenu(screen.getByText(/kilo \(/));
    fireEvent.click(screen.getByRole("menuitem", { name: "新規セッション" }));
    // When a state.sync containing the new window arrives, it auto-selects and bumps focusNonce by 1.
    const newWindow: CockpitTerminalInfo = {
      cockpitTerminalId: "@42",
      name: "zashiki",
      org: "kilo",
      repo: "zashiki",
      state: "idle",
      title: null,
      active: true,
    };
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: [...cockpitTerminals, newWindow],
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(terminalFocusNonce()).toBe(1);
  });

  it("switching windows by clicking the list does not advance focusNonce (only on new creation)", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: twoOrgSessions,
        orgs: ["kilo", "delta"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: ROW_APP }));
    expect(terminalFocusNonce()).toBe(0);
  });

  it("Cmd+N sends session.new to the org of the highlighted session (works even while the terminal is focused)", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: twoOrgSessions,
        orgs: ["kilo", "delta"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    // Default highlight = the active @1 (kilo).
    pressCmdN();
    expect(control.sent).toContainEqual({
      t: "cockpitTerminal.new",
      org: "kilo",
      termId: "term-current",
    });
    // Selecting a delta session points Cmd+N at that org (expand via double click).
    fireEvent.doubleClick(screen.getByRole("button", { name: ROW_APP }));
    pressCmdN();
    expect(control.sent).toContainEqual({
      t: "cockpitTerminal.new",
      org: "delta",
      termId: "term-current",
    });
  });

  it("when there are 0 orgs, Cmd+N does nothing", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: [],
        orgs: [],
        orgColors: {},
        orgAliases: {},
      }),
    );
    pressCmdN();
    expect(control.sent.some((m) => m.t === "cockpitTerminal.new")).toBe(false);
  });

  it("Cmd+W closes the active tab (the session is not killed, only the tab is removed)", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: [],
        orgColors: {},
        orgAliases: {},
      }),
    );
    // bootstrap opens the @1 (zashiki) tab. Double-clicking tango opens @2 and makes it active.
    fireEvent.doubleClick(inList().getByRole("button", { name: ROW_TANGO }));
    expect(screen.getByLabelText("tango のタブを閉じる")).toBeTruthy();

    pressCmdW();

    // The active tango tab closes; the zashiki tab remains.
    expect(screen.queryByLabelText("tango のタブを閉じる")).toBeNull();
    expect(screen.getByLabelText("zashiki のタブを閉じる")).toBeTruthy();
    // The session is not killed (no session.close is sent).
    expect(control.sent.some((m) => m.t === "cockpitTerminal.close")).toBe(
      false,
    );
  });

  it("the tab context menu 'Close all' removes every unpinned tab without killing the sessions", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: [],
        orgColors: {},
        orgAliases: {},
      }),
    );
    // bootstrap opens @1 (zashiki); double-clicking tango opens @2 -> two tabs.
    fireEvent.doubleClick(inList().getByRole("button", { name: ROW_TANGO }));
    expect(screen.getByLabelText("zashiki のタブを閉じる")).toBeTruthy();
    expect(screen.getByLabelText("tango のタブを閉じる")).toBeTruthy();

    fireEvent.contextMenu(screen.getAllByRole("tab")[0] as HTMLElement);
    fireEvent.click(screen.getByRole("menuitem", { name: "全て閉じる" }));

    // Both tabs are gone (the strip renders nothing once empty).
    expect(screen.queryByLabelText("zashiki のタブを閉じる")).toBeNull();
    expect(screen.queryByLabelText("tango のタブを閉じる")).toBeNull();
    // Closing tabs never kills the sessions.
    expect(control.sent.some((m) => m.t === "cockpitTerminal.close")).toBe(
      false,
    );
  });

  it("'Close all' keeps pinned tabs open and closes only the unpinned ones", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: [],
        orgColors: {},
        orgAliases: {},
      }),
    );
    // bootstrap opens @1 (zashiki); double-clicking tango opens @2 -> two tabs.
    fireEvent.doubleClick(inList().getByRole("button", { name: ROW_TANGO }));
    expect(screen.getByLabelText("zashiki のタブを閉じる")).toBeTruthy();
    expect(screen.getByLabelText("tango のタブを閉じる")).toBeTruthy();

    // Pin the zashiki tab, then run "Close all" from the tango tab's menu.
    fireEvent.contextMenu(screen.getAllByRole("tab")[0] as HTMLElement);
    fireEvent.click(screen.getByRole("menuitem", { name: "ピン留め" }));
    fireEvent.contextMenu(screen.getAllByRole("tab")[1] as HTMLElement);
    fireEvent.click(screen.getByRole("menuitem", { name: "全て閉じる" }));

    // The pinned zashiki tab survives (a pinned tab hides its close button); the tango tab is closed.
    expect(screen.getByRole("tab", { name: "zashiki" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "tango" })).toBeNull();
    expect(control.sent.some((m) => m.t === "cockpitTerminal.close")).toBe(
      false,
    );
  });

  it("Cmd+W does not close a pinned tab; unpinning it first restores the close", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: [],
        orgColors: {},
        orgAliases: {},
      }),
    );
    // bootstrap opens @1 (zashiki); double-clicking tango opens @2 and makes it the active tab.
    fireEvent.doubleClick(inList().getByRole("button", { name: ROW_TANGO }));

    // Pin the active tango tab, then Cmd+W: it must survive (and lose its close button).
    fireEvent.contextMenu(screen.getByRole("tab", { name: "tango" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "ピン留め" }));
    expect(screen.queryByLabelText("tango のタブを閉じる")).toBeNull();
    pressCmdW();
    expect(screen.getByRole("tab", { name: "tango" })).toBeTruthy();

    // Unpin, and Cmd+W closes it as usual.
    fireEvent.contextMenu(screen.getByRole("tab", { name: "tango" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "ピン留めを解除" }));
    pressCmdW();
    expect(screen.queryByRole("tab", { name: "tango" })).toBeNull();
    expect(control.sent.some((m) => m.t === "cockpitTerminal.close")).toBe(
      false,
    );
  });

  it("when there are no tabs, Cmd+W does nothing", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: [],
        orgs: [],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(() => pressCmdW()).not.toThrow();
    expect(control.sent.some((m) => m.t === "cockpitTerminal.close")).toBe(
      false,
    );
  });

  it("Cmd+R duplicates the active session into a new forked terminal", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    // bootstrap opens the active @1 (zashiki) tab. Give @1 a sid.
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: [
          {
            ...cockpitTerminals[0],
            sid: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f",
          },
          cockpitTerminals[1],
        ] as CockpitTerminalInfo[],
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    const ev = pressCmdR();
    // Reload suppression (preventDefault) takes effect.
    expect(ev.defaultPrevented).toBe(true);
    expect(control.sent).toContainEqual({
      t: "cockpitTerminal.new",
      org: "kilo",
      resumeSid: "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f",
      termId: "term-current",
    });
  });

  it("stamps a copy marker on the duplicated (forked) terminal's list label", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    const SRC = "0b6cbc45-83a9-4f2e-9c3d-1a2b3c4d5e6f";
    const source: CockpitTerminalInfo = {
      cockpitTerminalId: SRC,
      name: "zashiki",
      org: "kilo",
      repo: "zashiki",
      state: "idle",
      title: "hello world",
      sid: SRC,
      active: true,
    };
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: [source],
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    fireEvent.contextMenu(
      inList().getByRole("button", { name: /hello world/ }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "セッションを複製" }));
    expect(control.sent).toContainEqual({
      t: "cockpitTerminal.new",
      org: "kilo",
      resumeSid: SRC,
      termId: "term-current",
    });
    // The fork copies the transcript, so it arrives with the same auto title under a new id.
    const FORK = "11111111-2222-4333-8444-555566667777";
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: [
          { ...source, active: false },
          { ...source, cockpitTerminalId: FORK, sid: FORK, active: true },
        ],
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(inList().getByText("(2) hello world")).toBeTruthy();
    expect(inList().getByText("hello world")).toBeTruthy();
  });

  it("Cmd+R does not duplicate for an active session without a sid but still suppresses reload", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    // @1 has no sid (cockpit terminals carry no sid).
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    const ev = pressCmdR();
    expect(ev.defaultPrevented).toBe(true);
    expect(control.sent.some((m) => m.t === "cockpitTerminal.new")).toBe(false);
  });

  it("on term.reconnect naming this term, reattaches the pty via session.reconnect", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() => control.emit({ t: "term.reconnect", termIds: ["term-current"] }));
    expect(f.reconnect).toHaveBeenCalledTimes(1);
  });

  it("ignores a term.reconnect naming only other terms", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() => control.emit({ t: "term.reconnect", termIds: ["other-term"] }));
    expect(f.reconnect).not.toHaveBeenCalled();
  });

  it("the header reads SESSION LIST and has no manual save/restore buttons (automated)", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    expect(screen.getByText("SESSION LIST")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "セッションを保存" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "セッションを復元" }),
    ).toBeNull();
  });

  it("clicking a session toast leaves the terminal's older ACTIVITY entries unread, and each entry names its session", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    const { notifier } = fakeNotifier();
    vi.spyOn(window, "focus").mockImplementation(() => {});
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { container } = render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        notifier={notifier}
        viewStorage={null}
      />,
    );
    act(() => {
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: [],
        orgColors: {},
        orgAliases: {},
      });
      control.emit({
        t: "notifications.sync",
        items: [
          notifyNotification("new", "waiting", "@2", "api", 2, "Second task"),
          notifyNotification("old", "done", "@2", "api", 1, "First task"),
        ],
      });
      control.emit({
        t: "notify",
        kind: "waiting",
        cockpitTerminalId: "@2",
        title: "api",
      });
    });
    fireEvent.click(screen.getByRole("radio", { name: /アクティビティ/ }));
    const bodies = () =>
      [...container.querySelectorAll(".notification-body")].map(
        (el) => el.textContent,
      );
    expect(bodies()).toEqual(["Second task", "First task"]);
    fireEvent.click(
      container.querySelector(".session-toast-main") as HTMLElement,
    );
    expect(f.selected).toContain("@2");
    expect(bodies()).toEqual(["First task"]);
  });

  it("receiving notify plays the sound and shows a session toast; clicking it brings to front + selects", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    const { notifier, notified, sounds } = fakeNotifier();
    const focusSpy = vi.spyOn(window, "focus").mockImplementation(() => {});
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        notifier={notifier}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: [
          cockpitTerminals[0] as CockpitTerminalInfo,
          {
            ...(cockpitTerminals[1] as CockpitTerminalInfo),
            title: "PR を作る",
          },
        ],
        orgs: [],
        orgColors: {},
        orgAliases: {},
      }),
    );
    act(() =>
      control.emit({
        t: "notify",
        kind: "waiting",
        cockpitTerminalId: "@2",
        title: "tango",
      }),
    );
    expect(sounds).toEqual(["waiting"]);
    expect(notified).toHaveLength(0);
    const toast = screen.getByRole("button", { name: /応答待ち/ });
    expect(toast.textContent).toContain("kilo");
    expect(toast.textContent).toContain("PR を作る");
    act(() => fireEvent.click(toast));
    expect(focusSpy).toHaveBeenCalled();
    // Startup bootstrap auto-opens @1 -> the toast click selects @2.
    expect(f.selected).toEqual(["@1", "@2"]);
    expect(
      screen
        .getByRole("button", { name: ROW_TANGO })
        .getAttribute("aria-current"),
    ).toBe("true");
    // Activating the terminal clears its toast.
    expect(screen.queryByRole("button", { name: /応答待ち/ })).toBeNull();
    focusSpy.mockRestore();
  });

  it("a done notify shows a Done session toast", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const { notifier, sounds } = fakeNotifier();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        notifier={notifier}
      />,
    );
    act(() =>
      control.emit({
        t: "notify",
        kind: "done",
        cockpitTerminalId: "@2",
        title: "zashiki",
      }),
    );
    expect(sounds).toEqual(["done"]);
    expect(screen.getByRole("button", { name: /完了/ })).toBeTruthy();
  });

  it("the footer notification-sound and debug toggles are removed (moved to the config file)", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const { notifier } = fakeNotifier();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        notifier={notifier}
      />,
    );
    expect(screen.queryByRole("button", { name: /通知音:/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /debug:/ })).toBeNull();
  });

  it("config.sync reflects the notifications master enabled/disabled state into the notifier", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const { notifier } = fakeNotifier();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        notifier={notifier}
      />,
    );
    const configSync = (enabled: boolean): ServerMessage => ({
      t: "config.sync",
      notifySound: true,
      updateCheck: true,
      language: null,
      accountUsage: false,
      editor: null,
      footerThresholds: DEFAULT_FOOTER_THRESHOLDS,
      notifications: { ...DEFAULT_NOTIFICATION_SETTINGS, enabled },
      memoEnabled: false,
      dashboard: DEFAULT_DASHBOARD_SETTINGS,
      fileSizeLimits: DEFAULT_FILE_SIZE_LIMITS,
      logFileMaxMb: 10,
      serverLogEnabled: true,
      operationsLogEnabled: true,
      photoFolder: "~/Downloads",
      launchPresets: [],
    });
    act(() => control.emit(configSync(false)));
    expect(notifier.isEnabled()).toBe(false);
    act(() => control.emit(configSync(true)));
    expect(notifier.isEnabled()).toBe(true);
  });

  it("does not show the notification-permission UI (hidden because it does not work under Tauri)", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    // Even with permission=default (before requesting), show no allow button / blocked message.
    const { notifier, requestPermission } = fakeNotifier("default");
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        notifier={notifier}
      />,
    );
    expect(screen.queryByRole("button", { name: "通知を許可" })).toBeNull();
    expect(
      screen.queryByText("通知がブラウザでブロックされています"),
    ).toBeNull();
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("server error messages appear in a dialog rather than the footer and dismiss via the close button", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "error",
        code: "internal",
        message: "something failed",
      }),
    );
    const dialog = screen.getByRole("alertdialog", { name: "エラー" });
    expect(within(dialog).getByText(/internal/)).toBeTruthy();
    // Do not surface it in the old footer .status-error.
    expect(document.querySelector(".status-error")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "閉じる" }));
    expect(screen.queryByRole("alertdialog", { name: "エラー" })).toBeNull();
  });

  it("unknown_term does not show a dialog and retries the terminal (recovery from server restart)", () => {
    const control = createFakeAppControl();
    const { session, retryLostTerm } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "error",
        code: "unknown_term",
        message: "termId term-current is not open",
      }),
    );
    expect(screen.queryByRole("alertdialog", { name: "エラー" })).toBeNull();
    expect(retryLostTerm).toHaveBeenCalledTimes(1);
  });

  it("with 0 cockpitTerminals the main area shows the empty state, which clears when cockpitTerminals arrive", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    // Initially (cockpit terminals empty, control open) the main area shows the empty state.
    expect(screen.getByText("セッションがありません")).toBeTruthy();
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(screen.queryByText("セッションがありません")).toBeNull();
  });

  it("the session list is always pinned and has no toggle button", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    // Always shown. The footer toggle icons have no session radio.
    expect(inList().getByRole("button", { name: ROW_ZASHIKI })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /セッション一覧/ })).toBeNull();
    // The session list does not disappear when switching to another view.
    fireEvent.click(screen.getByRole("radio", { name: "通知" }));
    expect(listVisible()).toBe(true);
  });

  it("even if the old key zk.views.visibility remains, it is not read and the left area starts closed", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const storage = {
      getItem: (k: string) =>
        k === "zk.views.visibility" ? JSON.stringify({ activity: true }) : null,
      setItem: () => undefined,
    };
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={storage}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    // The old key is not read -> nothing is selected and the left area is closed.
    expect(listVisible()).toBe(true);
    expect(document.querySelector(".left-area")).toBeNull();
    expect(
      screen
        .getByRole("radio", { name: "アクティビティ" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("a saved view id that is no longer a view (explorer) starts with the left area closed", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const storage = {
      getItem: (k: string) => (k === "zk.views.selected" ? "explorer" : null),
      setItem: () => undefined,
    };
    const { container } = render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={storage}
      />,
    );
    expect(container.querySelector(".left-area")).toBeNull();
    expect(
      screen.queryByRole("radio", { name: "エクスプローラー" }),
    ).toBeNull();
    expect(screen.queryByRole("radio", { name: "検索" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "ソース管理" })).toBeNull();
  });

  it("Ctrl+Alt+S does not hide the session list (not a switch target)", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(inList().getByRole("button", { name: ROW_ZASHIKI })).toBeTruthy();
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true, altKey: true }),
      );
    });
    expect(listVisible()).toBe(true);
  });

  it("single selection: only one selected view is shown, and the session list stays permanently pinned", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const { container } = render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    // The RIGHT column holds the session list and always remains.
    expect(container.querySelector(".right-column")).not.toBeNull();
    expect(listVisible()).toBe(true);
    // The navigation view toggle group exists.
    expect(screen.getByRole("radiogroup", { name: "ビュー切替" })).toBeTruthy();
    // Nothing saved -> the left area starts closed.
    expect(container.querySelector(".left-area")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "アクティビティ" }));
    expect(screen.getByText("ACTIVITY")).toBeTruthy();
    expect(screen.queryByText("NOTIFICATION")).toBeNull();
    // Switching hides the previous view and shows the new one (it switches rather than splitting).
    fireEvent.click(screen.getByRole("radio", { name: "通知" }));
    expect(screen.queryByText("ACTIVITY")).toBeNull();
    expect(screen.getByText("NOTIFICATION")).toBeTruthy();
    // The session list remains after switching.
    expect(listVisible()).toBe(true);
  });

  it("re-clicking the active icon closes the LEFT area while the session list stays pinned", async () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const { container } = render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    const leftArea = () => container.querySelector(".left-area");
    fireEvent.click(screen.getByRole("radio", { name: "アクティビティ" }));
    expect(screen.getByText("ACTIVITY")).toBeTruthy();
    expect(leftArea()).not.toBeNull();
    // Re-click the active icon -> the LEFT area closes and all icons become inactive.
    fireEvent.click(screen.getByRole("radio", { name: "アクティビティ" }));
    // It slides shut first, then leaves the DOM.
    expect(
      container.querySelector('.left-area-slot[data-motion="exiting"]'),
    ).not.toBeNull();
    await waitFor(() => expect(leftArea()).toBeNull());
    expect(screen.queryByText("ACTIVITY")).toBeNull();
    expect(
      screen
        .getByRole("radio", { name: "アクティビティ" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    // The session list stays permanently pinned in the RIGHT column.
    expect(listVisible()).toBe(true);
  });

  it("pressing Ctrl+Alt+A again closes the view (the keyboard also toggles)", async () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    const press = (key: string) =>
      act(() =>
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key, ctrlKey: true, altKey: true }),
        ),
      );
    press("a");
    expect(screen.getByText("ACTIVITY")).toBeTruthy();
    press("a");
    await waitFor(() => expect(screen.queryByText("ACTIVITY")).toBeNull());
  });

  it("Ctrl+Alt+E/F/G no longer open a view", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const { container } = render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    for (const key of ["e", "f", "g"]) {
      act(() =>
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key, ctrlKey: true, altKey: true }),
        ),
      );
    }
    expect(container.querySelector(".left-area")).toBeNull();
  });

  it("Cmd+B opens the first view, closes it, and reopens the view last opened", async () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const { container } = render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    const leftArea = () => container.querySelector(".left-area");
    const cmdB = () =>
      act(() =>
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "b", metaKey: true }),
        ),
      );
    expect(leftArea()).toBeNull();
    cmdB();
    expect(screen.getByText("ACTIVITY")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "通知" }));
    cmdB();
    await waitFor(() => expect(leftArea()).toBeNull());
    cmdB();
    expect(screen.getByText("NOTIFICATION")).toBeTruthy();
  });

  it("pressing a different icon from the closed state re-opens the LEFT area with that view", async () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const { container } = render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    const leftArea = () => container.querySelector(".left-area");
    fireEvent.click(screen.getByRole("radio", { name: "アクティビティ" }));
    fireEvent.click(screen.getByRole("radio", { name: "アクティビティ" }));
    await waitFor(() => expect(leftArea()).toBeNull());
    // Open another view from the closed state -> the LEFT area reopens with it.
    fireEvent.click(screen.getByRole("radio", { name: "通知" }));
    expect(leftArea()).not.toBeNull();
    expect(screen.getByText("NOTIFICATION")).toBeTruthy();
    expect(screen.queryByText("ACTIVITY")).toBeNull();
  });

  it("the session list lives in the RIGHT column, separate from the LEFT area's selected view", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const { container } = render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "アクティビティ" }));
    const rightColumn = container.querySelector(".right-column");
    if (rightColumn === null) throw new Error("right-column が無い");
    // The session list is the RIGHT column's content.
    expect(rightColumn.querySelector(".session-list")).not.toBeNull();
    // The selected view lives in the LEFT area, not the RIGHT column.
    expect(rightColumn.querySelector('[data-view="activity"]')).toBeNull();
    expect(
      container.querySelector('.left-area [data-view="activity"]'),
    ).not.toBeNull();
  });

  it("opens the help modal with Ctrl+Alt+H", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    expect(screen.queryByRole("dialog", { name: "ヘルプ" })).toBeNull();
    act(() =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "h", ctrlKey: true, altKey: true }),
      ),
    );
    expect(screen.getByRole("dialog", { name: "ヘルプ" })).toBeTruthy();
  });

  it("opening help closes an open settings modal (peer chrome modals never stack)", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    act(() =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true, altKey: true }),
      ),
    );
    expect(screen.getByRole("dialog", { name: "設定" })).toBeTruthy();
    act(() =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "h", ctrlKey: true, altKey: true }),
      ),
    );
    expect(screen.queryByRole("dialog", { name: "設定" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "ヘルプ" })).toBeTruthy();
  });

  it("does not surface the raw control:/term: enums in the normal footer", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    expect(screen.queryByText("control: open")).toBeNull();
    expect(screen.queryByText("term: attached")).toBeNull();
  });

  it("when control is reconnecting (attempt>0), shows the minimal abnormal notice", () => {
    const control = createFakeAppControl();
    // The abnormal notice uses the subscribed getStatus as the re-render trigger and fills attempt from the snapshot.
    control.getStatus = () => "closed";
    control.debugSnapshot = (): ControlDebugSnapshot => ({
      status: "closed",
      attempt: 2,
      lastCloseCode: 1006,
    });
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    expect(screen.getByText(/接続に問題があります/)).toBeTruthy();
  });

  it("opens the debug panel from the Settings Developer tab", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={null}
      />,
    );
    expect(screen.queryByRole("region", { name: "デバッグ情報" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "設定" }));
    fireEvent.click(screen.getByRole("tab", { name: "開発者向け" }));
    fireEvent.click(
      screen.getByRole("button", { name: "デバッグパネルを開く" }),
    );
    expect(screen.getByRole("region", { name: "デバッグ情報" })).toBeTruthy();
  });

  it("Ctrl+Alt+D no longer opens the debug panel", () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "d", ctrlKey: true, altKey: true }),
      );
    });
    expect(screen.queryByRole("region", { name: "デバッグ情報" })).toBeNull();
  });

  it("suspends the terminal when all cockpitTerminals are deleted and resumes it on revival (suppresses respawn)", () => {
    const control = createFakeAppControl();
    const f = fakeAppSession();
    render(
      <App
        control={control}
        session={f.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    // Has cockpit terminals -> not suspended.
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(f.suspend).not.toHaveBeenCalled();
    // All removed -> suspend (stops work regeneration via reconnect).
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals: [],
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(f.suspend).toHaveBeenCalledTimes(1);
    // Revived -> resume.
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    expect(f.resume).toHaveBeenCalled();
  });
});

describe("App welcome onboarding", () => {
  function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
    const map = new Map<string, string>();
    return {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
    };
  }

  function renderApp(viewStorage: Pick<Storage, "getItem" | "setItem"> | null) {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        viewStorage={viewStorage}
      />,
    );
    return { control };
  }

  function finishTour(): void {
    fireEvent.click(screen.getByRole("button", { name: "9枚目を表示" }));
    fireEvent.click(screen.getByRole("button", { name: "はじめる" }));
  }

  it("greets a first run and flows from the tour into the Claude Code setup step", () => {
    renderApp(memoryStorage());
    expect(screen.getByRole("dialog", { name: "zashikiの案内" })).toBeTruthy();
    finishTour();
    expect(
      screen.getByRole("dialog", { name: "Claude Codeとつなぐ" }),
    ).toBeTruthy();
  });

  it("remembers dismissal so it does not reappear on a later launch", () => {
    const storage = memoryStorage();
    renderApp(storage);
    fireEvent.click(screen.getByRole("button", { name: "案内を閉じる" }));
    expect(screen.queryByRole("dialog", { name: "zashikiの案内" })).toBeNull();
    expect(storage.getItem(ONBOARDING_SEEN_KEY)).toBe("1");

    cleanup();
    renderApp(storage);
    expect(screen.queryByRole("dialog", { name: "zashikiの案内" })).toBeNull();
  });

  it("does not reopen the setup wizard after the welcome is skipped", () => {
    const { control } = renderApp(memoryStorage());
    fireEvent.click(screen.getByRole("button", { name: "案内を閉じる" }));
    // The server pushes hooks.status on connect; an unregistered status must not resurrect the
    // standalone setup wizard the user just skipped.
    act(() =>
      control.emit({
        t: "hooks.status",
        hooksRegistered: false,
        statusLineRegistered: false,
        statusLineConflict: false,
      }),
    );
    expect(
      screen.queryByRole("dialog", { name: "Claude Codeとつなぐ" }),
    ).toBeNull();
  });

  it("registers the integration when enabled from the setup step, then finishes", () => {
    const storage = memoryStorage();
    const { control } = renderApp(storage);
    finishTour();
    fireEvent.click(screen.getByRole("button", { name: "つなぐ" }));
    expect(control.sent.some((m) => m.t === "hooks.register")).toBe(true);
    expect(
      screen.queryByRole("dialog", { name: "Claude Codeとつなぐ" }),
    ).toBeNull();
    expect(storage.getItem(ONBOARDING_SEEN_KEY)).toBe("1");
  });

  it("does not greet a returning user whose storage marks it seen", () => {
    const storage = memoryStorage();
    storage.setItem(ONBOARDING_SEEN_KEY, "1");
    renderApp(storage);
    expect(screen.queryByRole("dialog", { name: "zashikiの案内" })).toBeNull();
  });

  it("reopens the welcome from Settings on demand", () => {
    const storage = memoryStorage();
    storage.setItem(ONBOARDING_SEEN_KEY, "1");
    renderApp(storage);
    act(() =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true, altKey: true }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "もう一度見る" }));
    expect(screen.getByRole("dialog", { name: "zashikiの案内" })).toBeTruthy();
  });
});

describe("App dashboard on launch", () => {
  function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
    const map = new Map<string, string>();
    return {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
    };
  }

  function renderApp(
    storage: Pick<Storage, "getItem" | "setItem">,
    crashApi?: CrashApi,
  ) {
    storage.setItem(ONBOARDING_SEEN_KEY, "1");
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        crashApi={crashApi}
        viewStorage={storage}
      />,
    );
    return { control };
  }

  const configSync = (dashboard: DashboardSettings): ServerMessage => ({
    t: "config.sync",
    notifySound: true,
    updateCheck: true,
    language: null,
    accountUsage: false,
    memoEnabled: false,
    editor: null,
    footerThresholds: DEFAULT_FOOTER_THRESHOLDS,
    notifications: DEFAULT_NOTIFICATION_SETTINGS,
    dashboard,
    fileSizeLimits: DEFAULT_FILE_SIZE_LIMITS,
    logFileMaxMb: 10,
    serverLogEnabled: true,
    operationsLogEnabled: true,
    photoFolder: "~/Downloads",
    launchPresets: [],
  });

  it("puts the configured page in front of the cockpit once the settings arrive, and Escape dismisses it", async () => {
    const { control } = renderApp(memoryStorage());
    expect(screen.queryByRole("dialog", { name: "ダッシュボード" })).toBeNull();

    await act(async () =>
      control.emit(
        configSync({
          ...DEFAULT_DASHBOARD_SETTINGS,
          url: "https://dash.example/board",
        }),
      ),
    );
    expect(screen.getByRole("dialog", { name: "ダッシュボード" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "ダッシュボード" })).toBeNull();
  });

  it("waits for the crash check before showing, so it cannot draw over a crash report", async () => {
    let answer: (log: string | null) => void = () => undefined;
    const crashApi: CrashApi = {
      last: () =>
        new Promise<string | null>((resolve) => {
          answer = resolve;
        }),
      ack: () => Promise.resolve(),
    };
    const { control } = renderApp(memoryStorage(), crashApi);
    act(() =>
      control.emit(
        configSync({
          ...DEFAULT_DASHBOARD_SETTINGS,
          url: "https://dash.example/board",
        }),
      ),
    );
    // The settings arrived first; the dashboard must hold until the crash answer lands.
    expect(screen.queryByRole("dialog", { name: "ダッシュボード" })).toBeNull();

    await act(async () => answer("boom"));
    expect(screen.queryByRole("dialog", { name: "ダッシュボード" })).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "⚠ 前回 zashiki が異常終了しました" }),
    ).toBeTruthy();
  });

  it("shows once the crash check comes back empty", async () => {
    let answer: (log: string | null) => void = () => undefined;
    const crashApi: CrashApi = {
      last: () =>
        new Promise<string | null>((resolve) => {
          answer = resolve;
        }),
      ack: () => Promise.resolve(),
    };
    const { control } = renderApp(memoryStorage(), crashApi);
    act(() =>
      control.emit(
        configSync({
          ...DEFAULT_DASHBOARD_SETTINGS,
          url: "https://dash.example/board",
        }),
      ),
    );
    await act(async () => answer(null));
    expect(screen.getByRole("dialog", { name: "ダッシュボード" })).toBeTruthy();
  });

  it("leaves the cockpit alone when no page is configured", () => {
    const { control } = renderApp(memoryStorage());
    act(() => control.emit(configSync(DEFAULT_DASHBOARD_SETTINGS)));
    expect(screen.queryByRole("dialog", { name: "ダッシュボード" })).toBeNull();
  });
});

describe("App terminal connection", () => {
  function renderSwitching() {
    const control = createFakeAppControl();
    const fake = fakeAppSession();
    render(
      <App
        control={control}
        session={fake.session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: [],
        orgColors: {},
        orgAliases: {},
      }),
    );
    const switchTo = (row: RegExp) =>
      fireEvent.doubleClick(inList().getByRole("button", { name: row }));
    return { ...fake, switchTo };
  }

  it("shows every terminal switched to on the one terminal view, selecting it again so its history replays", () => {
    const t = renderSwitching();
    t.switchTo(ROW_TANGO);
    t.switchTo(ROW_ZASHIKI);
    const views = screen.getAllByTestId("terminal-view");
    expect(views).toHaveLength(1);
    expect(views[0]?.dataset.cockpitTerminalId).toBe("@1");
    expect(t.selected).toEqual(["@1", "@2", "@1"]);
  });

  it("leaves the terminal view inactive once no terminal is selected", () => {
    const t = renderSwitching();
    t.switchTo(ROW_TANGO);
    pressCmdW();
    pressCmdW();
    expect(screen.getByTestId("terminal-view").dataset.active).toBe("false");
  });
});

describe("App pop-out windows", () => {
  function fakePopOut(open: string[] = []) {
    let closed: ((id: string) => void) | null = null;
    const api: PopOutApi = {
      open: vi.fn(async () => {}),
      focus: vi.fn(async () => true),
      close: vi.fn(async () => true),
      list: vi.fn(async () => open),
      onClosed: (fn) => {
        closed = fn;
        return () => {
          closed = null;
        };
      },
    };
    return { api, closeWindow: (id: string) => act(() => closed?.(id)) };
  }

  async function renderWithPopOut(api: PopOutApi | undefined) {
    const control = createFakeAppControl();
    const fake = fakeAppSession();
    const setPoppedOut = vi.fn();
    render(
      <App
        control={control}
        session={{ ...fake.session, setPoppedOut }}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        popOut={api}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
    await act(async () => {});
    return { ...fake, setPoppedOut };
  }

  it("offers no pop-out outside the desktop app", async () => {
    await renderWithPopOut(undefined);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0] as HTMLElement);
    expect(
      screen.queryByRole("menuitem", { name: "別ウィンドウで開く" }),
    ).toBeNull();
  });

  it("pops a terminal out from its tab menu with its title", async () => {
    const { api } = fakePopOut();
    await renderWithPopOut(api);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0] as HTMLElement);
    await act(async () => {
      fireEvent.click(
        screen.getByRole("menuitem", { name: "別ウィンドウで開く" }),
      );
    });
    expect(api.open).toHaveBeenCalledWith("@1", "zashiki", null);
  });

  it("shows the notice instead of the terminal while the selected terminal is popped out", async () => {
    const { api } = fakePopOut(["@1"]);
    const { setPoppedOut } = await renderWithPopOut(api);
    expect(
      screen.getByText("このターミナルは別ウィンドウで表示中です"),
    ).toBeTruthy();
    expect(setPoppedOut).toHaveBeenLastCalledWith(new Set(["@1"]));
    expect(
      screen.getAllByRole("img", { name: "別ウィンドウで表示中" }).length,
    ).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: /ウィンドウを表示/ }));
    expect(api.focus).toHaveBeenCalledWith("@1");
    fireEvent.click(screen.getByRole("button", { name: /メインに戻す/ }));
    expect(api.close).toHaveBeenCalledWith("@1");
  });

  it("opening a popped-out terminal from the list brings its window to the front", async () => {
    const { api } = fakePopOut(["@2"]);
    await renderWithPopOut(api);
    fireEvent.doubleClick(inList().getByRole("button", { name: ROW_TANGO }));
    expect(api.focus).toHaveBeenCalledWith("@2");
  });

  it("selects a terminal again once its window has closed", async () => {
    const { api, closeWindow } = fakePopOut(["@2"]);
    const { selected, setPoppedOut } = await renderWithPopOut(api);
    closeWindow("@2");
    expect(selected.at(-1)).toBe("@2");
    expect(setPoppedOut).toHaveBeenLastCalledWith(new Set());
    expect(
      screen.queryByText("このターミナルは別ウィンドウで表示中です"),
    ).toBeNull();
  });

  it("selects nothing for a window whose terminal has ended", async () => {
    const { api, closeWindow } = fakePopOut(["@7"]);
    const { selected } = await renderWithPopOut(api);
    const before = [...selected];
    closeWindow("@7");
    expect(selected).toEqual(before);
  });
});

describe("App pinned viewer tab across a rename", () => {
  const REPO = "/ws/org1/repo-a";

  it("keeps the tab pinned after its file is renamed from the tab menu", async () => {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    const filesListApi: FilesListApi = {
      list: () =>
        Promise.resolve({
          truncated: false,
          home: "",
          files: [
            {
              org: "org1",
              repo: "repo-a",
              path: `${REPO}/app.ts`,
              relPath: "app.ts",
            },
          ],
        }),
    };
    const { container } = render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={filesListApi}
        reposApi={fakeReposApi}
      />,
    );
    act(() =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "p", metaKey: true }),
      ),
    );
    await waitFor(() =>
      expect(container.querySelector(".quickopen-row")).not.toBeNull(),
    );
    const input = container.querySelector(".quickopen-input") as HTMLElement;
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));

    const tab = await waitFor(() =>
      screen.getByRole("tab", { name: /app\.ts/ }),
    );
    fireEvent.contextMenu(tab);
    fireEvent.click(screen.getByRole("menuitem", { name: "ピン留め" }));

    fireEvent.contextMenu(screen.getByRole("tab", { name: /app\.ts/ }));
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "名前を変更" })),
    );
    const rename = container.querySelector(
      ".tab-title-input",
    ) as HTMLInputElement;
    await act(async () => {
      fireEvent.change(rename, { target: { value: "main.ts" } });
      fireEvent.keyDown(rename, { key: "Enter" });
    });

    const renamed = await waitFor(() =>
      screen.getByRole("tab", { name: /main\.ts/ }),
    );
    expect(renamed.closest(".tab-strip-pinned")).not.toBeNull();
  });
});

describe("App Timeline search", () => {
  const EVENTS = [
    { at: 1_000, kind: "prompt" as const, text: "check acme-api" },
    {
      at: 2_000,
      kind: "command" as const,
      text: "make deploy",
      target: "make",
      outcome: "ok" as const,
    },
    { at: 3_000, kind: "read" as const, text: "src/a.ts", target: "src/a.ts" },
  ];

  function fakeCockpitTerminalsApi(): CockpitTerminalsApi {
    return {
      lastActivity: async () => ({ terminals: [] }),
      tail: async () => [],
      links: async () => [],
      images: async () => [],
      imageUrl: (_id, key) => key,
      image: async () => new Blob(),
      pastedTexts: async () => [],
      pastedText: async () => "",
      tasks: async () => [],
      commits: async () => ({ commits: [] }),
      commitPatch: async () => "",
      stats: async (id) => (id === "@2" ? EVENTS : []),
      subagentStats: async () => [],
      search: vi.fn(async () => [
        {
          cockpitTerminalId: "@2",
          hits: [{ position: 1, event: EVENTS[1] as (typeof EVENTS)[number] }],
        },
      ]),
      history: async () => ({ items: [], nextBefore: null }),
      faviconUrl: (origin) => origin,
      backgroundTasks: async () => [],
    };
  }

  function renderApp(api: CockpitTerminalsApi) {
    const control = createFakeAppControl();
    const { session } = fakeAppSession();
    render(
      <App
        control={control}
        session={session}
        gitApi={fakeGitApi}
        fsApi={fakeFsApi}
        filesApi={fakeFilesApi}
        filesListApi={fakeFilesListApi}
        reposApi={fakeReposApi}
        cockpitTerminalsApi={api}
      />,
    );
    act(() =>
      control.emit({
        t: "state.sync",
        cockpitTerminals,
        orgs: ["kilo"],
        orgColors: {},
        orgAliases: {},
      }),
    );
  }

  async function searchFor(query: string) {
    act(() =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", metaKey: true }),
      ),
    );
    const input = screen.getByRole("textbox", { name: "タイムラインを検索" });
    fireEvent.change(input, { target: { value: query } });
    const tango = await waitFor(() =>
      screen.getByRole("region", { name: "tango" }),
    );
    return { input, tango };
  }

  async function openFirstHit(query: string) {
    const { input } = await searchFor(query);
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    return waitFor(() =>
      screen.getByRole("dialog", { name: /セッションの情報/ }),
    );
  }

  it("Cmd+K finds a row in another session, and Enter opens that session's Timeline at it", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    renderApp(fakeCockpitTerminalsApi());
    const { input, tango } = await searchFor("deploy");
    expect(within(tango).getByRole("button").textContent).toContain(
      "make deploy",
    );
    scrolled.mockClear();
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));

    expect(
      screen.queryByRole("dialog", { name: "タイムラインを検索" }),
    ).toBeNull();
    const info = await waitFor(() =>
      screen.getByRole("dialog", { name: /セッションの情報/ }),
    );
    expect(within(info).getByText("tango")).toBeTruthy();
    expect(
      within(info)
        .getByRole("tab", { name: /タイムライン/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    await waitFor(() =>
      expect(
        scrolled.mock.contexts.some(
          (row) =>
            (row as HTMLElement).querySelector(".sst-text")?.textContent ===
            "make deploy",
        ),
      ).toBe(true),
    );
    scrolled.mockRestore();
  });

  it("drops the row to go to once Session info leaves the Timeline before it loaded", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    let load = (): void => undefined;
    const loaded = new Promise<void>((resolve) => {
      load = resolve;
    });
    renderApp({
      ...fakeCockpitTerminalsApi(),
      stats: async () => {
        await loaded;
        return EVENTS;
      },
    });
    const info = await openFirstHit("deploy");
    scrolled.mockClear();
    fireEvent.click(within(info).getByRole("tab", { name: /リンク/ }));
    await act(async () => load());
    fireEvent.click(within(info).getByRole("tab", { name: /タイムライン/ }));
    await waitFor(() =>
      expect(within(info).getByText("make deploy")).toBeTruthy(),
    );
    expect(scrolled).not.toHaveBeenCalled();
    scrolled.mockRestore();
  });

  it("moves focus into Session info when it opens a hit, also when Session info is already open", async () => {
    renderApp(fakeCockpitTerminalsApi());
    const info = await openFirstHit("deploy");
    expect(info.contains(document.activeElement)).toBe(true);

    await openFirstHit("deploy");
    const again = screen.getByRole("dialog", { name: /セッションの情報/ });
    expect(again).toBe(info);
    expect(info.contains(document.activeElement)).toBe(true);
  });
});
