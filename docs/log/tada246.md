# log：tada246

## 2026-12-29
- [#8](https://github.com/tada246/eventkit-mcp/issues/8) default-project の CLAUDE.md を取り込む。本人「デフォルトプロジェクトのCLAUDE.mdをここにインポートしておいて」→ 書き換えたのはプロジェクトの説明だけで、ルールは原文のまま。リンク切れにしないため、[モデル表](../ref/model-artificial-analysis.md)と [fetch](../../tools/fetch/fetch.mjs) も一緒に入れた

## 2026-12-30
- Duet から Apple のカレンダー・リマインダーを使えるようにするか。端末を開いていなくても定期実行で動くことが条件。
  - iCloud 直結（アプリ用パスワード + CalDAV）：リマインダーは出てこない見込み（ログインしての確認はしていない）
  - EventKit 版をトンネルで公開：Mac が起きている間しか動かない
  - Dropbox などに写しを置く：読むだけならできるが、書き込みは Mac が起きるまで反映されない
  - Todoist などへ移す：公式コネクタがあるが、Apple のリマインダーを使わなくなる
  - 本人「やっぱいいや」→ 作らない
