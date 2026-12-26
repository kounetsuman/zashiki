[English](./README.md) | **日本語**

# @zashiki/client

Vite + React + xterm.js のブラウザクライアント。状態は `state.sync` を受ける薄い store（zustand）。UI の各 View・状態遷移の仕様は各コンポーネント隣の `*.test.tsx` / `*.test.ts` が正本。

## ドメインモデル（ユビキタス言語）

UI の正規用語。コードには旧名（`windowId` / `SessionState` / `PanelId`）が残る箇所があり、その rename は follow-up で追う。命名ルール（casing・ワイヤ境界）は root の [`CLAUDE.md`](../../CLAUDE.md) にある。

- **Area** — View を配置するレイアウト領域。
- **View** — Area に描画される概念（容器）。中身は View ごとに変わる。（「Panel」は廃止。Sub Area の面は `… View`。）

```
Main Area
├ Cockpit Tabs — Memo（任意・先頭固定）| Cockpit Terminal | Viewer | Diff
└ Cockpit View — Cockpit Terminal | Viewer を表示（Cockpit Tab で1つ）
     └ Cockpit Terminal — 耐久ユニット。中で Claude Session (sid) が走る
          ├ CockpitTerminalState — waiting_input / running / running_bg_agent / idle / watching / no_claude / exited / starting / unknown
          ├ Background Activity — runningSubagents / shellsRunning / monitorsRunning / mcpTasksRunning / vitestRunning / limited（直交フラグ）
          ├ menuOpen — 直交フラグ。Claude Code のメニュー/オーバーレイ表示中は状態グリフを歯車に差し替える
          ├ apiError — 直交フラグ。直前のターンが API エラーで終わった idle セッションは状態グリフを差し替える
          ├ History View — read-only。ターミナルの先頭に出るボタンを押すと重ねて出す。Claude Session の transcript から、ターミナルが持っている所より前の会話を見せる（`src/lib/conversation-window.test.ts`, `src/lib/conversation-seam.test.ts`）
          └ term / termId — xterm.js の描画スロット（Cockpit Terminal に張り付く）

Sub Area
├ Cockpit Terminal List View — Organization で束ねる。行 = Cockpit Terminal（選択で Cockpit View に表示）
│ └ Session Info Toolbar — 一覧の下に、アクティブな Cockpit Terminal の Session Info View のタブごとのボタンを数のバッジつきで並べる（`src/ui/SessionInfoToolbar.test.tsx`）
│ └ Session Info Pane — ツールバーの下、常に3行分の高さ。アクティブな Cockpit Terminal の、記録の止まったサブエージェント・止まっていそうな裏のシェル・サブエージェントの進み具合・動いているシェルの順に並べ、4つ以上は残りを数で出す（`src/session/session-info-pane.test.ts`）
├ Background Task View — 1日以上放置されている Cockpit Terminal を先頭にまとめて出す（`src/lib/idle-cockpit-terminals.test.ts`）。その下に各 Cockpit Terminal のバックグラウンド Bash タスク。止まっていそうなものを先頭に、判定した理由つきで出す（`src/session/background-task-rows.test.ts`）
└ Notification View（未読/既読）/ Help View / Settings View

Navigation Area — Sub Area View の切替
Cockpit Footer — Cockpit Terminal ごとの状態（モデル・トークン・経過時間）
Session Info View — Session Info Toolbar から、押したボタンのタブを選んで開くモーダル（`src/ui/SessionInfoModal.test.tsx`）
├ Links — Claude Session に出た URL（`src/session/session-links.test.ts`）
├ Images — Claude Session に貼り付けた画像と、ツールが返した画像のサムネイル。クリックで Viewer に開く（`src/session/session-images.test.ts`）
├ Pasted Texts — Claude Session に貼り付けたテキストを最初の数行つきで。コピーするか Viewer に開ける（`src/ui/SessionPastedTextsSection.test.tsx`）
├ Commits — Claude Sessionがしたコミットをpushしていないものから並べ、作ったpull requestを添える。コミットの差分をViewerに開ける（`src/ui/SessionCommitsSection.test.tsx`）
├ Stats — Claude Session がしたことをファイル・コマンド・外部アクセス・拒否に分けて数える。行を押すとその行に絞った Timeline に移る（`src/session/session-stats.test.ts`）
└ Timeline — 同じできごとを時刻の順に（`src/session/session-stats.test.ts`）
Overlay — Notification Toast, Modal, Dashboard
```

