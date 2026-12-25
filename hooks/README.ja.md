[English](./README.md) | **日本語**

# hooks/ — Claude Code hook 合流点

`notify-event.sh` は Claude Code の hook（SessionStart / UserPromptSubmit / PostToolUse / PostToolUseFailure / Notification / PermissionRequest / Stop / SubagentStop）から呼ばれ、zashiki サーバの `POST /api/hooks/event` へイベントを転送する薄いシェル。サーバはこれを受けて状態の即時再評価と通知配送を行う。

`PermissionRequest` は `permission` として転送する。`tool_name` と、セッションの情報の欄に出す入力の一部（`command`・`file_path`・`notebook_path`・`url`・`query`・`pattern`・`skill`・最初の質問）を、それぞれ500文字までに切って送る。ファイルの中身など、入力のほかの部分は送らない。スクリプトは何も出力しないので、Claude Code はいつもの許可のダイアログに進む。`PostToolUse` と `PostToolUseFailure` も同じ欄を付けて `tool` として送る。サーバは、ツール名と入力が同じ実行が終わるか、次のプロンプトかターンの終わりまで、この呼び出しを出す。許可のダイアログでない入力のダイアログ（`elicitation_dialog`）が出た時も消す。

`SubagentStop` は `subagent_end` として転送する。親セッションの id に加え、終わったエージェント自身の `agent_id` を送る。これ単体では何も通知せず、終わった後も画面に残り続けるトレイと、まだ動いているトレイを区別するために使う。`agent_id` を持たないペイロード（旧 Claude Code）は数に入れず、その場合トレイは実行中のままになる。

`Notification` を `waiting` として転送するのは、その `notification_type` が画面にウィザード／入力ダイアログを出すもの（`permission_prompt`・`elicitation_dialog`）のときだけ。他の型（`idle_prompt`・`auth_success`・elicitation の完了系）は落とし、アイドルで完了済みのセッションが応答待ちにならないようにする。`notification_type` を持たないペイロード（旧 Claude Code）は従来どおり転送する。

`jq` がある場合、各イベントに `cockpit_terminal_id` と `hook_parent_pid` も付ける。前者は zashiki が起動した claude に渡す `ZK_COCKPIT_TERMINAL_ID` を Claude Code が hook へ受け継いだもの、後者はサーバがこの hook を発火した claude を辿るための親 pid。会話内で `/resume` や `/clear` をすると claude は新しいセッション id に移るが、これによりターミナルはその claude の会話に追従し、ターミナル内で起動された別の claude（`claude -p` など）には引きずられない。zashiki が起動していない claude からはこの2つの欄はどちらも送られない。`SessionStart`（`session_start` として転送）は `/resume` や `/clear` が終わった時点で飛ぶので、次のプロンプトを待たずにターミナルが新しいセッションへ追従する。これ自体は何も通知しない。

`statusline.sh` は Claude Code の `statusLine` 用の相棒で、そのペイロードを `POST /api/hooks/statusline` へ転送し、セッション状態フッタが使用率とモデルを表示できるようにする。どちらも statusLine コマンドにのみ渡るもので、`rate_limits` は transcript に載らず、モデルも transcript には最初の応答以降しか現れない。任意設定であり、フッタのトークン・経過時間は無しでも動く。使用率のセグメントはこれを必要とし、無い場合はモデルの表示が最初の応答まで「–」のままになる。

## 設計上の約束

- **サーバ停止中でも Claude Code をブロック・失敗させない**（`curl --max-time 1 … || true`、常に exit 0）。
- トークンは `~/.zashiki/token`（サーバ起動時に 0600 で生成）を読む。無ければ POST を黙ってスキップ。
- **置換でなく合流**: `ZK_LEGACY_NOTIFY` に既存 cw 側スクリプトを指定すると、POST の後に stdin をそのまま渡して呼ぶ（既存の通知経路を殺さない）。

