# Scoot

Windows 向けのシンプルなコマンドランチャーアプリ。

- ホットキー(デフォルト `Alt+Space`)で呼び出し
- キーワードでfuzzy search、Tab/Shift-Tabで選択、Enterで実行
- カスタムコマンド(URL/Command/File)、Bookmark、ローカルアプリケーション、任意のMarkdownファイル内のリンクが対象
- エイリアス + 引数(`g react` → `https://google.com/search?q=react`)
- 軽量で省メモリ。ポータブル運用で、`settings.json` / `commands.json` / `usage.json`(実行履歴) / `logs/` は exe と同じディレクトリに置く

## 設計方針

- シンプルアンドクリーン
- 抽象化は必要なときだけ行う(YAGNI)
- ファイル/関数は1つの責務を持つ(SOLID)

## 技術スタック

- Frontend: React 19, TypeScript, Vite, Fuse.js
- Backend: Rust (Tauri v2)
- Style: Tailwind CSS 4 + daisyUI 5
- Test: Jest(フロント)、`cargo test`(バックエンド)
- パッケージマネージャ: pnpm

## 構成

- `src/` — フロントエンド。`components/`(UI)、`hooks/`(状態とロジック)、`context/`、`search.ts`(Fuse.js と、略称を拾う `boundaryMatch.ts` の合成)、`tauri.ts`(IPC呼び出しはここに集約)、`listen.ts`(バックエンドのイベント購読。解除が購読完了より先でも漏れない)
- `src-tauri/src/commands/` — コマンドの `domain` / `registry`(メモリ上の一覧) / `store`(commands.json) / `loader`(各ソースの読み込み) / `execution` / `ipc`。`bookmark` / `application` / `markdown` / `local_path` が外部ソース
- `src-tauri/src/settings/` — 設定(settings.json)。0.2.x までの名前 `config.json` は、初回の読み込みで改名して読む(0.4.0 で外す。持ち運びで版を飛ばす人がいるので、1つ先のマイナー版まで残す)
- `src-tauri/src/` 直下 — `lifecycle`(reload・終了。ウィンドウが隠れている間に終わった reload は、`settings-reloaded` を出さず `WindowState.reload_unannounced` に残し、次に表示するときに1回だけ出す。タイマーの reload で、隠れた画面が全コマンドを取り直さないため)、`window`、`shortcut`、`hotkey_capture`、`tray`、`system_theme`(タスクバーのテーマ。トレイアイコンの切り替え用)、`watcher`(ファイルの変更を `settings-file-changed` にするだけ。まとめて1回にし、中身がメモリ上の設定と同じ(アプリ自身の保存)なら reload しないのは `lifecycle`)、`json`(JSON の読み込みと一時ファイル経由の書き込み。settings / commands / usage の保存はここを通す)、`notices`(ユーザーのいない所で起きた問題の通知。ウィンドウが隠れている間は保存だけして、表示されたときにフロントが `get_notices` で受け取る) など
- `design/logo/generate.mjs` — ロゴの SVG、`src-tauri/icons/` 一式(32px 以下は小サイズ用の形、トレイ用の単色アイコン)、UI が描くパス(`src/logo.ts`)を生成する。アイコンは手で編集せず、このスクリプトの寸法を変えて再生成する。`src-tauri/icons/` に残すのは Windows のビルドが読むものだけで、他のプラットフォーム向けの出力(Android・iOS・Microsoft Store・macOS・Linux)はスクリプトが消す

## 守るべき不変条件

- コマンドの実行は ID で行う(`execute_command(id, args)`)。webview から受け取ったコマンド文字列をそのまま実行しない
- 検索欄に直接入力した URL/パスは `open_target` で開く。URL は許可スキーム(http/https/mailto/ftp)のみ
- URL コマンドの引数はパーセントエンコードする。置換ロジックは Rust(`Command::substitute_args`)と TS(`substituteArgs`、プレビュー用)の2箇所にあるため、変更時は両方を揃える。両方が `src/__tests__/fixtures/substitute-cases.json` の同じケースを検証する
- `source` は実行時のみ保持し、commands.json には保存しない
- 外部ソースのコマンドに紐づく設定(`ignored` / `aliases`)は `command` 文字列をキーに settings.json へ保存する。外部コマンドの ID は `DefaultHasher` のハッシュで、Rust のバージョンをまたいで同じ値になる保証がないので、永続化には使わない
- 実行履歴(`usage.json`)は検索結果の並べ替えにだけ使い、キーは `command` 文字列(ID は外部コマンドで安定しないので使わない)。順位は `fuseScore - boost + penalty`(小さいほど上)で、`boost = 0.05 * w / (w + 3)`、`w = 回数 * 0.5^(最終使用からの日数 / 30)`。上限があるので、履歴だけで良く一致する候補を逆転させない。`penalty` は Source が `local` のときだけ固定 `0.02`(ファイル名はスコアが良く出やすく、自前のコマンドを押し出すため。はっきり良く一致するファイルは逆転できる)。式は `src/search.ts` にあるので、変えるときは `search.test.ts` と揃える

## UI