- **Cockpit Terminal**（旧 window/session）— 「session」と呼ばないのは、Ctrl+C で Claude の実行が終わっても端末自体は生き残るため。
- **Claude Session**（`sid`）— Cockpit Terminal の中で走る一過性の Claude Code 実行。
- **Viewer** — read-only のファイルビューワー。zashiki は vibe coding 専用コックピットなので、エディタに育てる予定はない。
- **Memo** — 唯一の任意スクラッチパッドエディタ。Settings で有効にすると Cockpit Tabs の先頭に固定表示される。read-only 原則に対する唯一の意図的な例外（Viewer/Diff は read-only のまま）。Cmd-S で `<repos.conf のあるディレクトリ>/memo.md` に保存し、サーバが `memo.sync` で全クライアントへ配信して同期する。未保存の編集があるとタブに dirty dot が出る。Tab / Shift+Tab で選択が掛かっている行をまとめてインデント／アンインデントする（インデント文字はクリップボード編集モーダルと共有。`src/ui/editor-indent.test.ts`）。
- **Pinned tab（ピン留めタブ）** — 各タブは右クリックメニューからピン留めできる。ピン留めしたタブは左端の専用の固定ストリップに並び、残りのタブを横スクロールしても隠れない。他のタブが開いている間、このストリップはタブバーの 2/3 までしか取らない（ピン留めしすぎても残りのタブに辿り着けなくならない）。収まらない分はピン留めタブ側が細くなって収まり、ボタン類の幅まで縮んだらストリップ内でスクロールする。Memo タブは暗黙的にピン留めされる（先頭固定・ピン留めトグルなし）。仕様の正本は `src/tabs/tab-model.test.ts`。
- **Organization**（`org`）— Cockpit Terminal はいずれか1つに所属し、一覧はこれで束ねる。
- **Dashboard** — zashiki の起動時や Mac のスリープ復帰時にコックピットの前面へ出す任意のページ。アドレス・表示タイミング・毎回か1日1回かは Settings で決める。アドレスが空（既定）なら何も出さない。Web のアドレスはそのまま埋め込むため、埋め込みを拒否するサイトは表示されない。デスクトップアプリではそのアドレスのオリジン内でしか表示が切り替わらず、別オリジンへのリンクやリダイレクト（ログインページ、`example.com` → `www.example.com`、`http` → `https` など）は読み込まれないため、最終的なアドレスを設定すること。ページが別オリジンから埋め込む内容も空白になる。ローカルファイルはサーバ経由で読み込むため `.html` ファイルに限られ、リンク先のファイルは配信されないので単体で完結している必要がある。いずれの場合もページは不透明オリジンで動くので、アプリのトークンやストレージには一切届かない代わりに、ページ自身のスクリプトも Cookie やストレージを使えない。Escape・背景クリック・✕ で閉じられるが、ページ内にフォーカスが移った後の Escape はそのページのものになるため、✕ は常に使える。規則は `src/lib/dashboard.test.ts` と `src/ui/useDashboard.test.tsx`。

## 起動（開発）

```sh
# 1. Rust server を起動（起動ログに token file の場所が出る。~/.zashiki/token に token）
cargo run --manifest-path crates/zashiki-server/Cargo.toml

# 2. client dev サーバを起動（server とは別ポート）
VITE_ZK_SERVER=http://127.0.0.1:8790 pnpm -F @zashiki/client dev

# 3. ブラウザで開く（token は ~/.zashiki/token の値）
open "http://127.0.0.1:5173/?token=<token>"
```

トークンは初回アクセス時に sessionStorage へ保存され、URL からは即座に除去される
（cookie は使わない）。タブを閉じるとトークンは消えるので、
再入場は `?token=` 付き URL から。

## 手動チェックリスト（自動テスト対象外）

IME 合成・スクロール/コピーの体感は Playwright で再現できないため、
リリース前に人間が以下を確認する。

### IME 日本語入力

- [ ] ターミナルで日本語を入力できる（変換前のプリエディット文字列が xterm.js 上に表示される）
- [ ] スペースで変換、Enter で確定した文字列だけが pty に送られる（プリエディットが二重送信されない）
- [ ] 変換候補ウィンドウがカーソル位置近くに出る（画面外・原点に飛ばない）
- [ ] 確定後に続けて ASCII を打っても取りこぼしがない
- [ ] Claude Code のプロンプトで日本語を入力 → 送信 → 表示が崩れない

#### 不具合報告のために IME 入力を記録する

打った文字が時々だけ正しく届かない（余計な文字が入る・欠ける）時は、設定 → 開発モードの
「入力した文字を記録する」をオンにする。ターミナルの見えない入力欄に届いたイベント（キー・IME の
変換・欄の中身）と送った文字列が、ほかの[ログ](../../README.ja.md#ログ)と同じ場所の `input.log` に、
1行1件の JSON で残る。

### スクロール

- [ ] ホイールで xterm.js 自身の scrollback を遡れ、最初のプロンプトまで戻れる
- [ ] 最下部までスクロールすると live 表示へ戻る
- [ ] スクロールで遡っている間もキー入力（q 等）がターミナルへ届く
- [ ] 大量出力（`yes` 等）中でも UI が固まらない（フロー制御。止めた後に追いつく）

### コピー

- [ ] Shift+ドラッグで xterm.js のテキスト選択ができる（アプリ側の mouse mode と衝突しない）
- [ ] 選択するとクリップボードへ自動コピーされる（別アプリに貼り付けて確認）
- [ ] 日本語・罫線を含む行のコピーで文字化けしない
- [ ] 右クリックでブラウザ標準のコンテキストメニューが出る

### 再接続

- [ ] server を再起動するとステータスバーが reconnecting になり、復帰後にターミナルが再表示される
- [ ] ウィンドウ切替バーで選んだ窓が、再接続後も表示され続ける

### Memo（編集操作は Playwright で完全再現できないため手動）

- [ ] Memo エディタに入力するとタブに dirty dot が出る。Cmd-S で保存され dot が消える
- [ ] 保存した内容がリロード後も残る（`<repos.conf のあるディレクトリ>/memo.md` に書かれる）
- [ ] `memo.md` を外部（または別クライアント）で編集するとエディタに反映され、編集中の未保存内容を上書きしない
