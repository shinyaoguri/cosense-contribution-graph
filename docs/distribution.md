# 配布ページの貼り方と差し戻し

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
