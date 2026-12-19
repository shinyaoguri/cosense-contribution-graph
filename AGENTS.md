# AGENTS.md

Cosense (旧 Scrapbox) の活動を草として可視化する。成果物は **UserScript** (センサー兼ビューア) と
**Cloudflare Worker + D1** (記録と SVG 配信) の 2 つ。Worker は作者が 1 つホストして公開提供する。

**段階 0〜6 は完了した** (最後に残っていた段階 4 の同意画面の本番公開 (#141) と、段階 5・6 の運用での確認 (#49・#67) を 2026-12-10 に閉じた)。**段階 7 (パラメータ確定) は未着手。**
センサーは localStorage に記録する。受け口は `keys` テーブルの鍵で検証する (#54)。
段階 4 (#61) は Worker の `/auth/*`・`/v1/enroll.gif` と、UserScript の「草: サインインしてこの端末を登録」まで入れた。
段階 6 (#67) で、登録した鍵で署名して送る処理 (`sender.ts`) を入れている。
段階 8 (#73) は、ページメニュー「cosense-grass」のダイアログに、全端末を統合した草 (共有 SVG の `<img>`) を合算とプロジェクト別に並べている。
**草を描くのは Worker だけで、UserScript は数えて送るだけ** (#109、ADR-0019)。1.0.0 までは localStorage の記録から草も描いていた。
段階 8 の「草の設定」(#79) は、サインイン・read 計上の on/off・この端末の失効・全データの削除まで入れた。
ほかの端末の一覧と失効は Worker の `/account` (ADR-0017)。
**管理はページへ集約した** (#88、ADR-0018): Cosense 側はそのブラウザでしかできないことだけで、`/` (トップ)・`/account` (管理)・`/privacy` (ポリシー) を配信する。
**`/` と `/privacy` は英語、日本語は `/ja` と `/ja/privacy`** (ADR-0022。`/` と `/privacy` は Google の同意画面に登録した URL)。
**`docs/privacy.en.md` が `/privacy`、`docs/privacy.md` が `/ja/privacy` の正本**で、Text モジュールとして読み込んで `markdown.ts` が HTML にする。
**2 つは全訳どうしで、片方だけ直すと節の数の突き合わせでテストが落ちる。**
日ごとの集計値は、草とは別の推測しにくい URL の JSON `/v1/g/{publicId}/{dataKey}.json` で出す (ADR-0020)。
段階 9 (#148) は、活動の内訳を 4 軸 (作る / 育てる / 関わる / 読む) のレーダーで草とは別の SVG に出す (ADR-0021)。**#151〜#154 で実装し、ダイアログ・`/account`・トップに並べた。** ビーコンは v2 で、配布ページ `v1` を貼り替えるまでは v=1 も受ける (#159)。
段階 10 (#208) は実装して配布ページ `v1` まで届いている (実機の確認が一部残る): ページカードのサムネ向けの図 `/v1/g/{publicId}/card.svg` (曜日 × 時間帯の草と 4 軸の線。`daily` に時間帯の区間を足す。ADR-0024) と、
**UserScript が初めてページへ書く**プロフィールへの自動挿入 (同一オリジンの WebSocket で commit。insert だけでコードブロックの外。ADR-0025)。
段階 11 (#220) で **草・概観・カードを 1 つの描画 (`graph/grass.ts`) にまとめ、カードを基本形にした** (ADR-0026)。
期間 (`span=half|year`) とマス (`cell=slot|day`) で 4 つの形を描き、`{publicId}.svg` は「1 年 × 1 日」を既定にした同じ描画、`overview.svg` は廃止してカードを返す。
**外寸は `src/shared/grass.ts` の `GRASS_SIZES` が正本で、`<img>` の寸法を手で書かない。** ダイアログは 1 枚の図と形の切り替え (期間・マス) で、URL は選んだ形から `grassUrl` で作る。
**アイコンは Worker が未認証で Cosense から引くので、非公開プロジェクトでは取れない。** UserScript が自分のページの `image` から Gyazo の画像 ID だけを取り出して図の URL の `i=` に添え、Worker が ID から Gyazo の URL を組み立てて取る (ADR-0028。Gyazo 以外は非公開では出ないまま)。
**Cosense の仕様の変化は `cosense-watch.yml` が毎日見張る** (ADR-0030): ログインせずに叩ける仕様を UserScript 本体の読み取り関数で判定し (`scripts/watch-cosense.ts`)、
受信の途絶を Worker の `/v1/health.json` (Cron が数える日ごとの送り手の数。数字だけで公開) で見て、Issue 1 本 (`watch: cosense`) で知らせる。
本番は `https://grass.soui.dev` (独自ドメイン。`cosense-grass.soui.workers.dev` も有効) で、デモの草 `/v1/g/demo.svg` がある。設計の正本は `docs/`。

<!-- repo-core:begin sha256=db4c0334333a 生成物。直すのは shinyaoguri/claude-plugins の plugins/repo-standards/core/core.md -->
## 共通の核

shinyaoguri のリポジトリに共通する最低限の規約。**食い違うときは、この節の外に書いたリポ固有の規約が優先する。**

1. 変更は Issue から始め、PR 本文の `Closes #N` で閉じる (コミット側に書くと squash で消える)。閉じる Issue が無い例外には `no-issue` ラベルを付ける。CI が紐づけを見ていないリポでは任意
2. main へは PR と CI を通してだけ入れる。直接 push・force push・検査の迂回をしない
3. ブランチは `<type>/<短い説明>`。PR タイトルとコミットは Conventional Commits (`<type>(<scope>): <要約>`。type は feat / fix / docs / refactor / test / chore / ci / perf / build)。squash merge なので、PR タイトルがそのまま履歴になる
4. 1 PR は 1 つの説明で筋が通る範囲にする。途中で見つけた問題は、根本原因が同じなら同じ PR で直し、違えば起票する
5. 着手したら Issue に `status: in progress` を付け、merge か中断で外す
6. プラン・経過・決定は、会話や記憶ではなく Issue / PR に残す。PR 本文には目的・変更点・確認方法を書く
7. 恒久的な設計判断は ADR に書く。置き場は既にある所 (無ければ `docs/decisions/`)、新しい番号はその決定を扱う Issue の番号にする
8. バグ修正は、失敗する再現テストを先に書く
9. 新しいゲート・フック・ラベル・ワークフローは、塞ぐ実害を Issue で示せるときだけ足す
10. 秘密情報・個人情報・実データを、コミットにも投稿にも載せない
11. エージェントの投稿と、新しく作る Issue / PR の本文には、末尾にエージェント名とモデルの署名を付ける
12. PR 本文が揃い、必須チェックがあるリポでは、指示を待たず `gh pr merge --auto --squash` を掛けてよい。人の判断を待つ PR は Draft にして、理由を先頭に書く
<!-- repo-core:end -->

## docs の読み方

| | 役割 |
|---|---|
| `docs/decisions/` | ADR。1 件 1 ファイルで、`README.md` が一覧。**最初に読む。** 送信経路と身元の紐づけが素朴な設計と違う理由がここにある |
| `docs/design.md` | 設計。指標・スキーマ・API・配色・脅威モデル |
| `docs/research.md` | 実測事実。**基準日と出典が付いている。推測で上書きしない** |
| `docs/roadmap.md` | 実装順と段階ごとの完了条件。どこまで進んだかもここにある |
| `docs/privacy.md` | プライバシーポリシー (日本語)。英語版の `privacy.en.md` と全訳どうし |

設計判断を変えるときは ADR を足すか、既存 ADR に改訂を書く。**ADR は `docs/decisions/NNNN-<slug>.md` に
1 件 1 ファイルで足し、`docs/decisions/README.md` の一覧に 1 行足す** (漏れは `check-links.sh` が落とす)。
**`docs/decisions.md` は古いリンクの受け皿で、ADR を足さない** (#149)。**本文に件数を書かない** (足すたびにずれる。#37)。

## 検証

```sh
npm run check                # push 前のゲート。lint → typecheck → knip → test → build
npm run lint:fix             # biome の自動修正 (import の並びもここで直る)
npm run dev                  # wrangler dev。/__scheduled で Cron を叩ける
./scripts/check-links.sh     # Markdown の相対リンクが実在するか
```

**CI も `npm run check` を呼ぶ**ので乖離しない。**Cloudflare の認証情報なしで green になることが
不変条件** (Workers のテストはローカルの workerd だけで走る)。

**`check-links.sh` は外部 URL を見ない。意図的。** 一次情報への出典を大量に持つので、到達性を CI で
見ると先方の都合で赤くなる。出典の鮮度は `research.md` の基準日付きの記述で人間が管理する。
外部を見るのは配布ページの見張り (`distribution.yml`、Issue #47) と Cosense の見張り (`cosense-watch.yml`、ADR-0030) だけで、どちらも required にしない。

テスト中の「Missing required secrets」は**設計どおりで失敗ではない** (`secrets.required` を宣言していて、
CI に秘密を置かない)。ローカルで消したいときは `.dev.vars.example` を `.dev.vars` にコピーする。

## 触るときの注意

### デプロイをローカルから打たない

**`wrangler deploy` / `d1 ... --remote` / `secret put` は GitHub Actions からだけ。** ローカルの
`npm run` に並べない (ADR-0014)。複数の Cloudflare アカウントがあり、非対話実行は先頭を黙って
選ぶので、どのアカウントに向いているか分からないまま実行する事故を防ぐ。

**`CLOUDFLARE_API_TOKEN` をローカルに置かない。** この変数はすべての認証プロファイルを上書きする。
rc ファイルにも `.env` にも書かない。ローカルは `wrangler auth activate` でこのディレクトリに
プロファイルを束縛する。

### `wrangler d1` の既定はローカル

**フラグ省略時の既定はローカル。公式ドキュメントは「`--local` なしならリモート」と書いているが
実装と逆** (`research.md` で実測済み)。`--local` / `--remote` を常に明示する。

### Cosense の CSP から外へは送れない

`connect-src` が許可リストなので **`fetch` も `sendBeacon` も使えない。** 送信は `img-src *` を
通る画像 GET ビーコン。日次ビットマップを毎回全量送り、サーバは OR でマージする (ADR-0001、0002)。
受信方向は存在しないので、統合された草は共有 SVG を `img` で見る。

### 識別子の桁数

| | 値 |
|---|---|
| `uid` | HMAC-SHA256 の先頭 160 bit を base64url にした **27 文字** |
| `ph` | `SHA-256(uid + ":" + プロジェクト名)` の先頭 **16 桁**。`*` は全体の予約値 |
| `publicId` | `SHA-256(uid + ":" + 対象)` の先頭 **32 桁** |

`uid` は全行に出るので行サイズに直接効く。短縮した経緯は ADR-0013 決定 2 にある。

### 生成物と設定の細かい約束

- **`worker-configuration.d.ts` はコミットする。** `wrangler types --check` が差分を見るため。
  **wrangler を上げたら `npm run typegen` を回す** (でないと `typecheck` が落ちる)
- **バインディングと `secrets.required` は使うコードと一緒に足す** (ADR-0014 決定 8)。
  本番デプロイは実アカウントと照合するので、使っていないものを宣言すると初回デプロイで落ちうる。
  **足したら `npm run typegen`**
- **knip の `ignoreDependencies: ["cloudflare"]` は消さない。** `cloudflare:test` という
  仮想モジュールを `cloudflare` という実パッケージだと誤認するため
- **biome は `worker-configuration.d.ts` を見ない** (生成物で 15,000 行あるため)
- **`vars` は `wrangler.jsonc` が正本。** ダッシュボードで足してもデプロイのたびに消える。
  **`secrets.required` に足したら `.github/workflows/ci.yml` の guard と `names` も足す** (でないとデプロイが落ちる)
- **`wrangler.jsonc` に `routes` を書かない。** 独自ドメインはダッシュボードの Custom Domain で付けている。
  1 つでも宣言するとデプロイが宣言に無いカスタムドメインを外し、CI 用トークンにもゾーンの権限が要る (ADR-0014 決定 10)
- **`npx wrangler deploy --dry-run` を直接打たない。** `.claude/settings.json` の deny が
  `wrangler deploy` を前置マッチで止めるので `--dry-run` も止まる。**`npm run build` を使う**

### 破壊的変更では配布ページを分ける

UserScript は他人のブラウザで動く。**同一パスの中身を差し替えてよいのはバグ修正だけ。**
Worker の API も `/v1/` を固定し、破壊的変更では `/v2/` へ上げる。
配布は公開プロジェクト [`/cosense-grass`](https://scrapbox.io/cosense-grass/) で、**利用者が import するのは `v1`、`v2`… (リリース版) だけ**。
**本体はビルドごとの不変のページ `b-<build>` に置き、`v1` はそこへの 1 行の import (ポインタ) にする** (ADR-0005 の 2026-11-29 の改訂 (2)、#255)。
`npm run paste:build` で `b-<build>` を新しく作って貼り、自分のページで `b-<build>` を import して実機で見てから、
`npm run paste:point -- v1` で `v1` を向ける。**差し戻しは `npm run paste:point -- v1 b-<古い build>`**。`b-…` は書き換えず、消さない。
貼るのは `scripts/paste-distribution.ts` (ADR-0013 決定 3 の改訂)。
手元の `cosense` CLI (`@helpfeel/cosense-cli`、または cosense-cli プラグインの `bin`。`cosense login https://scrapbox.io` 済み) を使うので **CI では動かない** (PAT を Secrets に置かない)。
**貼る前に、作業ツリーが最新の `origin/main` で変更が無いことをスクリプトが確かめ**、違えば書き込む前に止まる (#138)。
先に `npm run build:userscript` で作り直す。差し戻しなど意図して別のコミットを貼るときだけ `--allow-stale`。
**どのコードが貼られているかはバンドルの 1 行目の指紋** (`// cosense-grass build <12 桁> — commit ...`) で見分ける。
`build` が同じなら 2 つのページは同じコードで、`commit` は判定に使わない (main が進むと変わる)。ページ名 `b-<build>` もこの 12 桁。
**ops を手で組んで貼らない** — 分割の順番を間違えると配布ページが空になる (#105)。
貼った後の突き合わせはスクリプトが `check-distribution.sh` を呼んで行う
(**末尾の改行 1 つを落としてから比べる**。Cosense は行の配列なので配信物に改行が無い。**ポインタは 1 段だけ辿る**)。

## 開発フロー

`CONTRIBUTING.md` は置かない。外部からの報告は Issue で受ける (テンプレートは `.github/` にある)。

- main から `<type>/<短い説明>` を切り、小さく作って PR
- PR タイトルは Conventional Commits。squash merge でそのままコミット要約になる
- `Closes #N` は **PR 本文**に書く。コミットメッセージ側は squash で捨てられる
- 見た目が変わる変更は証跡を Gyazo へ上げて URL を貼る。**画像をリポジトリにコミットしない**
- **README の画像は `docs/readme-images.json` の台帳が正本**で、`<img>` 行は手で書かない。
  草・概観・説明図の描画を変えたら `npm run dev` を起動して `npm run readme-images` で撮り直す
  (Gyazo へ上げて台帳と README を書き戻す。撮り直さないと `test/worker/readme-images.test.ts` が落ちる)
