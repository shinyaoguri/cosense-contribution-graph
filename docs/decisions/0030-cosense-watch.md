# ADR-0030 Cosense の仕様の変化は、受信の途絶と外形の見張りを毎日 GitHub Actions で回して気付く

**2026-11-29、Issue #253。** #253 の提案 1 (受信の途絶) と 2 (ログインしない外形監視) を入れた。3 (UserScript の自己診断コード) と 4 (ログインした状態の確認) は後に回す。

## 文脈

- UserScript は Cosense の**非公開の仕様**に頼っている。CSP の `img-src *` (ADR-0001)、`window.scrapbox` のイベント (ADR-0006)、
  REST (`/api/users/me`・`/api/pages/v2`・`/api/pages`・`/api/projects`)、同一オリジンの WebSocket (ADR-0025)
- **仕様が変わると黙って壊れる。** #241 では commit の包み方 (`socket.io-request` → socket.io 本来の ack) が変わり、
  サーバが ack を返さずに切るので、プロフィールへの自動挿入が止まった。UserScript は他人のブラウザで動くので、作者は気付きにくい
- 見張りの手段には制約がある
  - **PAT を CI に置かない** (ADR-0013 決定 3)。ログインが要る仕様は CI から叩けない
  - **Cloudflare の秘密を CI の検査に要しない** (ADR-0014)。Workers Logs や Analytics Engine は API トークンが無いと読めない
  - Worker から GitHub に書くにはトークンが要る
- `distribution.yml` が、外部を毎日見て Issue 1 本で知らせる作りをすでに持っている (Issue #47・#238)

## 決定

### 1. 受信の途絶を、Worker が公開する日ごとの送り手の数で見る

**どこが壊れても、最後は「記録が届かない」に表れる。** ログインが要る経路 (イベント・ビーコン) の故障もここで拾う。

- Cron が今日から 14 日を遡って、daily に行がある uid を日ごとに数え、`health(day, senders, checked)` に置く。30 日より古い行は消す
- `GET /v1/health.json` は `health` を読んで、**日付と人数だけ**を返す
- **リクエストのたびに数えない。** 未認証の URL から daily を全走査させると、rows read を外から食われる
- **公開する** (2026-11-29 にユーザーと決めた)。トークンで守ると、Worker の秘密と GitHub の秘密が 1 つずつ増え、
  ci.yml の guard も要る。出すのは人数だけで、プライバシーポリシーの「共有される範囲」に書いた。
  利用者が少ないうちは「ある日に誰かが使ったか」が分かることもそこに書いてある
- 判定は「**数え終わった直近 3 日が全部 0 で、その前の 14 日に 1 以上の日がある**」。前からずっと 0 なら使っていないだけなので知らせない。
  `checked` が 48 時間より古ければ Cron が止まっているので知らせる

### 2. ログインせずに叩ける仕様を、UserScript 本体の読み取り関数で判定する

- CSP、`/api/users/me` (未ログインは `{"isGuest":true}`)、`/api/pages/v2`・`/api/pages`・`/api/projects` の形、WebSocket の手順
  - **2026-12-22 の改訂 (#275)**: 版なしの `/api/pages/:project/:title` は Cosense が止めたので見ない。UserScript も `/api/pages/v2` だけを使う。
    `rest.page-v2` (作成者) と `rest.page` (commit に要る項目) は、同じ応答を別の読み取り関数で判定する
- **判定は本番の関数をそのまま import する** (`sensor.ts` の `originOf`・`idOf`、`page-insert.ts` の `parsePage`、`cosense-socket.ts` の `sendCommit`)。
  見張り用に別の読み方を書くと、テストの前提と見張りの前提がずれる。そのため `tsconfig.scripts.json` に DOM の型を足した
- WebSocket は、**本番の `sendCommit` に未ログインで送らせる**。open の後に CONNECT_ERROR (`44`) が来れば、
  Engine.IO の open の形と CONNECT の auth が今の手順どおりだと分かる。commit そのものは届かない
  - **2026-12-23 の改訂 (#278)**: 接続は `Origin: https://scrapbox.io` を付けて開く。Cosense が `Origin` の無い接続を断るようになり、
    Node の `WebSocket` は自分では付けないため。ブラウザの条件に合わせただけで、判定は変えていない
- 対象は配布プロジェクト `/cosense-grass` のページ `v1` (公開で、消えれば distribution.yml も知らせる)

### 3. 結果は Issue 1 本で知らせ、判定できないときも知らせる

- `.github/workflows/cosense-watch.yml` が毎日 (Worker の Cron の後) 走り、ラベル `watch: cosense` の Issue を作る・上書きする・全部 ok で閉じる
- **unknown (取得できない) も同じ Issue にする** (Issue #238。赤い run だけでは 7 日気付かれなかった)
- **required にしない。** 外の都合で赤くなる (`check-links.sh` が外部 URL を見ないのと同じ理由)

## 採らなかった案

- **本体のバンドルの文字列で変化を見る** — `/assets/index.js` は分割されていて、`lines:changed` などの文字列が入っていない (research §1)。
  更新時刻はほぼ毎日変わるので、Issue にすると誤報ばかりになる。参考として表に出すだけにした
- **受け口で受信や拒否の件数を数える** — ビーコン 1 つごとに書き込みが 1 行増え、D1 Free の rows written を食う (design §11)。
  拒否の理由まで見たくなったら、#253 の提案 3 (理由コード) と一緒に考える

## 結果

- ログインが要る仕様の変化は、**記録が 3 日届かなくなってから**でないと分からない。早く知るには #253 の提案 3・4 が要る
- 作者が 3 日使わないだけでも `health` は知らせる (使えば次の実行で閉じる)。利用者が増えれば起きにくくなる