## セットアップ

アプリから自動登録できる。初回起動時にワンクリックのセットアップウィザードを提示し、SETTINGS には
「Claude Code 連携」トグルがある。どちらも `~/.claude/settings.json` へ冪等・可逆にマージし、既存の
hooks/statusLine を保持する（既存 statusLine は `ZK_LEGACY_STATUSLINE` でラップ）。新しいビルドが登録する
イベントが同じインストールの既存の登録に無い場合は、サーバが起動時に足す（連携を OFF にしていれば OFF のまま）。以下の手動登録は
スタンドアロン/上級者向け。

`~/.claude/settings.json` に登録する（パスは各自のリポジトリ位置に読み替え）:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh session_start" }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh prompt" }] }
    ],
    "PostToolUse": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh tool" }] }
    ],
    "PostToolUseFailure": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh tool" }] }
    ],
    "Notification": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh waiting" }] }
    ],
    "PermissionRequest": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh permission" }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh done" }] }
    ],
    "SubagentStop": [
      { "hooks": [{ "type": "command", "command": "/path/to/zashiki/hooks/notify-event.sh subagent_end" }] }
    ]
  }
}
```

引数には Claude Code の hook 名（`UserPromptSubmit` 等）をそのまま渡してもよい。

### 既存の通知スクリプトとの併用（合流）

既存の通知スクリプト（notify-waiting.sh / stop-notify.sh 等）を残したまま zashiki にも流す場合は、hook コマンドの環境変数で合流先を指定する:

```json
{
  "hooks": {
    "Notification": [
      { "hooks": [{ "type": "command", "command": "ZK_LEGACY_NOTIFY=/path/to/legacy/notify-waiting.sh /path/to/zashiki/hooks/notify-event.sh waiting" }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "ZK_LEGACY_NOTIFY=/path/to/legacy/stop-notify.sh /path/to/zashiki/hooks/notify-event.sh done" }] }
    ]
  }
}
```

二重通知は `ZK_NOTIFY`（サーバ側）とブラウザの通知トグル（client 側）で片方に寄せる。

## セッション状態フッタ（statusLine 橋渡し）

`statusline.sh` を Claude Code の statusLine コマンドとして登録すると、フッタに 5時間・週間の使用率と、まだ応答していないセッションのモデルが出る:

```json
{
  "statusLine": { "type": "command", "command": "/path/to/zashiki/hooks/statusline.sh", "refreshInterval": 10 }
}
```

`refreshInterval` は Claude Code のイベント駆動の描画に加えてタイマーでも statusLine を再実行させる指定で、上限に達したまま放置したセッションでも使用率が更新され続ける。アプリのセットアップウィザードはこれも含めて登録する。

既存の statusLine も残す場合は `ZK_LEGACY_STATUSLINE` に指定する。POST の後に stdin をそのまま渡して呼び、その stdout が状態行として描画される（置換でなく合流）:

```json
{
  "statusLine": { "type": "command", "command": "ZK_LEGACY_STATUSLINE=/path/to/legacy/statusline.sh /path/to/zashiki/hooks/statusline.sh", "refreshInterval": 10 }
}
```

## 環境変数

| 変数 | 既定 | 意味 |
|---|---|---|
| `ZK_PORT` | `8790` | POST 先サーバのポート |
| `ZK_TOKEN_FILE` | `~/.zashiki/token` | トークンファイル（テスト用の差し替え口） |
| `ZK_LEGACY_NOTIFY` | （空） | 合流先の既存通知スクリプト（実行可能ファイルのみ） |
| `ZK_COCKPIT_TERMINAL_ID` | （zashiki が設定） | claude が動いている Cockpit Terminal。`cockpit_terminal_id` として転送する |
| `ZK_LEGACY_STATUSLINE` | （空） | 合流先の既存 statusLine（`sh -c` 経由で実行＝パスも引数付きコマンドも可。stdout が描画される） |