- スタイルは Tailwind 4 + daisyUI 5。設定は `tailwind.config.js` ではなく `src/App.css`(`@plugin "daisyui"`)に書く。テーマは自前の `scoot-light` / `scoot-dark` の2つだけ(daisyUI 組み込みテーマは `themes: false` で無効)。設定値は `system` / `light` / `dark` で、`src/theme.ts` の `THEME_OPTIONS` と `src-tauri/src/settings/domain.rs` の `THEMES` の値の一覧を揃える。色を変えたら、全画面のコントラスト(AA 4.5:1)を測り直す。文字を薄くするのは `text-muted`(85%)と `text-subtle`(70%、行の説明用)の2段だけ。例外は、無効にした設定セクションを `disabled:opacity-60` でまとめて薄くすること(無効なコントロールは WCAG 2.x のコントラスト要件の対象外)。未知のテーマ名は読み込み時に既定へ丸める
- 余白は Tailwind の 4px 刻みのうち `1 / 2 / 3 / 4 / 6` の段だけを使い、`.5` は使わない。画面・ダイアログ・設定の項目の外周は `p-3`、要素どうしのすき間は `gap-2`(検索バーと3点ボタンは `gap-3`、アイコンと文字、キーと説明は `gap-1`)、区画の間は `4` か `6`。段から外れる値は、理由をコメントに書く。ボタンの中のアイコンは `size` で明示する(`btn-sm` は 18、`btn-xs` は 14)。ON/OFF は `toggle` に統一する(`checkbox` は複数選択にだけ使う)。枠の外にあるラベル・見出し・キャプションは、下の枠の左端に揃え(`px-*` を付けない)、下の要素との間は `4px`(`pb-1` / `pt-1`)にする。枠の中の文字は、枠の内側のパディングで下げる。見出しは `text-sm font-semibold` の1種類
- daisyUI 4 の `form-control` / `label-text` / `input-bordered` は v5 で廃止。フォームのラベルは Tailwind のユーティリティで組む
- Tailwind 4 の `space-y-*` は、最初の要素の上余白(`margin-top`)を 0 にする。先頭に余白が要る要素(`.divider` など)を置くときは、コンテナに `pt-*` を持たせる
- 新しいクラスを使うときは、v4 の記憶ではなく v5 のドキュメントで存在を確認する

## 開発

- 起動: `pnpm tauri:dev`
- ブラウザでの UI 確認: `pnpm dev` を起動して `http://localhost:1420` を開くと、`src/dev/mockBackend.ts` のモックで動く(開発時のみ・Tauri の外でのみ有効、本番ビルドには入らない)。ウィンドウ特性(透過・ホットキー・WebView2)は再現しないので、そこは `pnpm tauri:dev` で確認する。`TauriAPI` にコマンドを足したら、モックにも足す(テストが漏れを検出する)
- push 前に CI と同じチェックを通す: `pnpm tsc --noEmit` / `pnpm lint` / `pnpm format:check` / `pnpm test` / `cargo fmt --check` / `cargo clippy -D warnings` / `cargo test`(いずれも `--manifest-path src-tauri/Cargo.toml` 付きで実行)
- `AppHandle` が要るコード(reload・通知など)のテストは `src-tauri/tests/mock_app.rs`。Tauri のモックランタイムで動かすので、`AppHandle<R>` は `R: Runtime` の汎用にしておく。モックは `is_visible()` が常に true を返す。Windows ではテスト用 exe に Common Controls v6 のマニフェストが要るので `build.rs` が `test.manifest` を埋め込む(統合テストのみ。ユニットテストの exe には入らないので、モックアプリをユニットテストで作らない)
- `cargo audit` は週次の別ワークフロー(`.github/workflows/audit.yml`)

## コミット規約

グローバル設定(`~/.claude/CLAUDE.md`)に従う。

## スコープ

軽さとシンプルさが売り。基準は「呼び出す・探す・実行する」を助け、既存の仕組みで作れること。新しいサブシステムや重い依存が要る、他のツールの方が得意な仕事は入れない。

- 範囲外: マシン全体のファイル検索、電卓・単位変換・クリップボード履歴・スニペット、プラグイン/スクリプト実行基盤、自発的なネットワーク通信(同期・更新確認・テレメトリ)、機能に見合わない重さの依存(Firefox ブックマーク用の SQLite 読み込みなど)、ユーザーが打っていない文字列をシェルに渡すこと
- 見送り: 検索の0件時の Web 検索(`g <keyword>` があり、既定の閾値ではほぼ何かが一致する)。クリップボードを引数にする `{$clip}`(`command` コマンドでインジェクション経路になる。再検討するなら URL コマンドに限る)。修飾キーで「フォルダを開く」(必要になるまで)。シェル選択・コマンドごとの環境変数(シェル文字列に `cmd /c` や `$env:X='1';` を書けば足りる)
- 管理者実行は修飾キーではなくコマンドごとの `runAsAdmin`(昇格はコマンドの性質で、キーは誤爆しやすく見つけにくい)。起動時の自動起動は設定ファイルではなくスタートアップフォルダのショートカットを正とする(ユーザーが見て消せる)
- Local Path は、登録フォルダだけ・全体で10000件の上限(幅優先。超えたら Settings Screen に出し、通知はしない)・監視なし・新規依存なし、で成立している。この範囲を超える変更は範囲外として扱う

## ドキュメント

- 用語集(下記で取り込み済み)。用語は `Avoid` に挙げた言い換えを使わない
- Issues は GitHub Issues(`github.com/oni0002/scoot`)

@CONTEXT.md
