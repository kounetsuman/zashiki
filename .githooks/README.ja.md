[English](./README.md) | **日本語**

# .githooks — コンタミ防止フック

秘密情報を「入る前」に止めるためのバージョン管理された git フック群。
`core.hooksPath` で有効化するため、clone した contributor も同じ防御を得る。

## セットアップ

`pnpm install` 時に `package.json` の `prepare` が自動で設定する。手動なら:

```bash
git config core.hooksPath .githooks
brew install gitleaks   # 未導入の場合
```

## フック一覧

| フック | 対象 | 手段 |
|---|---|---|
| `pre-commit` | staged 差分 | `gitleaks git --staged` |
| `commit-msg` | コミットメッセージ | `gitleaks stdin` |
| `pre-push` | push するコミット群 | `gitleaks git --log-opts=<range>` |

## 誤検知の逃がし

- 該当行に `gitleaks:allow` コメント
- `.gitleaksignore` に指紋を登録
- `.gitleaks.toml` の `[allowlist].paths` に除外パスを追加

## 最後の砦（GitHub 側）

ローカルフックをすり抜けても止まるよう、GitHub の
**Secret scanning → Push protection** をリポジトリ設定で有効化する。
