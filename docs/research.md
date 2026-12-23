# 実測結果 — Cosense の制約調査

調査日 2026-09-12。このツールの設計はここに書かれた事実の上に立っている。
Cosense の内部 API は[公式が「予告なく変更する」と明言している](https://scrapbox.io/help-jp/API)ので、
**動作がおかしくなったら、まずこの文書の事実が今も成り立っているかを確認する**こと。

値の基準日を必ず添えてある。数値や構文を書き換えるときは基準日も更新する。

---

## 1. Content-Security-Policy (最重要)

### 実ヘッダ (2026-09-11 取得、プロジェクトによらず同一)

```
default-src 'self';
base-uri 'self';
font-src 'self' cdnjs.cloudflare.com fonts.gstatic.com;
form-action 'self';
frame-ancestors 'self';
img-src * data: blob:;
object-src 'none';
script-src 'self' cdnjs.cloudflare.com maps.googleapis.com 'unsafe-eval'
           helpfeel-tweaks.helpfeel.com www.google.com www.gstatic.com;
script-src-attr 'none';
style-src 'self' fonts.googleapis.com cdnjs.cloudflare.com 'unsafe-inline'
          helpfeel-tweaks.helpfeel.com;
connect-src 'self' i.gyazo.com t.gyazo.com wss://scrapbox.io
            api.openai.com *.openai.azure.com maps.googleapis.com
            bedrock.ap-northeast-1.amazonaws.com bedrock-runtime.ap-northeast-1.amazonaws.com
            bedrock-agent.ap-northeast-1.amazonaws.com bedrock-agent-runtime.ap-northeast-1.amazonaws.com
            https://upload.gyazo.com https://storage.googleapis.com
            https://sentry.io www.google.com;
frame-src 'self' www.google.com www.youtube.com player.vimeo.com anchor.fm
          podcasters.spotify.com creators.spotify.com open.spotify.com
          gyazo.com *.gyazo.com helpfeel-tweaks.helpfeel.com dashboard.helpfeel.com;
media-src *;
worker-src 'self';
upgrade-insecure-requests
```

`connect-src` は allowlist なので、**自前ドメインへの `fetch` / XHR / WebSocket / `sendBeacon` は通らない**。
`img-src *` と `media-src *` だけが外部へ開いた出口。

CSP は時間とともに変わる。2023-09 に OpenAI、2024 年に AWS Bedrock が `connect-src` へ追加された
履歴があるので、将来 allowlist に自前ドメインを置ける見込みはない。
過去のヘッダ記録: [villagepump/ScrapboxのCSP](https://scrapbox.io/villagepump/ScrapboxのCSP)

### scrapbox.io のページ内で実行した検証 (2026-09-12)

| 試行 | 結果 |
|---|---|
| `fetch("https://example.com/", {mode:"no-cors"})` | `TypeError: Failed to fetch`。`securitypolicyviolation` が `connect-src` で発火 |
| `navigator.sendBeacon("https://example.com/", "x")` | **戻り値は `true`** だが同じく `connect-src` 違反が発火。キューに入っただけで送信はブロックされる |
| `new Image().src = "https://placehold.co/1x1.png?kusa=...&t=..."` | `onload` 10x10。CSP 違反なし |
| `new Image().src = "https://www.google.com/favicon.ico?kusa=...&t=..."` | `onload` 32x32。CSP 違反なし |
| 同じ画像に `crossOrigin="anonymous"` を付けた場合 | `onerror`。先方が `Access-Control-Allow-Origin` を返さないため。CSP 違反ではない |

結論。**外部ドメインへのクエリ付き GET は通る。** `sendBeacon` の戻り値は送信成否の判定に使えない。

`report-uri` / `report-to` が設定されていなくても `securitypolicyviolation` イベントは発火するので、
出口が塞がれたかをクライアント JS だけで検知できる
([CSP3 §5.5](https://www.w3.org/TR/CSP3/) — イベント発火とレポート送信は別の条件分岐)。

### 2026-10-07 の再取得と、同一オリジンの WebSocket (Issue #208)

**`connect-src` は 2026-09-11 と同じだった** (並びだけ違う)。2026-10-07 07:16:59 GMT に
`curl -I https://scrapbox.io/cosense-grass/` で取った。**`'self'` と `wss://scrapbox.io` を含む**ので、
UserScript から scrapbox.io 自身へ WebSocket を開くのは CSP の範囲内。

ログイン済みの内蔵ブラウザ (Chrome 系) のページの中で開いて確かめた (読み取りだけ。commit は送っていない)。

| 試行 | 結果 |
|---|---|
| `new WebSocket("wss://scrapbox.io/socket.io/?EIO=4&transport=websocket")` | **約 0.5 秒で open。** CSP 違反なし。最初に `0{"sid":…,"upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}` が届く |
| 続けて `40` を送る (既定の名前空間への接続) | `40{"sid":…}` が返る |
| `transport=polling` で同じ URL | `400 {"code":0,"message":"Transport unknown"}`。**websocket だけを受ける** |

本体がこの接続で何を送っているかは §4 の「同一オリジンの WebSocket で commit を送る経路」。

### 毎日の見張りで確かめている事実 (基準日 2026-11-29、ADR-0030)

**`scripts/watch-cosense.ts` が毎日確かめている** (`.github/workflows/cosense-watch.yml`)。見張りが ❌ を出したら、この節と §4 の該当する記述を実測で直す。
以下は 2026-11-29 に、**ログインせずに** Node 24 の `fetch` と `WebSocket` で取った。

| 対象 | 結果 |
|---|---|
| `https://scrapbox.io/cosense-grass/` の CSP | `img-src * data: blob:`、`connect-src` に `'self'` と `wss://scrapbox.io`。2026-09-11 の記録と同じ |
| `wss://scrapbox.io/socket.io/?EIO=4&transport=websocket` | 約 0.7 秒で `0{"sid":…,"upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}`。当時は Origin ヘッダを付けなくても開いた。**2026-12-13 頃から `Origin: https://scrapbox.io` が無いと 400 `Forbidden`** (#278。2026-12-23 の実測で、Cookie は要らず `Origin` だけで開く。ブラウザは必ず付けるので UserScript には影響しない) |
| 続けて `40{"protocolVersion":2}` を送る | **`44{"message":"You are not logged in yet."}`** (CONNECT_ERROR)。ログイン済みなら `40{"sid":…}` (上の表) |
| `/api/users/me` | 200 `{"isGuest":true}` |
| `/api/pages/v2/cosense-grass/v1`・`/api/pages/cosense-grass/v1` (**後者は 2026-12-18 頃から 404**。§4、#275) | どちらも `id`・`user.id`・`created`・`commitId`・`lines` を含む |
| `/api/projects/cosense-grass` | `id` を含む |
| 本体のバンドル `/assets/index.js` | 約 1.4MB で、**分割されていて `lines:changed`・`addMenu`・`protocolVersion` の文字列を含まない**。中身の文字列で仕様の変化は追えない。`Last-Modified` は 2026-11-28 17:19:58 GMT で、ほぼ毎日変わるので判定に使わず参考に出すだけ |

**ログインが要る仕様 (`window.scrapbox` のイベント、commit の ack) はこの見張りでは見えない。** それが壊れたときは、Worker の `/v1/health.json` (日ごとの送り手の数) が 0 になることで気付く。

**GitHub Actions のランナーから `https://grass.soui.dev/v1/health.json` を読むと 403 になる** (2026-11-29〜12-05 の毎日の実行、#257)。
同じ時期に手元からは 200 で、UA を `node` / `undici` / 空にしても 200 (2026-12-06)。Worker はこの経路で 403 を返さないので、
独自ドメインのゾーンの守りがランナーの IP を止めていると見ている (Cloudflare のダッシュボードでは確かめていない)。
見張りは同じ Worker の `cosense-grass.soui.workers.dev` から読む。

### 画像リクエストの仕様上の制約

- 画像は `keepalive` を持てない。ページ破棄時に
  [Fetch 仕様の fetch group termination](https://fetch.spec.whatwg.org/#fetch-groups) で**中断される**。
  これが `sendBeacon` / `fetch(keepalive)` が推奨される理由そのもの
- `new Image()` を DOM に挿入しなくてもフェッチは開始し、フェッチ中は
  [HTML 仕様が document からの強参照を保証する](https://html.spec.whatwg.org/multipage/images.html#updating-the-image-data)
  ので GC で中断されない
- `onload` / `onerror` は HTTP ステータスではなく**デコード可能な画像が返ったか**で決まる。
  404 でも有効な画像バイト列を返せば `onload`、200 でも非画像なら `onerror`。
  `204 No Content` は本文が空なので `onerror`
- `crossorigin` を付けた CORS モードの画像も CSP では `img-src` の管轄。
  effective directive は request の `destination` で決まり、`destination` は `"image"` のまま
  ([CSP3 §6.8.1](https://www.w3.org/TR/CSP3/), [Fetch Standard](https://fetch.spec.whatwg.org/#concept-request-destination))
- 既定の Referrer-Policy は `strict-origin-when-cross-origin` なので、クロスオリジン画像には
  origin しか送られない。`img.referrerPolicy = "no-referrer"` を `src` より前に設定すれば origin も出ない
- URL 上限は **Cloudflare の 16KB** が実効のボトルネック
  ([Workers Limits](https://developers.cloudflare.com/workers/platform/limits/))。
  ブラウザ側は Chrome 2MB、Safari 約 80,000 文字、Firefox 約 65,536 文字 (後者2つは二次情報)

### Cosense の Service Worker が画像リクエストを作り直す (2026-09-14)

**Service Worker がページを制御していると、上の `no-referrer` は効かない。** 届く Referer はオリジンだけ
(`https://scrapbox.io/`) で、**プロジェクト名もページ名も含まない。** UserScript から `/v1/probe.gif` へ送った実測と、
Service Worker のコードの両方で確かめた (Issue #31)。

実測。Chrome で、自分のページの UserScript から送った (2026-09-14 JST)。**送ったものはすべて届き、中身も壊れなかった。**

| 時刻 | プロジェクト | ページの制御 | 送ったもの | Referer | `Sec-Fetch-Dest` |
|---|---|---|---|---|---|
| 0:18〜0:20 | 公開 | (記録なし) | 240 / 8,000 / 15,000 文字、タブを隠したとき | あり (形は測っていない) | `image` 以外 |
| 9:55 | 公開 | (記録なし) | 同上 | なし | `image` |
| 10:04 | 公開 | **制御外** (強制再読み込み) | 240 / 8,000 / 15,000 文字 | なし | `image` |
| 10:07:16 | 非公開 | **制御下** | タブを隠したときの 240 文字 | **オリジンだけ** | `image` 以外 |
| 10:07:44 | 非公開 | **制御外** | 240 / 8,000 / 15,000 文字 | なし | `image` |

「ページの制御」は `navigator.serviceWorker.controller` の有無。最初の 2 回はまだ記録していなかったが、
Referer と `Sec-Fetch-Dest` の組み合わせから、0:20 は制御下、9:55 は制御外だったと読める。

原因。`https://scrapbox.io/serviceworker.js` の画像の経路 (`respondImageNetworkFirst`) は
**`fetch(request, { mode: request.mode, credentials: request.credentials })`** で送り直している。
fetch のハンドラは、https・GET・destination が image・Gyazo のアップロードでない、といった条件で横取りするので、
**制御下のページからの画像ビーコンは毎回ここを通る。**

- [Fetch 仕様の `new Request(input, init)`](https://fetch.spec.whatwg.org/#dom-request) は、init が空でないとき
  request の referrer を `"client"` に、referrer policy を空に戻す。**ページで付けた `no-referrer` はここで捨てられる**
- 新しい request は destination を引き継がないので空になり、`Sec-Fetch-Dest: empty` で届く
- referrer は Service Worker 自身の URL になる。`serviceworker.js` の応答に `Referrer-Policy` ヘッダが無いので
  既定の `strict-origin-when-cross-origin` が効き、クロスオリジンなので**オリジンだけに切り詰められる**。
  アプリのページは `referrer-policy: no-referrer` を返しているが、Service Worker の fetch には効かない
- 強制再読み込み (Cmd+Shift+R) で開いたページは制御外になり、ページの `no-referrer` がそのまま効く
- 画像の応答は URL をキーに Cache Storage へ保存される (ADR-0001 の 2026-09-12 の改訂に既出)
- **制御下でも、作り直された画像リクエストの応答から `naturalWidth` が読める。** 署名つきの記録 (`/v1/p.gif`、約 1,240 文字) を
  制御下で自動送信し、URL が壊れずに届いて (署名の検証が通り) 幅 16 が読めた (2026-09-14、§2 の「自動のきっかけでの記録の送信」)

**測れていないこと。**

- 公開プロジェクトの制御下で Referer の形。referrer は Service Worker の URL から作られ、プロジェクトに依らないので、
  非公開と同じオリジンだけになるはず
- Chrome 以外のブラウザ

### 検討して却下した他の出口

- `storage.googleapis.com` が `connect-src` にあるが、GCS への書き込みには署名が必要で、
  署名の取得経路が自前サーバになるため循環する。公開書き込みバケットは荒らしと課金のリスク
- `sentry.io` が `connect-src` にある。Sentry の公開 DSN は客体側に埋め込む設計なので技術的には
  データを流せるが、イベント枠の濫用であり不適切
- `media-src *` で `<video>` / `<audio>` を使うと request destination が `"audio"` / `"video"` になり
  Cosense の Service Worker の画像ルーティングをすり抜ける。ただし Range 分割と `preload` 遅延があり
  画像より不確実
- top-level navigation は CSP の管轄外 (`navigate-to` は 2022 年に仕様から削除)。ページ遷移を伴うので実用外
- `<link rel="dns-prefetch">` はホスト名しか運べない
- Tampermonkey の `GM_xmlhttpRequest` は CSP を越えられるが、1行導入の要件を捨てることになる

---

## 2. UserScript の実行環境

[公式ヘルプ](https://scrapbox.io/help-jp/UserScript) と、Cosense 本体のバンドル
(`https://scrapbox.io/assets/chunks/chunk-B4OOUBCQ.js` 内の `UserScript` ストア) を読んで確定した。

**2026-09-14 に読み直した** (段階 5 のセンサーの前提、Issue #49)。そのときの本体は `https://scrapbox.io/assets/index.js` が読む
`chunks/chunk-ZEIOSPH4.js` で、`chunk-B4OOUBCQ.js` はもう無い。ページ・行・保存処理・UserScript のストアはすべてこの chunk にある。
**chunk の名前は配信のたびに変わる**ので、読み直すときは `index.js` の import から辿る。

### 評価方法

```js
let n = document.createElement("script");
n.async = true;
n.setAttribute("src", this.src);
n.setAttribute("type", "module");
n.setAttribute("crossorigin", "use-credentials");
n.id = "user-script";
document.getElementsByTagName("body")[0].appendChild(n);
```

`src` は `/api/code/{project}/{CurrentUser.name}/script.js?{Date.now()}`。

- `type="module"` なのでトップレベル `import` と `await` が使える
- **`crossorigin="use-credentials"` が致命的**。module script の credentials mode は子孫 import にも
  継承され、credentials mode が `include` だと `Access-Control-Allow-Origin: *` は拒否される
  (厳密なオリジンエコーと `Access-Control-Allow-Credentials: true` が必要)。
  つまり **Worker から `/v1/s.js` を import させる設計は成立しない**
- `async` なのでアプリ初期化との順序保証がない

### 実行条件

- ユーザー設定の `config.userScript` が有効 (Settings → Extensions)
- `CurrentProject.isMember` が true。**ゲスト閲覧では動かない**
- 書く場所は「そのプロジェクト内の、自分のユーザー名と同じタイトルのページ」の `code:script.js` だけ。
  settings ページに書いても効かない

### 配布ページからの import (2026-09-14 実測)

**公開プロジェクトの配布ページからの import は、非公開プロジェクトでも動く** (ADR-0005 の前提。Issue #31)。
Chrome で、公開プロジェクト `/shinyaoguri` の `cosense-grass-probe` ページにバンドルを置き、
公開プロジェクトと持ち主の非公開プロジェクトの両方で、自分のページに次の 1 行だけを書いた。
どちらでもページメニューに疎通確認の項目が出た。

```
code:script.js
 import "/api/code/shinyaoguri/cosense-grass-probe/script.js"
```

**2026-09-14 に配布先を専用の公開プロジェクト `/cosense-grass` に移した** (ADR-0005 の改訂、#46)。上の実測は移す前のページで行った。

**配布ページを差し替えても承認は求められなかった。** 自分のページの `script.js` が変わらないので SHA1 が一致する
(下の「SHA1 承認ゲート」のとおり)。

自分のページの `code:script.js` は、ページ内のすべての `code:script.js` を上から連結した 1 つのファイルとして
配信される。既存の UserScript と並べて置いても、配布側は import の 1 行を足すだけでよい。

### ポインタのページからの入れ子の import (2026-11-29 実測)

**1 行の import だけを持つページを import すると、その先のページまで取得して評価する** (ADR-0005 の 2026-11-29 の改訂 (2)、#255)。
`/cosense-grass/try-pointer` に `import "/api/code/cosense-grass/b-2592cb83ad55/script.js";` の 1 行だけを置き、
Claude Code の built-in ブラウザ (Chromium) で `https://scrapbox.io/cosense-grass/` を開いて、
コンソールから `await import("/api/code/cosense-grass/try-pointer/script.js?nocache=…")` を呼んだ。

- 例外は出ず、`performance.getEntriesByType("resource")` に `try-pointer/script.js` と `b-2592cb83ad55/script.js` の 2 件が並んだ
- 行き先の `b-…` はクエリなしの素の URL で取得される (ポインタに書いた URL のまま)。**貼り終わる前の `b-…` を指すポインタを作らない** (下の #244 と同じ理由)
- 確かめたのは動的 import。Cosense が注入する `<script type="module" crossorigin="use-credentials">` からの静的 import は、
  同じオリジンなので credentials mode の違いは効かないと見ているが、自分のページの import を `try-pointer` に変えて確かめたのはまだ

同じ日に、`npm run paste:build` で 3,723 行のバンドルを新しいページ `b-2592cb83ad55` に貼った (挿入 6 回・切り替え・削除 1 回で 34 秒)。
**新しいページなので 503 は 1 回も出なかった** (同じページの貼り替えでは新旧 2 本ぶんの区間に 503 が続いた。下の research §4、#180)。

### 配布ページの `script.js` はエッジで 2 時間キャッシュされる (2026-09-14 実測)

**`https://scrapbox.io/api/code/<project>/<page>/script.js` は Cloudflare のエッジにキャッシュされる。** 元のサーバの応答に
`Cache-Control` が無く、`cf-cache-status: HIT` と `age` が付いて返る。#46 で消した旧配布ページを、クエリを付けない `curl` で
2 分ごとに取得して測った。

| 時刻 (UTC) | 応答 |
|---|---|
| 07:08:50 | エッジが取得した時刻 (`last-modified` と `age` から逆算) |
| 07:30 までに | 持ち主がページを消した。07:30 にページ API (`/api/pages/...`) が 404 を返した |
| 07:31〜09:07 | **200 のまま** (`HIT`、`age` は 1,376 から 7,140 まで増えた)。消した後も中身が返った |
| 09:09:51 | 404 (`cf-cache-status: EXPIRED`) |

- **期限は 7,200 秒 (2 時間)。** `Cache-Control` の無い 200 に Cloudflare が付ける既定のエッジの期限と合う
- **ページを消してもキャッシュは消されない**
- 同じ URL にキャッシュを避けるクエリ (`?nocache=<時刻>`) を付けると、元のサーバの値 (404) が返る
- `/api/pages/...` は `cf-cache-status: DYNAMIC` で、キャッシュされない

**ただし、持ち主のブラウザ (ログイン済み) には、配布ページの貼り替えが 2 時間を待たずに届いた。**

- 14:45〜14:53 (JST) に #41 の版で送った後、#44 の版に貼り替えた
- 15:23 の読み込みで、#44 で足した自動送信が動いた
- 届いた理由は確かめていない。ページの編集でキャッシュが消されるのか、ログイン済みのリクエスト (Cookie つき) はエッジのキャッシュを通らないのか、のどちらか

**影響。**

- **ログインしていない経路で配布ページを見ると、最長 2 時間古い中身を見る。** CI で配布ページの古さを見張るとき (#47) は、クエリを付けて元のサーバの値を取る
- 利用者のブラウザにも遅れが出うるかは、上の理由が分かるまで断定しない。貼り替えた直後に確かめるときは、ページを開き直して自動送信やメニューの動きで版を見分ける

#### 新しい配布ページは、貼る前に素の配信 URL を叩くと 2 時間使えなくなる (2026-11-28 実測、#241)

**空のページを作った直後に `curl https://scrapbox.io/api/code/cosense-grass/<page>/script.js` (クエリなし) で疎通を見ると、
その時点の中身がエッジに 2 時間キャッシュされる。** その後にバンドルを貼っても、**素の URL は古い中身を返し続ける。**

- `dev-next` を作るときに、`code:script.js` と仮の 1 行だけのページで配信 URL をクエリなしで 1 回叩いた (200 を確かめるため)
- 直後に `npm run paste -- dev-next` でバンドルを貼り、`check-distribution.sh` は一致と判定した
  (**この判定は `?nocache=` を付けるので元のサーバの値を見ていて、エッジのキャッシュを見ていない**)
- 22 分後、クエリなしの取得は `cf-cache-status: HIT` / `age: 1348` で**仮の 1 行だけ**を返した。クエリ付きはバンドルを返した
- **import した側では何も起きない。** 中身がコメント 1 行のモジュールが評価されるだけなので、エラーも出ず、
  センサーもページへの挿入も動かない (ページの commit が 1 つも増えないことで見分けられる)

**作法。**

- **新しい配布ページの配信 URL は、バンドルを貼り終えるまでクエリなしで叩かない。** 疎通を見るなら `?nocache=$(date +%s)` を付ける
  (`check-distribution.sh` は最初からそうしている)
- 叩いてしまったら、**別の名前のページに貼り直す**のが早い (2 時間待つか、import に `?v=…` を付けて元のサーバから取らせてもよい)

### SHA1 承認ゲート

本体が script.js を fetch して SHA1 を計算し、localStorage の `userScriptSHA1[projectId]` と比較する。
不一致なら**タグを注入せず**、「新しいUserScriptを読み込む」バナーを出す。

つまり **`code:script.js` の中身を書き換えるたび、リロード後に手動承認が1回必要**。
逆に言えば、script.js を1行の `import` に固定しておけば、import 先を更新しても承認は要らない。
これが「配布ページを別に置く」方式の実務上の利点。

### 自動のきっかけでの記録の送信 (2026-09-14 実測)

**クリック無しでも、UserScript は IndexedDB から鍵を読み、署名し、画像 GET で送り切れる** (Chrome、#36・#44)。
ページを読み込んだとき (UserScript の実行直後) と `visibilitychange` の hidden のときに、署名つきの記録を自動で送った。
4 回すべてが「変化なし (幅 16)」だった。幅 16 は Worker が署名を検証した後にしか返らない。

| 開き方 | きっかけ | Service Worker | きっかけから結果まで |
|---|---|---|---|
| 強制再読み込み | 読み込み時 | 制御外 | 1.3 秒 |
| 強制再読み込み | タブを隠したとき | 制御外 | 0.1 秒 |
| 通常の再読み込み | 読み込み時 | 制御下 | 0.8 秒 |
| 通常の再読み込み | タブを隠したとき | 制御下 | 1.2 秒 |

- IndexedDB の読み出しと WebCrypto の署名は、ユーザー操作 (transient activation) を要求しない。仕様どおりの結果
- 所要時間は、前の送信を待った時間を含む
- タブを閉じたとき、凍結されたタブ、Chrome 以外は測っていない

### 常駐

```js
let r = () => {
  ["list","page","stream"].includes(Layout.get())
    && e !== CurrentProject.name
    && (e = CurrentProject.name, this.reload())
}
```

再読込するのは**プロジェクト名が変わったときだけ**。プロジェクト内のページ遷移では再読込されず、
モジュールインスタンスがそのまま生き続ける。プロジェクトを移ると再注入される。

DOM に挿した要素は遷移で消えるので、`page:changed` / `layout:changed` で再マウントと後片付けが必要。

#### 配布モジュールは 1 ドキュメントで 1 回しか評価されない (2026-09-14、実装と仕様から。実機で未確認)

再注入は、古い `#user-script` タグを外し、`src` に `?{Date.now()}` を付けた新しいタグを足す (`removeUserScriptTag` と
`renderUserScriptTag`)。**自分のページの `script.js` は URL が毎回違うので、プロジェクトを移るたびに評価し直される。**

一方、その中の `import "/api/code/cosense-grass/v1/script.js"` は固定の URL。モジュールマップは URL で引かれるので
([HTML Standard の module map](https://html.spec.whatwg.org/multipage/webappapis.html#module-map))、
**2 回目以降の import はキャッシュされたモジュールを返し、本体を評価しない。** タグを外しても、評価済みのモジュールが
登録したタイマーやリスナーは残る。

- **最初に読み込んだプロジェクトで 1 回だけ評価され、アプリ内でどのプロジェクトへ移っても動き続ける**
- 移った先の自分のページに import の 1 行が無くても、UserScript が無効でも、メンバーでなくても止まらない。
  **「1 行書かなければ記録されない」(ADR-0007 決定 5) は、モジュールの側で今のプロジェクトを確かめないと成り立たない**
- 別の URL (`dev` と `v1`) を別々のプロジェクトで import すると、それぞれ 1 回ずつ評価される
- 移った先で評価し直されないので、`Project.name` を読み込み時に 1 回だけ読むと古い値を使い続ける

### `window.scrapbox` API

`window.scrapbox` は `window.cosense` のエイリアスで、実体は `events` の EventEmitter。

イベントは5つだけ。すべて `requestAnimationFrame` 越しに1フレーム遅延する。

| イベント | ペイロード |
|---|---|
| `lines:changed` | `{by}` |
| `page:changed` | なし。`event === "load"` かつタイトルが変わったときのみ |
| `project:changed` | なし。同様にプロジェクト名が変わったときのみ |
| `layout:changed` | なし。値が変わったときのみ |
| `infobox:changed` | `{by}` |

**`lines:changed` の `by` で発火元が判別できる** (2024-10-03 のリリースノートで追加)。

| `by` | 意味 |
|---|---|
| `edit` | 自分のローカル編集 |
| `remote` | WebSocket で届いた他ユーザーのコミット |
| `navigation` | ページロードに伴う行の入れ替え |
| `userscript` | UserScript 自身による `insertLine` / `updateLine` |

この `{by}` は [`@cosense/types`](https://github.com/scrapbox-jp/types) の `eventName.ts` には型がない。
イベント名の union だけで、型定義がランタイムに追いついていない。

各行のプロパティ (`BaseLine`) には `userId` / `created` / `updated` がある。

#### 2026-09-14 に読み直して分かったこと

**`by` は上の 4 つだけではない。** 行ストアの変更通知の `event?.by` をそのまま渡しているので、`event` を付けずに
通知する経路では **`undefined`** になる。

| 経路 | `by` |
|---|---|
| 元に戻す / やり直し (`p.Line.emitChange()`) | `undefined`。自分の編集で、実際に送信される |
| 元に戻せず衝突したときの `setLines` | `undefined` |
| キー入力のほか、URL の `?body=` による挿入、ユーザーページの雛形、ページのコピー、アップロードや AI の挿入 | `edit` |
| ページ履歴のスナップショットの表示 | `navigation` |
| 受信したコミットの適用 (socket 経由と、再接続時の取り直し) | `remote`。**別のタブや端末での自分の編集もここに入るはず** (推測) |

- 1 回の操作で `edit` が複数回出ることがある (最終行より後への入力で空行を足す分、ブロックの左右移動は行ごと)
- **ページの保存が完了したときには `lines:changed` も `page:changed` も出ない**

**`scrapbox.Page` のゲッターは、Layout が `page` 以外だとすべて `null` を返す。**

```js
get id() { return p.Layout.get() !== "page" ? null : p.Page.id; },
```

- ゲッターは `created` / `updated` / `lines` / `title` / `id` / `metadata` / `cursor` / `selection`
- `id` はページを読み込んだ API の応答から付く。保存のコミットは `pageId: p.Page.id` で作るので、
  **まだ保存されていないページ (プレースホルダー) にも ID があり、保存しても変わらない** (実機で未確認。傍証は下の 2026-09-26 の実測)
- `created` / `updated` は読み込み時の応答のままで、その後のコミットでは更新されない
- `lines` はまだ保存していない手元の編集も含む

**ページが保存済み (`persistent`) かを知る公開 API は無い。** ストアは chunk のローカル変数で、window に出ていない。
保存が完了すると内部の `Page.persistent` が `true` になるが、イベント名の無い通知なので UserScript には届かない。
間接的に知る手段は次のとおり。

| 手段 | 弱点 |
|---|---|
| 同一オリジンの REST `/api/pages/v2/:project/:title` の `persistent` (`connect-src 'self'` なので通る) | 1 回ごとにリクエストが要る |
| DOM の `main.page.not-persistent` クラス | 非公開の実装 |
| `scrapbox.Project.pages` の `exists` | 読むたびに検索候補を全件複製する |

#### 2026-09-26 の実測 (Chrome 系の内蔵ブラウザ、ログイン済み、Issue #150)

**プレースホルダー** (まだ無いタイトルの URL を開いただけで、何も書いていないページ) を読み取りだけで調べた。

- `scrapbox.Page.id` は付いている (24 桁の 16 進)。`scrapbox.Page.lines` は 1 行 (タイトル行)
- 同じタイトルの REST `/api/pages/v2/:project/:title` は **200 で `persistent: false`**。`user.id` は**見ている自分**、
  `created` は**問い合わせた時刻**。**`id` は呼ぶたびに作り直され、`scrapbox.Page.id` とも一致しない**
- DOM の `.page.not-persistent` は付いている

**保存の前後で `scrapbox.Page.id` が変わらないかは、保存が要るので直接は確かめていない。** 傍証として、ページ ID は先頭 8 桁が
作られた時刻 (unix 秒) の ObjectId の形をしていて、既存の 90 ページ (3 プロジェクト、作成順の新しい方から) で
`created − ID の時刻` は **0〜191 秒 (中央値 2 秒) で、負はなかった。** 保存の時点で ID を作り直すならこの差はほぼ 0 に
そろうはずで、プレースホルダーを開いた時刻の ID が保存後も残っていると読める。

**`scrapbox.Page.waitForSave()` がある。** 型定義にも上の表にも無かった。本体では次の形で、未送信か送信中のコミットが無くなるまで 10ms ごとに待つ。

```js
async waitForSave(){if(p.Layout.get()==="page")for(;p.Sync.hasUnpushedOrPushingCommit;)await(0,pP.default)(10)}
```

`scrapbox.Page` のゲッター以外のメンバーは `show` / `insertLine` / `updateLine` / `waitForSave` / `infobox`。

**`scrapbox.Page.lines` の各行は、記法を含む行にだけ `nodes` を持つ** (記法の無い行には無い)。
`nodes` は構文木で、リンクは `{type: "link", unit: {page, content, whole}, children}` の形。同じページで見えた `type` は
`link` / `urlLink` / `deco`。ほかに `title` (タイトル行)、`section`、`codeBlock` (コードブロックの行) が付く

**その他。**

- `scrapbox.on` / `once` / `off` がある (`off` は `removeListener` の別名)。1 イベントに 10 本を超えると警告が出る
- `scrapbox.User` は `name` / `email` / `uiLanguage` だけで **id が無い**。id は `/api/users/me` で取る
- `Layout` は `page` / `list` / `stream` のほか、`settings-*-page` や `project-settings-*-page` など 30 以上の値を取る
- `page:changed` はプロジェクト内のページ遷移で出るが、**出ない場合がある。** ページ A → 一覧 → ページ A と戻ったとき、
  リネームや `/new` でタイトルが確定したとき、別プロジェクトの同名ページへ移ったとき。UserScript は非同期で注入されるので、
  読み込み時のページの `page:changed` はもう過ぎている
- 行の `userId` は**最終更新者** (作成者ではない)。`created` は行を挿入した時刻、`updated` は本文を最後に更新した時刻 (秒)
- 型定義は main (2026-07-14 に本体と同期) にあり、JSR の最新版 0.11.7 (2025-09-30) には `User` や `Page.created` が無い

---

### ページメニューの項目は、クリックの処理中に `onClick` を呼ぶ (2026-09-14、本体のバンドルから読んだ)

`scrapbox.PageMenu.addItem` の項目は、本体の `chunk-ZEIOSPH4.js` で `<a onClick=…>` (`ActionLink`) として描かれる。
React の合成イベントなので、**ネイティブの click の処理中に `onClick` が呼ばれ、transient activation が残る**。
キーボードは `onKeyUp` の Enter / Space で同じ `onClick` を呼ぶ。サインインのポップアップを `onClick` の同期区間で開けるのはこのため
(Issue #61)。**コードから読んだだけで、実機ではサインインのメニューを押して確かめる。**

---

### ページメニューには独立したボタンも足せる (2026-09-17)

`scrapbox.PageMenu.addItem` はハンバーガーの**中**に項目を足すが、`scrapbox.PageMenu.addMenu` は
**`div.page-menu` に独立したボタンを足す**。1 クリックで押せる。

```js
scrapbox.PageMenu.addMenu({ title, image, onClick });
```

| | |
|---|---|
| `title` (必須) | ホバーで出る tooltip の文字。**ボタンの要素の `id` にもなる** |
| `image` (必須) | アイコンの URL。**CSP が `img-src * data:` なので data: URI でよい** (§1) |
| `icon` | `kamon kamon-play` のような CSS クラス。`image` の方が優先される |
| `onClick` | 押したときに実行する関数 |

`addMenu` は内部で `emitChange` を実行する (`addItem` / `addSeparator` も同じ)。

出典: [scrapboxlab/Page Menuにボタンを追加する](https://scrapbox.io/scrapboxlab/Page%20Menu%E3%81%AB%E3%83%9C%E3%82%BF%E3%83%B3%E3%82%92%E8%BF%BD%E5%8A%A0%E3%81%99%E3%82%8B)。
**一次情報ではなく有志のまとめ**なので、実機で確かめた分だけ下に足していく。

- [ ] **同じ `title` で `addMenu` を呼び直したとき、上書きされるか / ボタンが重複するか** (Issue #122)

---

### esbuild の tree-shaking はトップレベルの呼び出しと二項演算を落とさない (2026-09-16 実測、esbuild 0.28.2)

**未参照でも配られる。** `src/shared/` に置いた Worker 専用のコードが、UserScript のバンドルに
2,655 バイト残っていた (`bands.ts` + `blue-pink.ts` の 16 進表、`oklch.ts` の変換行列、
`graph.ts` の `WEEKDAY_LABELS` と `CELL` / `GAP` / `STEP`)。Issue #110 で気付いた。

落ちるかどうかは**初期化子が副作用なしと判定できるか**で決まる。

| 形 | 例 | 未参照なら |
|---|---|---|
| 素の宣言・関数・オブジェクト | `var SCHEMES = {...}`、`function f() {}` | **落ちる** |
| 配列リテラル | `var a = [1, 2, 3]` | **落ちる** |
| トップレベルの関数呼び出し | `var bluePink = bandScheme({...})` | **残る** |
| メソッド呼び出し | `["日","月"].map(...)` | **残る** |
| 二項演算 | `var STEP = CELL + GAP` (`CELL`・`GAP` ごと) | **残る** |
| 除算を含む配列 | `[12831 / 3959, -329 / 214]` | **残る** |

再現は 2 ファイルで足りる。**エントリ自身の export は落ちない**ので、別モジュールから
1 つだけ import する形にする。

```sh
mkdir -p /tmp/ts && cd /tmp/ts
cat > dead.js <<'EOF'
export var plainArray = [1, 2, 3];
export function plainFn() { return 1 }
function make(x) { return x }
export var fromCall = make({ big: "payload" });
export var fromMap = ["日", "月"].map((t) => t);
export var CELL = 11, GAP = 3, STEP = CELL + GAP;
export var withDivision = [12831 / 3959, -329 / 214];
export var used = "used";
EOF
printf 'import { used } from "./dead.js";\nconsole.log(used);\n' > entry.js
npx esbuild --bundle --format=iife entry.js
```

出力に残るのは `make` / `fromCall` / `fromMap` / `CELL` / `GAP` / `STEP` / `withDivision`。
`plainArray` と `plainFn` は消える。

**帰結**: 片側しか使わないコードを `src/shared/` に置くと、配られるかどうかが esbuild の副作用判定に
依存する。置き場で解く (ADR-0019 の 2026-09-16 の改訂)。`scripts/build-userscript.mjs` が
`metafile.inputs` を見て `src/worker/` の混入でビルドを落とす。

## 3. 画像としての SVG 表示

### 判定は拡張子 (確定)

本体バンドルの `normalizeIconUrl`:

```js
function normalizeIconUrl(e){
  e = e.replace(/\?.+$/, "");
  /\.(png|jpe?g|gif|svg)$/i.test(e) || (e += "#.png");
  return e
}
```

- `svg` は本体バンドルにもパーサにも入っている。**SVG は画像として展開される**
- **実際の Worker に対して端から端まで成立した (2026-09-13)。** `workers.dev` にデプロイした
  `/v1/g/demo.svg` (`Content-Type: image/svg+xml; charset=utf-8`、`width` / `height` / `viewBox` 付き)
  を `[ ]` 記法で Cosense のページに貼り、表示されることを確認した (Issue #20)
- クエリパラメータ付きでも `[ ]` 単体記法なら展開される (実レンダリングで確認)
- ~~`[[ ]]` (strongImage) の正規表現にはクエリ許容部がないので、**クエリ付き URL は `[ ]` で貼る**~~
  **2026-10-07 の訂正**: `[[ ]]` の正規表現もクエリを許す (下の正規表現)。`[[ ]]` で貼ったクエリ付き URL の実レンダリングは確かめていない。
  `[[ ]]` は本文で大きく出る (下の「本文の画像の大きさ」) ので、草は今までどおり `[ ]` で貼る
- 拡張子のない URL も末尾に `#.png` を付ければ画像化できる
- ~~`webp` は [progfay/scrapbox-parser](https://github.com/progfay/scrapbox-parser) にはあるが
  本体バンドルの該当箇所では未確認~~
  **2026-10-07 の訂正**: `webp` は本体のパーサの画像の正規表現にある (下)。上の `normalizeIconUrl` (2026-09-12 に読んだもの) には無い

**本体のパーサが画像と認識する正規表現** (2026-10-07、本体の `assets/index.js` と chunk を読んだ)。

```js
image:       /\[(https?:\/\/[^\]\s]*\.(?:png|jpe?g|gif|svg|webp)(?:\?[^\]\s]+)?)\]/i
strongImage: 同じ形を [[ ]] で囲んだもの
```

- 拡張子の後ろに `?query` を許す。`[^\]\s]*` が `#` も飲むので、`…/perc#.svg` のような「`#` の後ろに拡張子」も画像になる
- **本文の画像の大きさ** (2026-10-07、CSSOM から): `.line .image { max-width: 100%; max-height: 300px }`。
  `[[ ]]` の画像は `max-width: 95%; max-height: none`

### SVG が表示されない唯一の落とし穴

Cosense は拡張子を見て `<img>` にするかを決め、描画できるかはブラウザが Content-Type で決める。
`/api/code/.../test.svg` が表示されなかった事例は `Content-Type: text/plain` が返っていたため。

**自分のサーバから配信するなら `Content-Type: image/svg+xml` を必ず付ける。**

既知の注意点 ([scrapboxlab/SVG](https://scrapbox.io/scrapboxlab/SVG)):

- `width` / `height` / `viewBox` の3つを埋める。埋めないとサイズが崩れ、拡大表示も小さくなる
- 画像全体が `<a>` で包まれるので、SVG 内部のリンクはクリックできない

**ただし画像そのものを開けばリンクは効く** (2026-09-18 実測、Issue #119)。
SVG を URL で直接開くとドキュメントとして描画されるので、`<a href>` がクリックでき、実際に遷移する。
**応答に付けている `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'` は
ナビゲーションを止めない** (`default-src` は fetch ディレクティブで、リンクの遷移は対象外)。
ローカルの `wrangler dev` で `/v1/g/demo.svg?l=villagepump` を開き、
埋め込んだ `scrapbox.io/villagepump` のリンクを押して `https://scrapbox.io` へ遷移するのを確認した。

**Cosense に貼られた `<img>` からは 3 段階になる** (2026-10-08 実測、Chrome 系の内蔵ブラウザ、Issue #232)。

1. 画像をクリックすると、**画像の URL へは移らず、拡大のモーダル** (`.full-content-modal`) が開く。
   画像は `<a href="画像のURL" target="_blank">` で包まれているが、クリックは Cosense が受けてモーダルにする
2. モーダルの中も画像は `<img>` のままで、SVG の中のリンクは押せない。**画像の下に画像の URL が文字のリンク** (`target="_blank"`) で出る
3. その URL を押すと SVG が新しいタブでドキュメントとして開き、そこで `<a href>` が押せる

[`scrapboxlab/SVG`](https://scrapbox.io/scrapboxlab/SVG) の SVG のバッジで確かめた (DOM を読み、クリックしてモーダルの中身を見た)。

### SVG の文字コードは XML 宣言では変わらない (2026-10-06 実測、Chrome 系の内蔵ブラウザ、Issue #127)

草の SVG に XML 宣言 (`<?xml version="1.0" encoding="UTF-8"?>`) は無い。日本語 (曜日・月・凡例) の文字コードを伝えるのは
`Content-Type: image/svg+xml; charset=utf-8` だけだが、**宣言を足しても、困る文脈は直らない**。
`https://grass.soui.dev/v1/g/demo.svg` の本文を、`charset` の無い `Content-Type` で配って確かめた。

| | 文脈 | 宣言 | 文字コード | 「10月」 |
|---|---|---|---|---|
| A | SVG を単体で開く (`image/svg+xml`、charset なし) | なし | UTF-8 | 読める |
| E | 同上 | あり | UTF-8 | 読める |
| B | charset の無い HTML (`text/html`) にインラインで貼る | なし | windows-1252 | `10æœˆ` |
| C | 同上 | あり | windows-1252 | `10æœˆ` |

- **単体の SVG は、宣言が無くても UTF-8 で読まれる。** XML は宣言が無ければ UTF-8 が既定。A と E は同じ
- **HTML にインラインで貼ると、宣言は効かない。** HTML のパーサは `<?xml …?>` をコメントのノードにして捨てる
  (C の `body` の最初の子はコメントで、中身は `?xml version="1.0" encoding="UTF-8"?`)。文字コードは HTML 側が決める
- **直すのは貼る側。** HTML に `<meta charset="utf-8">` を付ける (または `Content-Type` に `charset=utf-8`)。`<img>` で参照すれば、この問題は起きない
- 本文を ASCII だけにする (日本語を `&#x6708;` のような数値文字参照にする) なら、B・C も読める。ただし本文のバイト数と ETag が変わり、
  ユーザー名 (英数字以外も使える。#196) も同じ扱いにする必要がある。要るかは、HTML に貼る使い方が出てから決める
- `file://` で保存した SVG を開いたときは、内蔵ブラウザがスクリプトを許さず確かめていない。単体の SVG と同じ XML の規則になるので、A と同じ見込み

### キャッシュ (グラフの鮮度に直結)

- **Cosense 側にプロキシもサーバキャッシュもない。** `<img src>`、ページの `image` フィールド、
  `og:image` すべて生 URL をそのまま持つ。~~Gyazo だけ `/thumb/1000` を付ける特別扱い~~
  **2026-10-07 の訂正**: 特別扱いは Gyazo と Cosense のファイルだけで、形は下の「カードのサムネとプロキシ」。
  Gyazo はカードで `/max_size/400`、本文と `og:image` で `/max_size/2000` になる
- Service Worker は画像を **network-first** で扱う。毎回 `fetch()` してから保存し、
  キャッシュを返すのは fetch が throw したとき (オフライン等) だけ。48 時間で失効し、
  ストレージ使用量が quota の 20% を超えると画像キャッシュを全消去する

つまり**鮮度は自分のサーバの `Cache-Control` で完全に制御できる**。短い `max-age` を返すこと。

### ページカードのサムネの寸法と切り抜き (2026-10-07 実測、Chrome 系の内蔵ブラウザ、Issue #208)

`/cosense-grass/`・`/help-jp/`・`/villagepump/` のページ一覧 (グリッド) で `getComputedStyle` と CSSOM を読み、
本体の `assets/index.js` と chunk を読んだ。

**枠の形。**

- グリッドは `.page-list ul.grid { grid-template-columns: repeat(auto-fill, minmax(147px, 1fr)); gap: clamp(8px, 1.5svw, 16px) }`。
  外側は `.container { max-width: 1200px; padding: 8px }`。**`@media` の分岐は無い**
- カードは `.grid li { aspect-ratio: 1 / 1.1 }`。枠線はテーマで違い、`default-minimal` は 1px、`default`・`blue` は 0
- サムネの枠 `.icon` は、カードの幅を W、枠線を b として **幅 `W − 10 − 2b`、高さ `1.1W − 5 − 2b − header`**。
  header はタイトルが 1 / 2 / 3 行で 44 / 64 / 84px
- W は 147〜224px。**画面幅 1141px 以上は 7 列で W = 155.43 に固定**され、枠は 145.4 × 122 (枠線ありは 143.43 × 119.97)
- 枠の幅 ÷ 高さは、1 行のタイトルで 1.08〜1.22 (画面幅 768px 以上は 1.13〜1.22)、2 行で 1.21〜1.49、3 行で 1.36〜1.91。
  **枠の比は一定ではない**
- ページの関連ページの一覧は `minmax(146px, 1fr)` で、ほぼ同じ形

**画像の置き方。**

- `.icon img { display: block; width: 100%; margin: 0 auto }` で、高さは auto。`object-fit` は既定の `fill` で、高さが auto なので効かない
- **画像は枠の幅に合わせ、上端をそろえ、はみ出した下を切る。** 775 × 146 の草 (`demo.svg`) は 143.43 × 27.02 で、枠の上端の細い帯になる
- 5:4 の画像は (1280px 幅・枠線 0 で計算)、1 行のタイトルなら下に約 5.7px の余白が残り、2 行なら下の 12%、3 行なら 29% が切れる
- **画像のあるカードは説明文を出さない**
- プロジェクトの CSS で上書きできる。`/villagepump/` は `object-fit: cover` にしている

### サムネに選ばれる画像 (2026-10-07、本体のバンドルと `/api/pages` から、Issue #208)

- 本体の `getPageMetadataFromLines` が本文を上から走査し、**最初の画像**をページの `image` にする。
  タイトル行・コードブロック・テーブルの中は除く
- 行の途中の画像、`[[ ]]` の画像、**リンク付きの画像 (imageLink、`[画像の URL リンク先]`) の画像の側**も数える
- YouTube は `i.ytimg.com/vi/{id}/mqdefault.jpg` になる
- **アイコン記法は候補にならない。** `[shokai.icon]` だけのページは `image: null`
- API の `image` の形: Gyazo は `…/raw`、Cosense のファイルは `scrapbox.io/files/{id}.png`、外部 URL は元のまま (`?query` も `#.svg` も残る)。
  `/help-jp/` の 147 ページで画像のあるページは 80 (Gyazo 55、Cosense のファイル 24、外部 1)
- **外部の SVG がサムネになっている実例がある。** `/villagepump/` の `icon.soui.dev/…svg`、`/customize/` の `idy.vercel.app/perc#.svg`、
  `img.shields.io/…svg?…`
- `image` はページを保存したときに決まると推測する (本体がメタデータを計算して commit に入れるため。§4 の WebSocket の節)。
  URL を固定して中身を配信元で更新するなら、ページを編集し直さなくてもサムネは新しくなる

### カードのサムネとプロキシ (2026-10-07、Issue #208)

- カードの `src` は、Gyazo の `/raw` を `/max_size/400` に替えるのと、`scrapbox.io/files/…` に `?type=thumbnail` を付けるだけ。
  **それ以外の URL はプロキシを通らず、元の URL のまま `<img loading="lazy">` になる**
- `og:image` も外部の URL は元のまま。Gyazo は `/max_size/2000`
- `grass.soui.dev/v1/g/demo.svg` の応答は `cache-control: public, max-age=900`。**サムネが遅れる要因は配信元の `max-age` だけ**
  (Cosense の Service Worker は上のとおり network-first)

### UserScript のダイアログと共有 SVG の `<img>` (2026-09-15 実測)

ログインしていない Chrome で公開プロジェクト `/cosense-grass/` を開き、ページから実行した (「草を見る」、Issue #73)。

- **素の `<dialog>` は、どのプロジェクトテーマでも背景 `rgb(255, 255, 255)`・文字 `rgb(0, 0, 0)`。**
  `html` の `data-project-theme` を `default-light` / `default-dark` / `default-minimal` / `paper-dark` / `hacker1` / `hacker2` に
  切り替えて測った。body の背景はテーマで変わる (`default-dark` は `rgb(32, 34, 40)`、`hacker2` は `rgb(6, 40, 37)`) が、ダイアログは変わらない。
  `max-width` は `calc(100% - 34px)`。開いたプロジェクトの属性は `data-project-theme="default-minimal"` だった
- Service Worker の制御下のページで、`https://grass.soui.dev/v1/g/demo.svg` は `<img>` で読め、`naturalWidth` × `naturalHeight` は 775 × 200。
  存在しない publicId (`000…0`) は `error` になる
- `navigator.clipboard.writeText` は関数として存在する

---

### プロジェクト名の文字種 (2026-09-17)

プロジェクト作成時に Cosense が出すバリデーションのメッセージ:

> Name can contain only alphabets, numbers and hyphens. It must start and end with alphabet or number

つまり URL の `/{project}/` に出る識別子に使えるのは**半角の英字・数字・ハイフンだけ**で、
**先頭と末尾は英字か数字** (ハイフンで始まらず、ハイフンで終わらない)。**アンダースコアは使えない。**

```
1 文字        ^[A-Za-z0-9]$
2 文字以上    ^[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9]$
```

- **長さの上限は確かめていない。** 受け取る側では別に上限を決める
- **表示名 (プロジェクト設定の「名前」) とは別物。** 表示名には日本語も入る。
  UserScript が `cosense.Project.name` から読むのは URL の識別子の方 (`src/userscript/sensor.ts` は
  この値で `/api/code/{project}/...` を組み立てている)
- `ph` の材料 (`SHA-256(uid + ":" + プロジェクト名)`) としては文字種を問わない。
  **この事実が要るのは、草の画像にプロジェクト名を描く案 (Issue #119) で受け取った文字列を検証するとき**

**本体のバンドルにある名前の検証** (2026-09-23、`https://scrapbox.io/assets/chunks/chunk-*.js` の
`combineValidators` を読んだ。チャンク名はビルドごとに変わる)。上のメッセージはここから出ている。

| 検証 | メッセージ |
|---|---|
| 2 文字以上 | `Name is too short` |
| **48 文字以下** | `Name is too long` |
| `/^[a-z0-9][a-z0-9-]*[a-z0-9]$/i` | `Name can contain only alphabets, numbers and hyphens. ...` |
| 予約語 (`api` `assets` `login` `settings` `user` `users` など) でない | `the name is reserved for system` |

- 上限は **48 文字**と読めた (上の「長さの上限は確かめていない」を補う)。受け取る側の上限 64 はこれより長いので、実在する名前はすべて通る
- **プロジェクトを作る画面と、ページ内の `[/project]` リンクの判定がこの検証を呼んでいる**のは確かめた
- **ユーザー名にも同じ検証が使われているかは確かめられていない。** ユーザー名を変える画面 (`/settings/profile`、
  `/setup-profile`) の検証は静的に読めるバンドルに見当たらず、サーバ側で見ている可能性がある。
  草の画像にユーザー名を描く (Issue #134) ときは、**分かるまでプロジェクト名と同じ形に倒し**、外れた名前は描かない

**ユーザー名は英数字に収まらない** (2026-09-29、Issue #195。あるプロジェクトの `/api/projects/{project}` の
`users[].name` を数えた。`scrapbox.User.name` と同じ値)。

- メンバー 63 人のうち **48 人がプロジェクト名の形 (英数字とハイフン) を通らない**
- 使われていた文字は漢字・ひらがな・カタカナ・ASCII の空白 (U+0020)・全角空白 (U+3000)・`_`
- 最長は 16 文字
- **ユーザー名にはプロジェクト名の検証が使われていない**と言ってよい (上の「確かめられていない」への答え)。
  草の画像には、表示を壊す文字だけを拒む形で描く (`isValidUserName`、ADR-0007 決定 2 の 2026-09-29 の改訂)

## 4. REST API

型の一次情報は公式 org の [scrapbox-jp/types](https://github.com/scrapbox-jp/types)
(npm / JSR の `@cosense/types`)。ただし実 API に少し遅れている。

### `/api/users/me`

`id` / `name` / `displayName` / `photo` / `email` / `provider` / `created` / `updated` / `csrfToken` /
`config.{userScript, emacsBinding}`。未ログインは `{isGuest: true, csrfToken}` だけ。

型定義にない `uiLanguage` も実際には返る。

### `/api/pages/:project`

- `limit` の上限は **1000。超えてもエラーにならず黙ってクランプされる**
- `sort` は `updated` / `created` / `accessed` / `linked` / `views` / `title` / `updatedbyMe`
- `skip` は大きいと遅くなる
- 型定義にない **`users: [{id}]` (そのページの編集者一覧) が実際に返る**
- `commitId` / `snapshotCreated` / `pageRank` は返らない

### `/api/pages/:project/:title`

- **`created` / `updated` は秒。** ミリ秒が必要なら 1000 倍する
- `lines[]` の各要素に `userId` / `created` / `updated` がある
- **2026-12-22 に、版なしのこのパスは全プロジェクトで 404 `{"name":"NotFoundError","message":"Page not found."}` を返すようになっていた** (#275)。
  未認証で 3 つの公開プロジェクトを確かめた。止まったのは 2026-12-18 頃。**ページの JSON は `/api/pages/v2/:project/:title` で読む。**
  `/text`・`/icon`・一覧 (`/api/pages/:project`) は変わらず 200
- `/api/pages/v2/:project/:title` は `relatedPages` を含まない。`id`・`commitId`・`persistent`・`image`・`descriptions`・`lines` は版なしと同じ形で返る (2026-12-22)

#### `/api/pages/:project/:title/icon` (2026-10-07、Issue #208)

- **302 でそのページの `image` へ転送する。** Gyazo の画像は `/max_size/400` になる。画像の無いページは 404
- `[user.icon]` の記法が表示するのと同じもの。公開プロジェクトなら未認証で引ける。**非公開プロジェクトは未認証では引けない** (2026-10-08 に実測。下の記述)

**非公開プロジェクトのアイコン (2026-10-08、Issue #234)**

自分のユーザー名のページで、自分が入っている非公開プロジェクト 6 件について確かめた。

- **未認証の `/api/pages/<project>/<user>/icon` は 6 件とも 401。** Worker が引くとアイコンが取れず、図は名前だけになる
- **ログイン中の REST (`/api/pages/<project>/<user>`、cosense CLI の `readPage` と同じもの) の `image` は、6 件とも `https://gyazo.com/<32 桁の小文字 hex>/raw`。** Cosense のファイル (`scrapbox.io/files/…`) と外部 URL は 0 件
- **その Gyazo は未認証で取れる。** `/raw` を `/max_size/64` に替えて引くと、302 で `https://i.gyazo.com/thumb_dpr/64/<id>-jpg.jpg` に転送され、辿ると 200 `image/jpeg` 2,416 バイト。
  **非公開プロジェクトのアイコンでも、Gyazo は ID さえ分かれば取れる** (Gyazo の URL は知っていれば誰でも開ける)
- 実機の確認: ローカルの Worker (workerd) から本物のネットワークで、非公開プロジェクトの図に `l` / `u` だけを付けるとアイコン無し、
  実在の Gyazo の ID を `i=` で足すと `image/jpeg` が埋め込まれた。形の外れた `i=` (`../../etc/passwd`) ではアイコン無し。公開プロジェクトの図は `i=` 無しでも PNG が埋め込まれた (従来の経路)
- **確かめていないこと**: 非公開プロジェクトの Cosense のファイル (`scrapbox.io/files/…`) のアイコンが未認証で取れるか。該当する `image` が手元に無かった (ADR-0028 は Gyazo だけを渡す)

#### `/api/pages/v2/:project/:title` の `user` は作成者 (2026-09-26 実測、Issue #150)

- **`user: {id}` は作成者、`lastUpdateUser: {id}` は最終更新者。** 2 人以上が編集した直近 25 日以内のページ 25 件
  (非公開の personal プロジェクト 1 つ) で、**`user.id` は 25 件とも最初のコミット (`/api/commits` の `created` が最小のもの) の `userId` と一致した。**
  うち 13 件は `lastUpdateUser` と別人だった。最初のコミットは 25 件ともタイトルを含む
- **`created` は最初のコミットの時刻** (25 件とも差が 5 秒以内)
- ほかに `users` (編集者の一覧)、`persistent`、`links` (リンク先のタイトルの配列)、`linesCount` などが返る
- まだ保存していないページでも 200 を返す (§2 の 2026-09-26 の実測)。`user` は問い合わせた本人になる

### `/api/commits/:project/:pageId`

`{commits: [{id, parentId, pageId, userId, created, changes, kind}]}`。`created` は秒。

`changes` の型は `InsertChange` / `UpdateChange` / `DeleteChange` / `LinksChange` /
`ProjectLinksChange` / `IconsChange` / `DescriptionsChange` / `ImageChange` / `FilesChange` /
`HelpFeelsChange` / `InfoboxDefinitionChange` / `TitleChange` / `LinesCountChange` /
`CharsCountChange` / `PinChange`。

**2つの重大な制約がある。**

1. **メンバーでないと 403** (`NotMemberError`)。公開プロジェクトでも同じ。未ログインは 401
2. **最終更新から約 30 日で消える。** personal プランの実測値:

   | 最終更新からの経過 | commit 数 |
   |---|---|
   | 12 時間 | 7 |
   | 6 日 | 212 |
   | 2 週 | 23 |
   | 3 週 | 11 |
   | 23 日 | 34 |
   | **32 日** | **0** |
   | 1 ヶ月超 (8 ページ) | すべて 0 |

   プラン依存かは未確認 (personal プランでのみ実測)。

したがって**長期の活動履歴を commits から復元することはできない**。

代替は `lines[].userId` と `lines[].created` による近似だが、削除・上書きされた行の履歴は失われるので
常に過小評価になる。

### ページリネーム時のリンク一括更新

- API は `POST /api/pages/:project/replace/links`、body は `{from, to}`、`X-CSRF-TOKEN` 必須
- **被リンクページに生成される commit が誰に帰属するかは未確認。** API の認証形態からは
  リネーム実行者になる可能性が高いが、帰属を明記した一次情報は見つからなかった
- 対策は `changes` の型で判別する方が確実。`LinksChange` / `IconsChange` / `TitleChange` だけの
  commit を活動から除外する

### レート制限

文書化された記述は見つからなかった。`help-jp/API` にも記載なし。数十リクエストを短時間に投げても
429 は出なかったが、無いことの証明ではない。内部 API なので控えめな並列度とバックオフで扱う。

### 書き込み REST (公式)

`@helpfeel/cosense-cli` が使っている。ブラウザ UI は使っていないエージェント専用ルート。

```
POST {origin}/api/pages/v2/{project}/page-edit-for-ai/preview
  body: { pageId?, changes }   → { previewId, expireAt, pagePreview }   // 5分で expire
POST {origin}/api/pages/v2/{project}/page-edit-for-ai/submit
  body: { previewId }          → { commitId, title, ... }               // previewId は1回限り
```

認証ヘッダは `x-personal-access-token` か `x-service-account-access-key`。
**`Authorization: Bearer` ではない。**
Personal Access Token は全ユーザーが `https://scrapbox.io/settings/personal-access-tokens` で発行でき、
スコープの概念はない (そのユーザーが見られる範囲すべて)。

エラー: 400 別プロジェクト / 401 未認証 / 403 権限不足 / 404 preview 不在・期限切れ・消費済み /
409 `NotFastForward` か `DuplicateTitle` / 422 ops 不正。

#### ops は 1 リクエスト 30KB 前後に割る (2026-09-15 実測)

100KB のバンドルを 1 回で送ると **`400 Bad Request: request entity too large`**
(`insertBefore` 1 件 + `delete` 2,207 件、JSON で 198KB)。**30KB 程度に割ると通る** —
挿入 4 回 + 削除 5 回で 2,208 行のページを全面差し替えできた。通った最大は 31KB で、上限そのものは公表されていない。

- **先に新しい内容を `_end` へ挿入し、後で古い行を消す。** 分割すると commit も分かれるので、
  逆順だと途中でページが空になる (import している側に空のスクリプトが配られうる)
- **消す行は挿入より前に確定する** (2026-09-15 追記、Issue #105)。挿入の後にページを読み直して
  「コード行を全部消す」とすると、**入れたばかりの新しい行まで消える**。実際に `dev` を 40 秒空にした。
  途中で止まって再開するときも同じで、**再開時のページからは決め直せない** (挿入済みの行が混ざっている)。
  `scripts/paste-distribution.ts` は消す行を状態ファイルに持ち越すことでこれを防いでいる
- `503 Service Unavailable` が混ざる。**preview からやり直す** (`previewId` は 1 回限り)
- `insertBefore` の `text` は改行で複数行になるので、挿入は行数ではなくバイト数で割る
- **2 本のコピーが並んだ状態から片方を消す間は、配信物が JS として壊れる** (2026-09-15)。
  途中まで消えたコピーは構文として閉じていない。バンドルは `*/` を 36 個含むので、
  ブロックコメントで囲って無効化する回避も効かない。~~要求回数を最小にして通すしかない~~
  **2026-09-27 に、別名のコード記法 (`code:script.next.js`) に入れてから見出しを付け替える形にした** (Issue #166)。
  配られるのは同名のコード記法の連結 (§2) なので、別名のあいだは配られず、見出し 2 行の `replace` は 1 commit で済む
- **`replace` op は 1 行だけ** (CLI の説明。改行を含む text は 422)。見出しの付け替えに使う
- 一時的な失敗 (503・HTML のエラーページ) は **1 分以上続くことがある** (2026-09-27、#176・#179 を貼ったとき。2〜32 秒おきの 5 回、合計 62 秒でも切り替えが通らず、再実行で通った)
- **preview はページが大きいほど遅い** (2026-09-27 実測、Issue #180)。submit しない dry-run で、`_end` に 1 行足す ops (49 バイト) を当てた:

  | ページ | 行 / 文字 | commit 数 | preview の時間 (4 回) |
  |---|---|---|---|
  | `/cosense-grass/cosense-grass` | 17 / 0.5KB | 14 | 0.5〜0.8 秒 |
  | `/shinyaoguri` の UserScript のページ | 852 / 26.0KB | 2 | 1.3〜1.8 秒 |
  | 同 | 995 / 26.6KB | 0 | 1.9〜3.9 秒 |
  | `/cosense-grass/v1` | 2,509 / 82.7KB | 32 | 4.5〜22.6 秒 |
  | `/cosense-grass/dev` | 3,080 / 103.5KB | 243 | 4.3〜24.6 秒 |

  線形より速く伸び、ばらつきも大きい。**履歴 (commit 数) と ops の大きさは効いていない** (17 行のページに 22KB を足す preview も 0.5〜1.0 秒)。
  行数と文字数のどちらが効くかは分けて測れていない。**貼っている途中は新旧 2 本ぶん (約 6,000 行・200KB) になるので、503 はそこに集中する**
  (失敗は最後の挿入・切り替え・最初の削除でだけ起きた)。`scripts/paste-distribution.ts` は待ちを 2〜60 秒で 8 回 (合計約 4 分) にしている

`/api/code/{project}/{page}/{filename}` は拡張子から MIME を決めるので、`.json` なら
`application/json` で返る。公開プロジェクトなら未認証で読める。

**配信される script.js には末尾の改行が無い** (2026-09-15 実測、Issue #105)。Cosense はページを
行の配列で持つため。手元のバンドル (esbuild の出力は改行で終わる) とバイト単位で比べるときは、
**末尾の改行 1 つを落としてから**比べる。落とさないと、どれだけ正しく貼っても永久に「違う」になる。

### 同一オリジンの WebSocket で commit を送る経路 (2026-10-07、本体のバンドルから読んだ。commit は送っていない、Issue #208)

UserScript から**開いていないページ**へ書く経路を探した。§1 の 2026-10-07 の実測のとおり、`wss://scrapbox.io` の WebSocket は CSP を通る。

**本体の接続。**

- `io(location.origin, { reconnectionDelay: 5000, transports: ["websocket"] })`。**トークンは付けない** (認証は Cookie だけ。CSRF トークンも送っていない)。Engine.IO は v4 (`EIO=4`)
- ページの保存は `commit` イベントの ack で、タイムアウトは 90 秒 (**2026-10-07 当時は socket.io-request の包み。下の 2026-11-28 の改訂**)
- commit の形は `{kind: "page", parentId, changes, cursor: null, pageId, userId, projectId, freeze: true}`。
  `parentId` は直前の commit の id で、`pageId` / `userId` / `projectId` と行の id は REST で引ける
- **ページのメタデータ (`links` / `image` / `descriptions` / `linesCount` / `charsCount`) はクライアントが計算して `changes` に入れる** (本体の `Sync.setMetadata`)。
  サーバが計算し直すかは確かめていない
- 親が古いと `NotFastForwardError` が返る
- `scrapbox.Page.insertLine` / `updateLine` は **Layout が `page` 以外だと何もしない** (§2 のゲッターと同じ判定)
- 「リアルタイムの共同編集を無効にする」(`disableRealtimeCollaboration`) を選んだプロジェクトは、`POST /api/commits-without-realtime-collaboration/:project/:pageId` で保存する。CSRF トークンが要るかは確かめていない

**ほかの接続からの commit の届き方。** 別の接続 (別のタブや端末) からの commit は、開いているタブに `lines:changed` の `by: "remote"` で届く (§2)。
センサーは `edit` しか数えない (ADR-0006) ので、**UserScript が別の接続で書いた行は「書いた分」に数えられない。**

**ライブラリを使うとバンドルが大きくなる。** 今のビルドと同じ設定 (esbuild 0.28.2、`iife`・`browser`・`es2023`、minify なし) で足した分を測った。

| | バイト | 行 |
|---|---|---|
| 2026-10-06 の `dist/userscript.js` | 115,745 | 3,124 |
| socket.io-client 4.8.4 を足した分 | +116,459 | +3,619 |
| @cosense/std 0.31.0 の `patch` を足した分 | +181,164 | +5,357 |

配布ページへの貼り付けはページが大きいほど遅く、503 が増える (上の「ops は 1 リクエスト 30KB 前後に割る」、Issue #180)。

**2026-10-07、#213 の版を配布ページ `dev` に貼り、作者が自分のプロジェクトで確かめた。** `room:join` を送らずに送った commit が受理され、
プロフィールページにカードの図の行が貼られた。開き直しても二重に貼らず、消すと次に開いたときに貼り直し、センサーは書いた分に数えなかった。

**2026-11-28 の改訂 — 包みが外れ、socket.io 本来の ack になった** (#241)。

**送り方が変わった。** 2026-10-07 に合わせた形で送ると、**サーバは ack を返さずに接続を切る。**

| | CONNECT | commit |
|---|---|---|
| 2026-10-07 | `40` | `42<ack>["socket.io-request",{"method":"commit","data":<commit>}]` |
| 2026-11-28 | `40{"protocolVersion":2}` | `42<ack>["commit",<commit>]` |

- **症状は「切られる」。** 名前空間への参加 (`40` の応答) までは成功し、commit を送った後に閉じる。
  当方の実装では `{kind: "failed", reason: "closed"}` になり、ログは `…に貼れませんでした (closed)` だけが出る。
  **エラーの名前は返らない**ので、サーバがペイロードを断ったのかどうかはログから区別できない
- `@cosense/std` は 2026-11-01 の `fix(websocket): migrate commit/room:join to native socket.io acks` (b34632bc) で同じ形に移していて、
  コードのコメントに `Cosense now uses socket.io's native acknowledgement mechanism instead of the "socket.io-request" wrapper protocol` と書いてある
- **本体のバンドルを 2026-11-28 に読み直して確かめたこと** (`https://scrapbox.io/assets/index.js` → import している chunk。chunk の名前は配信のたびに変わる)
  - 包みの実体は `requestOverSocket`。`await socket.timeout(n).emitWithAck(event, data)` で、`"error" in res` ならエラー、そうでなければ `res.data`。
    **イベント名はメソッド名そのもの** (`commit` / `room:join`)。`socket.io-request` という文字列はバンドルに 1 つも無い
  - 接続は `io(location.origin, {reconnectionDelay: 5000, transports: ["websocket"], auth: {protocolVersion: 2}})`。
    **`auth` が CONNECT のペイロードになる**ので、素のフレームは `40{"protocolVersion":2}`
  - commit の検証は `kind:"page"` / `parentId` / `changes` (配列) / `pageId` / `userId` / `projectId` の 6 つで、
    `freeze: true` は送る直前に足される。**形は 2026-10-07 と同じ**。id の形は `/^[a-f\d]{24,32}$/`
  - `_insert` は `"_end"` か行の id で、`lines: {id, text}`。**改行を含むテキストは弾かれる。形は同じ**
  - メタデータは変わったものだけを `links` → `projectLinks` → `icons` → `image` → `descriptions` → `files` → `helpfeels` →
    `infoboxDefinition` → `linesCount` → `charsCount` の順で足す。**順序も同じ**
  - **アプリケーションレベルの拒否は ack でエラーを返す** (`DuplicateTitleError` / `NotFastForwardError` / `ReloginRequiredError` を名前で分岐している)。
    つまり**切断はプロトコル段の食い違い**を意味する
  - **本体は `commit` の前に `room:join` を ack つきで送っている** (`{pageId, projectId, projectUpdatesStream}`、timeout 5 秒)。
    ただし `@cosense/std` の `push.ts` は今も送らず、2026-10-07 には送らずに受理された。**サーバが必須としているかは読めなかった**ので、まだ送らない
- **変わっていないもの**: 接続先と `EIO=4` とパス、Cookie だけの認証 (`auth` に入るのは `protocolVersion` だけでトークンは無い)、
  ack の中身 (`{data:{commitId}}` / `{error:{name}}`)、`room:join` を送らないこと、commit の形と `changes` の形、ping/pong
- **未認証のハンドシェイクの実測** (2026-11-28): `0{"sid":…,"upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}` →
  `40` を送ると `44{"message":"You are not logged in yet."}` (CONNECT_ERROR)。パスと EIO は変わっていない

**教訓。** 本体のプロトコルは公開の API ではないので (ADR-0025 の帰結)、**貼れなくなったときに原因が分かるログが要る。**
今の `closed` だけでは「プロトコルが変わった」と「ペイロードが悪い」を分けられなかった。

**直した形で受理を確かめた** (2026-11-28、Chrome、作者のプロジェクト `shinyaoguri`、配布ページ `dev-next4` の `build 2592cb83ad55`)。

- **`40{"protocolVersion":2}` → `42<ack>["commit",<commit>]` で ack が返り、2 つのページに行が貼られた。**
  `room:join` は**送っていない**ので、**サーバは `commit` の前の join を必須としていない**
- プロフィールページ (`_insert` が行の id、281 行) と、プロジェクト全員のページ (`_insert` が `"_end"`、タイトル + 空行の 2 行) の**両方**。
  **`_end` と `descriptions` の差分も受理された** (どちらもこれが初めての実機)
- **どちらの行にも同じ `i=` (Gyazo の画像 ID) が付いた。** 全員のページには画像が無いので、手がかりが自分のプロフィールページから来ていることが確かめられた (ADR-0029 決定 4)
- **全員のページの commit はちょうど 1 つ。** 二重には貼られなかった
- **消した行は貼り直された。** 切り分けのためにプロフィールページの行を消してあったので、同じ読み込みで貼り直された (ADR-0025 決定 4)

**まだ確かめていない**: 2 回目の読み込みで何もしないこと、`cosense-grass` のページが無いプロジェクトに書き込まないこと、
ほかのメンバーの行があるページに自分の行を貼ること、センサーが「書いた分」に数えないこと。

**未確認。** サーバがメタデータを計算し直すか、`disableRealtimeCollaboration` のプロジェクト、Chrome 以外 (§7)。

---

## 5. Cloudflare 側の制約

### D1

基準日 2026-04-21 ([D1 Limits](https://developers.cloudflare.com/d1/platform/limits/))。

| 項目 | Free | Paid |
|---|---|---|
| DB サイズ | 500 MB | 10 GB |
| Worker 1 回あたりのクエリ数 | **50** | 1000 |
| 1 クエリのバインドパラメータ数 | **100** | 100 |
| 日次 rows read | 5,000,000 | — |
| 日次 rows written | **100,000** | — |
| SQL ステートメント長 | 100 KB | 100 KB |
| クエリ実行時間 | 30 秒 (batch 全体に適用) | 同 |

**2026-09-01 から Free プランの日次 row read / write 上限が実際に強制される。**
超えると UTC 0 時までクエリがエラーを返す
([changelog](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/))。

`db.batch()` のステートメント数上限は公式に数値がない。実効の縛りは「1 invocation のクエリ数」と
「30 秒が batch 全体に適用される」こと。

rows read は**スキャンした行数**でカウントされる。返した行数ではない。

### SQLite の構文 (指示書のコードのままでは通らない点)

- `INSERT ... SELECT ... ON CONFLICT` は `ON` がJOIN の ON 節と曖昧になるため、
  [公式が `WHERE true` を常に入れることを指示している](https://www.sqlite.org/lang_upsert.html)
- `DO UPDATE SET x = max(x, excluded.x)` の裸のカラム名は既存行の値を指すので意味は合うが、
  テーブル名で修飾する方が安全。**1引数の `max(x)` は集約関数になりエラー**になる
  (2引数以上はスカラー関数)
- `ON CONFLICT` の conflict target は省略できる (SQLite 3.35.0 以降) が、明示した方が安全。
  D1 の SQLite バージョンは公式に明記がない
- **`DELETE ... RETURNING` は `db.batch()` の中でも行を返す** (2026-09-14、ローカルの workerd と `wrangler dev` で確認、Issue #61)。
  `results[i].results` に消した行が入る。`INSERT ... SELECT ... WHERE ... ON CONFLICT (...) DO NOTHING` も同じ batch で通る。
  **本番の D1 では、callback ができて最初に登録するときに確かめる**
- `WITHOUT ROWID` は PRIMARY KEY 必須、PK の全カラムが暗黙に NOT NULL。
  向くのは**行が小さいとき** (目安はページサイズの 1/20、4KiB ページなら約 200 バイト)。
  それを超えると中間ノードのファンアウトが落ちて逆に遅くなる

### Workers

- URL 上限 **16 KB**。リクエストヘッダ総量 128 KB
- Worker のレスポンスは**既定ではエッジキャッシュされない**。
  [Workers Cache](https://developers.cloudflare.com/workers/cache/) を有効化すると
  `Cache-Control` が RFC 9111 どおり尊重され、ヒット時は Worker を実行せずに返る
- Worker が 304 を返すと `Cf-Cache-Status: REVALIDATED`
- Cron Triggers の最小間隔は 1 分、UTC 実行、変更の反映に最大 15 分。
  アカウントあたり Free 5 / Paid 250
- バンドル時に別ファイルを文字列として取り込むなら拡張子を `.txt` にする。
  `.js` は JS モジュールとして解釈される
  ([Wrangler Bundling](https://developers.cloudflare.com/workers/wrangler/bundling/))

### テスト

`@cloudflare/vitest-pool-workers` は **2026-08-19 に `@cloudflare/vitest-plugin` へ改名された**。
`defineWorkersConfig` は削除され、`cloudflareTest()` という Vite プラグインになった。Vitest 4.1 以降が必要。

```
npx @cloudflare/codemods vitest:pool-workers-to-vitest-plugin
```

D1 マイグレーションは `readD1Migrations()` (Node 側、プラグイン設定内) と
`applyD1Migrations()` (`cloudflare:test` から import、setup ファイル内) で適用する。
公式の動く例: [workers-sdk の d1 fixture](https://github.com/cloudflare/workers-sdk/tree/main/fixtures/vitest-plugin-examples/d1)

### OKLCH → sRGB

`culori` は Workers 公式サポートの記述がない。使うなら tree-shakable な `culori/fn` エントリに限る。
軽量な代替は `@texel/color` (OKLCH → sRGB だけなら約 3.5 KB)。

ただし OKLCH → OKLab → linear sRGB → sRGB は CSS Color 4 の固定行列と立方根だけで 30 行程度なので、
**依存ゼロの自前実装が最も軽い**。ガモット外は彩度を二分探索で詰める。

---

### WebCrypto の ECDSA (署名の形式が最重要)

Workers の対応アルゴリズムは `RSASSA-PKCS1-v1.5` / `RSA-PSS` / `ECDSA` / `Ed25519` /
`NODE-ED25519`。ECDSA の対応カーブは workerd の実装で P-256 / P-384 / P-521 のみ
(secp256k1 は非対応)。

**ブラウザの `sign` と Workers の `verify` はどちらも r‖s 形式** (IEEE P1363)。
P-256 なら 64 バイト固定で、各 32 バイトのビッグエンディアン。DER 変換は不要。

**DER を渡すと例外ではなく静かに `false` が返る。** workerd が内部で長さをチェックし、
合わなければ空の署名として扱うため。

```cpp
if (signature.size() != rsSize * 2) {
  // The signature is the wrong size. Return an empty signature, which will be judged invalid.
  return jsg::JsArrayBuffer::create(js, 0);
}
```

「鍵が違うのか署名が壊れているのか」が区別できない最悪のモードなので、**検証前に自分で
64 バイトを確認して別のエラーにする**。

公開鍵のインポートは `importKey("raw", 65 バイトの非圧縮 SEC1, {name:"ECDSA",
namedCurve:"P-256"}, ["verify"])`。`raw` 経由は**公開鍵のみで、許可 usage は `verify` のみ**。
`algorithm.namedCurve` と鍵データの曲線が一致しないと `DOMDataError`。

Ed25519 はブラウザ普及率 88% (caniuse, 2026-09-12)。Chrome 137+ / Firefox 129+ / Safari 17.0+
で実装済みだが、約 12% が未対応なので公開提供の唯一の方式にはしない。
なお Ed25519 の `verify` は署名長が 64 バイト以外なら**例外を投げる** (ECDSA と挙動が違う)。

`extractable: false` の `CryptoKey` を IndexedDB に保存できることは Web Cryptography API
Level 2 に根拠がある。「any existing or future web storage mechanisms that support storing
serializable objects can be used to store CryptoKey objects」「It is expected that most authors
will make use of the Indexed Database API」。ただし Firefox に読み出し失敗の報告
([bug 1348279](https://bugzilla.mozilla.org/show_bug.cgi?id=1348279)) があり、
プライベートブラウジングや storage eviction 下の挙動は未検証。

**2026-09-14 に本番で往復が成立した (Chrome、#36)。** Cosense のページで動く UserScript が `generateKey` (`extractable: false`) で
鍵を作り、`CryptoKey` のまま IndexedDB に保存した。6 分後と 8 分後に IndexedDB を開き直して読み出し、`sign` した r‖s の 64 バイトを、
workerd が `importKey("raw", 65 バイト, ..., ["verify"])` した公開鍵で `verify` して通った。
- 公開鍵は `exportKey("raw")` で 65 バイト (先頭 0x04) が取れた。`extractable: false` でも公開鍵は書き出せる
- ページの再読み込みを挟んだかは記録していない
- Firefox では確かめていない

### Rate Limiting と DoS 対策 (Free 枠)

**Workers の Rate Limiting binding は 2025-09-19 に GA。**

```jsonc
{ "ratelimits": [ { "name": "MY_LIMITER", "namespace_id": "1001",
    "simple": { "limit": 100, "period": 60 } } ] }
```

`period` は **10 か 60 のみ**。カウンタは Cloudflare のロケーション単位で、公式が
「permissive, eventually consistent, and intentionally designed to not be used as an accurate
accounting system」と明言している。**キーに IP を使うのは公式が非推奨。**

**Free プランで使えるかは公式に明記がない。** plan gate の記述が見つからず、課金項目もないので
使える見込みが高いが、確証はない。実機検証が必要。

**WAF の rate limiting rules は Free で 1 ルール。** characteristics は IP のみ、period は 10 秒のみ、
mitigation timeout も 10 秒のみ、式に使えるのは Path と Verified Bot のみ。
counting expression は使えない。

**`workers.dev` では zone の WAF が効かない。** WAF は zone 単位の設定で、`workers.dev` は
自分の zone ではないため構造上適用されない (明文は見つからず、推定)。独自ドメインが必要。

**Bot Fight Mode は画像ビーコンを壊す。** 「computationally expensive challenges」は JS 実行を
要求するので `<img src>` では完了できない。WAF custom rules でバイパスもできない。OFF にする。

**`is_timed_hmac_valid_v0()`** (WAF 側で署名付き URL を検証する関数) は Pro 以上。Free では使えない。

**Workers Free は日次 10 万リクエスト。** 超過時の挙動は route 設定で選べる。
fail open は「Worker が設定されていないかのように振る舞う」、fail closed は 1027 エラーページ。
**セキュリティ上は fail closed を選ぶ。**

WAF でブロックされたリクエストは Workers に到達しないので日次枠を消費しない。
一方 binding 方式は Worker 内で動くので必ず消費する。役割が違う。

### rows written の定義 (書き込み予算に直結)

公式の定義は「Write operations include `INSERT`, `UPDATE`, and `DELETE`」。

**インデックス分は別にカウントされる。** 「Indexes will add an additional written row when writes
include the indexed column, as there are two rows written: one to the table itself, and one to
the index.」つまり**インデックス列を更新する UPSERT は 1 行で 2 rows written 以上**になる。
10 万行/日は実質 5 万更新/日になりうるので、インデックスを絞ることが予算の節約に直結する。

**no-op な UPDATE がカウントされるかは公式に記述がない。**
`ON CONFLICT DO UPDATE SET x = ? WHERE ? > x` で条件が偽のときの課金挙動は不明。
`meta.rows_written` / `meta.changes` / `meta.changed_db` がクエリ単位で取れるので、
実機で確認できる。**課金上の真実は meta ではなく翌日のアカウント集計値なので両方突き合わせる。**

上限到達時のエラーは `D1_ERROR` 系で、メッセージは
「Your account has exceeded D1's free tier daily row write limit.」**数値コードはない。**
メッセージの部分一致で分岐するのは脆いので、**エラー種別に依存せず「書き込みが throw したら
degrade」**にする。

### 認証とデプロイ (2026-09-12 調査)

複数の Cloudflare アカウントを持っていて、ログイン中のものとは別のアカウントを使う前提で調べた。

**認証情報の優先順位は公式が明記している。** 高い順に、`CLOUDFLARE_API_TOKEN` 環境変数、
`--profile` フラグ、直近の activate 済み祖先ディレクトリ、既定プロファイル。
**環境変数はすべての認証プロファイルを上書きする。**

**認証プロファイルが 2026-07-02 のリリースで追加された。** `wrangler auth create` /
`activate` / `deactivate` / `list` / `delete`。ディレクトリに束縛できる。
**ただし 4.131.1 時点でこれらはすべて `[experimental]` と表示される** (実測)。
プロファイルはローカルの利便機能で、CI には適用されない。

`wrangler login` の認証情報の置き場は、公式が `~/.config/.wrangler/config/default.toml` と
書いているが、**macOS の実体は `~/Library/Preferences/.wrangler/config/default.toml`** (実測、mode 600)。
中身は `oauth_token` / `refresh_token` / `expiration_time` / `scopes` の TOML。

**`wrangler` CLI は `.env` から `CLOUDFLARE_API_TOKEN` などを読む。** 公式が「セッション間で値が
永続するので推奨」とまで書いている。ただし**同じ `.env` はローカル開発時に Worker の `env` にも
ロードされる** (`.dev.vars` も `secrets.required` も無い場合)。秘密値は `.dev.vars` に置いて
`.env` は使わないのが安全。

**アカウントの取り違えは公式リポジトリでも未解決の議題。** 非対話で複数アカウントに属している
ときにリストの先頭を黙って選ぶ挙動が workers-sdk の issue #9001 で提起され、open のまま。
`wrangler.jsonc` の `account_id` か `CLOUDFLARE_ACCOUNT_ID` を**必ず明示する**。
両者の相互の優先順位は公式に明記がない。

**API トークンの「Edit Cloudflare Workers」テンプレートに D1 は含まれない。** 公式の一覧は
Workers Routes Write / Workers Scripts Write / Workers KV Storage Write / Workers Tail Read /
Workers R2 Storage Write / Account Settings Read / User Details Read / User Memberships Read の 8 つ。

**`wrangler d1 migrations apply --remote` には Account > D1 > Edit が必要。**
2025-05-02 の D1 リリースノートで、HTTP API 経由の書き込みに `D1:Edit` が要ると明記された
(それ以前は `D1:Read` だけで書けていた)。

**Cloudflare は GitHub Actions の OIDC によるトークンレス認証をサポートしていない。**
`wrangler-action` の要望 (#402) と workers-sdk の議論 (#11434、2025-11-26 起票) はどちらも
open のままで、Cloudflare 側の回答もロードマップもない。長命トークンを Secrets に置くしかない。

緩和策として公式にあるもの。**account-owned token** (ユーザーに紐づかない独立した権限セット)、
Account Resources で対象アカウントを限定、TTL (`expires_on`。既定では期限切れしない)、
Client IP Filtering (CIDR。ただし Verify Token エンドポイントには適用されない)。

**`wrangler d1` のフラグ省略時の既定はローカル** (実装をソースで確認)。
公式の D1 Local development ページは「`--local` なしならリモート」と書いているが**実装と逆**。
常に明示する。

`wrangler deploy --secrets-file <path>` でコードと secrets を 1 操作で投入できる。
1 version あたり 100 件まで。**ファイルに含まれない secret は前の version から引き継がれる。**
`secrets.required` を宣言していると、未設定の secret があると `deploy` が失敗して
どれが足りないかを列挙する。

**認証が不要なコマンドの範囲は公式に明言がない。** 公式に「ログイン不要」と書いた文は
見つからなかったので実測した (下記)。

### 段階 0 の実測 (2026-09-12、wrangler 4.131.1)

資格情報の置き場を見せない状態 (`HOME` を空のディレクトリに差し替えて実行) で測った。

| コマンド | 結果 |
|---|---|
| `wrangler types --check` | **通る。** 「Types at worker-configuration.d.ts are up to date.」 |
| `wrangler deploy --dry-run` | **通る。** バインディング一覧を出して終了する |
| `wrangler d1 migrations apply <db> --local` | **通る。** 「Resource location: local」と明示し、`--remote` の案内を出す |
| `vitest run` (Workers project 込み) | **通る。** 14 件すべて緑 |

**`wrangler types --check` は実在する。** バンドルされたコマンド定義に
「指定パスの型が最新かを再生成せずに検査する」とあり、`status: "stable"`。
生成物を追跡下に置いて CI で差分を見る運用が成立する。

**`wrangler dev --test-scheduled` の Cron 起動は `/__scheduled` を使う。**
ヘルプ文字列が案内するのもこれ。`/cdn-cgi/handler/scheduled` は miniflare 直の口
(legacy は `/cdn-cgi/mf/scheduled`)。

実測では**3 つの経路すべてで `scheduled` ハンドラが走った**
(`/__scheduled` / `/cdn-cgi/handler/scheduled` / `/cdn-cgi/local/scheduled`。
ハンドラ内に一時的なログを入れて、経路ごとに回数を数えて確認)。
ただし `wrangler` のソースを読むと `/cdn-cgi/local/` は R2 の public 用の名前空間で、
scheduled の口としては定義されていない。**文書化されている `/__scheduled` を使う。**
Worker のリクエストログに残るのも `/__scheduled` だけで、他の 2 つはログに出ない。

**テストストレージの分離の根拠が 1.1.8 で変わっている可能性がある。**
`WorkersPoolOptionsSchema` に `isolatedStorage` オプションが見当たらない (0.18 にはあった)。
「分離はテストファイル単位」という前提は **D1 を本格的に使う段階 3 の前に再確認する。**

**`applyD1Migrations` は文を含まない `.sql` を拒否する** (`D1_ERROR: SQL code did not contain a
statement`)。中身の無いプレースホルダのマイグレーションは置けないので、スキーマが決まるまでは
`migrations/` を空に保つ (`readD1Migrations` は `.sql` だけを拾うので、他のファイルは無害)。

**`secrets.required` は `deploy --dry-run` を壊さない。** 未設定でもバンドルの検証は通る。
ただしテスト中に「Missing required secrets」の警告が出る。**`vitest` の
`miniflare.bindings` にダミー値を置いても、この警告は消えない**
(警告は設定読み込み時のもの)。バインディング自体は効いていて、テスト内の
`env.WORKER_SECRET` はダミー値になる。

**`database_id` がプレースホルダでもローカルは動く。** miniflare はこの値をローカルの
識別子としてしか使わないので、D1 を作る前から Workers のテストとマイグレーションの
仕組みを組める。

**`cloudflare:workers` の型宣言がどこにも無い。** `cloudflare:test` の `env` と `SELF` は
JSDoc で非推奨と注記され、後継として `cloudflare:workers` からの import を案内しているが、
`wrangler types` の出力にも `@cloudflare/vitest-plugin` にもそのモジュール宣言が無い
(`cloudflare:email` / `cloudflare:pipelines` / `cloudflare:sockets` はある)。
**型が付く経路は現時点で `cloudflare:test` 側だけ。**

**`@types/node` の `latest` タグは 22 系を指す。** `npm i --save-dev @types/node` をそのまま
打つと 22 が入り、`engines.node: ">=24"` と食い違う。TypeScript の版ごとの dist-tag
(`ts6.0` など) は別に用意されている。**明示的に `^24` を指定する。**

**vitest は 5.0.0 が出ているが上げられない。** `@cloudflare/vitest-plugin@1.1.8` の peer が
`vitest: ^4.1.0` / `@vitest/runner: ^4.1.0` / `@vitest/snapshot: ^4.1.0`。
プラグインは `wrangler 4.131.1` を依存として固定しているので、wrangler も同じ版に合わせる。
輸出は `cloudflareTest` / `readD1Migrations` / `D1Migration` がルートから取れる。

### 初回デプロイの経路 (2026-09-13、wrangler 4.131.1 のソース)

**`--secrets-file` はまず JSON として読み、失敗したら dotenv として読む** (`parseBulkInputToObject`)。
dotenv は引用符を剥がし、値の中の ` #` 以降を注釈として捨てる。**一度しか決められない値は JSON で書く。**
`#`・引用符・`+/=` を混ぜたダミー値を Node の `JSON.stringify` で書き出し、化けずに往復することを確かめた。

**Worker が存在しない状態の deploy は、`secrets.required` の値が揃わないと例外になる**
(`addRequiredSecretsInheritBindings`)。

```
if (options.type === "deploy" && !options.workerExists) {
  throw new UserError(`The following required secrets have not been set: ...`)
```

2 回目以降は宣言した secret が `{ type: "inherit" }` バインディングになるので、
毎回 `--secrets-file` で渡しても害は無い。

**`workers_dev` の既定は `routes` の有無で変わる** (`getSubdomainValues`)。

```
const defaultWorkersDev = routes.length === 0;
const workers_dev = config_workers_dev ?? defaultWorkersDev;
```

`routes` を足した瞬間に workers.dev が既定で無効になる。独自ドメインへ移る前後で動作確認の場を
残したいなら明示する。

**`routes` が空なら、`wrangler deploy` はルートにもカスタムドメインにも触らない** (2026-09-14、wrangler 4.131.1 の
`triggersDeploy`)。ルートを反映する `publishRoutes` (`PUT .../routes`、既存を消して置き換える) と、カスタムドメインを反映する
`publishCustomDomains` (`.../domains/changeset?replace_state=true`) は、宣言に該当する要素があるときだけ呼ばれる。
**ダッシュボードで付けたカスタムドメインは、`routes` を書かない限り CI のデプロイで消えない。**

**`vars` はデプロイのたびに `wrangler.jsonc` の内容に置き換わる** (2026-09-14、wrangler 4.131.1)。`keep_vars` の既定は false で、
そのとき plain_text / json のバインディングは残されない。**`--secrets-file` を渡すと secret は残る** (`keepSecrets: keepVars || !!secretsFile`)。
`secrets.required` にあってファイルに無い secret は inherit になり、一度も入れていなければ API が拒否してデプロイが落ちる。
`.dev.vars` は `secrets.required` を宣言していても vars を上書きできる (`getVarsForDev`) ので、`PUBLIC_ORIGIN` をローカルで差し替えられる。
vitest も `.dev.vars` を読むが、`vitest.worker.config.ts` の `miniflare.bindings` が後から上書きする。
逆に 1 つでも `custom_domain` を宣言すると `replace_state=true` になり、宣言に無いカスタムドメインは外れる。

**バインディングを実アカウントと照合する検査は wrangler 側に無い。** 存在しない D1 の ID や、
プランで使えないバインディングの扱いは Cloudflare の API 側の判定で、ソースからは確かめられない。
`--dry-run` はアカウントを参照しない (`requireAuth` を通らない) ので、**`--dry-run` が通っても
本番デプロイが通る保証にならない。**

### D1 を作る経路とテスト (2026-09-14、wrangler 4.131.1・@cloudflare/vitest-plugin 1.1.8 のソース)

Issue #36 で D1 を使い始めるときに確かめた。【ソース】は実装を読んで確認、【実行】はローカルで動かして確認。

**`d1_databases` に `database_id` が無いと、`wrangler deploy` はデータベースを自動で作る**【ソース】。
`--x-provision` と `--x-auto-create` は hidden のフラグで既定が true。`database_name` があればその名前をアカウントから探して
再利用し、無ければその名前で作る。CI でもプロンプトは出ず、作った ID は設定ファイルに書き戻さない。
トークンの権限が足りない (403) と警告だけ出して飛ばす。**location hint は付かない。**

**今の CI の順序では初回で落ちる。** `d1 migrations apply <name> --remote` は、設定に ID が無ければ名前で API を引くが、
データベースが無いと「Couldn't find a D1 DB named ...」で失敗する【ソース】。マイグレーションはデプロイより前の段なので、
自動作成まで進まない。ADR-0014 決定 9 で「無ければ作る」段を前に置いた。

- **`wrangler d1 create` は冪等でない。** 同名があるとエラー 7502【ソース】。`--json` は無い。`--location` (weur / eeur / apac / oc / wnam / enam) はある
- **`wrangler d1 info <name>` は分析用の GraphQL (`d1AnalyticsAdaptiveGroups`) も叩く**【ソース】。有無の判定に使うと、
  トークンの権限次第でデータベースがあっても失敗しうる。`wrangler d1 list --json` はページングしながら一覧だけを取る
- **`database_id` が無くても `wrangler types --check` と `--dry-run` は通り、ローカルの D1 も動く**【実行・ソース】。
  ローカルは ID の代わりにバインディング名を使う。vitest も `wrangler d1 execute --local` も `wrangler dev` もこの状態で動いた

**テストの D1 はテストファイル単位で分かれ、同じファイルの中では共有される**【ソース】。vitest の `isolate` (既定 true) で
ファイルごとにランナーが作られ、そのたびに Miniflare が立つ。同じファイルのテスト同士は前のテストの中身を引き継ぐので、
テストごとに別の uid を使う。0.18 にあった `isolatedStorage` の設定は無くなっている (段階 0 の実測で気付いた点の答え)。

**マイグレーションは設定の関数形で読み、setupFiles で当てる**【実行】。

```ts
cloudflareTest(async () => ({
  wrangler: { configPath: "./wrangler.jsonc" },
  miniflare: { bindings: { TEST_MIGRATIONS: await readD1Migrations("migrations") } },
}))
// setupFiles: await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
```

`env` の型は `Cloudflare.Env` なので、テスト用のバインディングは `declare namespace Cloudflare { interface Env { ... } }` で足す。

**ローカルの D1 で通った構文**【実行】。`WHERE uid = ? AND (ph, day) IN (VALUES (?, ?), ...)` (行値の IN)、
`ON CONFLICT (...) DO UPDATE SET r = max(daily.w + daily.r, excluded.w + excluded.r) - max(daily.w, excluded.w)`
(右辺の `daily.*` は更新前の値)、BLOB 同士の等値比較による条件つき UPDATE。条件に合わない UPDATE と
`ON CONFLICT DO NOTHING` の衝突は `meta.changes` が 0 になる。

**本番の D1 でも、行値の IN を含む読みの batch と、graphs の INSERT・daybits の INSERT・daily の UPSERT を含む書きの batch が通った**
(2026-09-14、#36 の記録の疎通確認で幅 17 が返った)。条件つき UPDATE の衝突 (`meta.changes` が 0) は本番では起こしていない。

**`.claude/settings.json` の deny は `wrangler d1 migrations apply` を `--local` でも止める**。ローカルでスキーマを当てるときは
`wrangler d1 execute cosense-grass --local --file migrations/0001_init.sql` を使った。

### Workers Logs の invocation logs と保持期間 (基準日 2026-10-06、Issue #55)

出典: [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)

- **invocation logs は、1 回の呼び出しにつき 1 件、リクエストとレスポンスの詳細を記録する。** Fetch のメッセージは `<Method> <URL>` の形。
  **URL にクエリ文字列まで含まれるかは、公式に書かれていない**
- 無効にするのは `observability.logs.invocation_logs = false`。**既定は有効** (observability を有効にすると出る)
- **保持期間は Free プランが 3 日、Paid プランが 7 日** (最大でも 7 日)

**`/v1/p.gif` の URL (uid と署名) が記録されていたかは、確かめられないまま終わった。** invocation logs が有効だったのは
#39 のデプロイ (2026-09-14 04:38 UTC ごろ) より前で、見たいのはその期間の記録。保持期間は最長 7 日なので、
**遅くとも 2026-09-21 には消えた**。その前にダッシュボードで見た人はいない (Issue #55 の「もう記録が残っていない」の行)。

公式の記述は、URL が記録されることまでは示す。クエリを含まないとは言い切れないので、
**含む前提で invocation logs は切ったままにする** (ADR-0013 の 2026-09-14 の改訂のまま)。戻すなら、
`u=` と `sig=` が記録に載る前提で、載せない手段を先に確かめる。

---

## 6. Google OAuth と COOP

Worker が Cosense とは独立に OpenID Connect のリライングパーティになる前提で調べた
(ADR-0011)。基準日 2026-09-12。

### 審査の要否 (確定)

> If your app utilizes only **non-sensitive** scopes, it is not mandatory for your app to complete
> the app verification process.

`openid` / `email` / `profile` は non-sensitive。**`openid` のみなら審査は不要。**

- **「このアプリは確認されていません」の警告が出るのは sensitive / restricted スコープのとき**だけ
- **100 ユーザー上限も sensitive / restricted 限定。** 非機密スコープならかからない
- 同意画面にアプリ名とロゴを出したいなら brand verification が別途必要。必須ではない

出典: [OAuth App Verification](https://support.google.com/cloud/answer/13463073),
[Unverified apps](https://support.google.com/cloud/answer/7454865),
[FAQ](https://support.google.com/cloud/answer/13463817)

### ポリシー URL (必須として扱う。2026-09-24)

[App Branding](https://support.google.com/cloud/answer/15549049) に
「**These links are required for all external production apps.** You will not be able to submit your
app for verification if it is missing these links.」とある。

ただし根拠文が「verification に submit できない」なので、**審査に出さない non-sensitive アプリが
ポリシー URL 未設定で publish できるかは読み取れない。** 実機検証が必要。

Testing モードには例外がある。「The only exception to this behavior is if your app requests a
subset of the following: name, email address, and user profile」の場合、テストユーザー登録が
不要で警告も出ず、7 日で失効もしない。

**2026-09-24 の再調査で、External の本番アプリには必須と読める記述が他にもあった** (Issue #141)。
publish の画面が未設定を止めるかは試していないが、ホームページとポリシーの URL は揃っているので入れる。

- [Branding](https://support.google.com/cloud/answer/15549049) の上の一文 (production apps に必須)
- [Policy compliance](https://developers.google.com/identity/protocols/oauth2/production-readiness/policy-compliance):
  「Every production app that uses OAuth 2.0 must have a publicly accessible home page.」
- [User Data Policy](https://developers.google.com/terms/api-services-user-data-policy):
  「You must list the privacy policy URL in your OAuth client configuration when your application is made available to the public.」

### ブランドの表示と brand verification (基準日 2026-09-24)

**Publish app (Testing → In production) は `openid` のみなら審査なしで押せる。** ただし同意画面に出る名前は別の審査。

- **brand verification を通すまで、アプリ名もロゴも同意画面に出ない。** 「Without verification, only your application
  domain will be visible to users.」([Branding](https://support.google.com/cloud/answer/15549049))。
  どのドメイン (リダイレクト URI かホームページか) が出るかは未確認
- **ロゴを上げると検証が要る。** 差し替えのたびにやり直し。1MB 以下、JPG / PNG / BMP、正方形で 120×120 が推奨
- 検証の要件 ([Verification requirements](https://support.google.com/cloud/answer/13464321)、
  [Brand verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification))
  - Authorized domains は**すべて Search Console で所有確認**する (プロジェクトの Owner か Editor の Google アカウントで)
  - ホームページは所有確認したドメインにあり、**アプリの機能を説明し、ログインページだけではなく、ログインなしで見られる**
  - ホームページから**同意画面に登録したものと同じ**ポリシーの URL へリンクする
  - ポリシーは「how your app accesses, uses, stores, and/or shares Google user data」を開示する
- 自動の審査は数分、人手に回ると 2〜3 営業日。**合格から 7 日以内に Publish branding を押さないとやり直し**
- 名前・ロゴ・ホームページ・ポリシーの URL・Authorized domains を変えると再審査になり、それまで反映されない
- 名前は「Google's or other organizations' brands」と紛らわしくしない。許される例は「PDF Viewer for Google Drive」。
  **`cosense-grass` のままにし、トップとポリシーに Cosense の公式ではないことを書いた** (Issue #141)
- **Limited Use の定型文が non-sensitive だけのアプリに必須だという明文は無い** (Limited Use は sensitive / restricted の
  追加要件)。ただし brand verification の要件に「should conform with Google's Limited use requirements」とあるので、
  安全側に倒してポリシーに書いた

Testing のままでも `openid` だけならテストユーザー以外がサインインできる、という上の例外の記述は、
[Production readiness](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview) の
「Users see a warning UI indicating the app is in testing」と食い違う。どちらになるかは試していない。
In production にすればこの食い違いに依存しない。

**自動の審査は、人が読めば満たしている要件も落とす** (2026-09-24、Issue #141)。日本語だけのトップで「アプリ名が一致しない」
「目的の説明が無い」、サインインのリンクが 2 段落目にあるだけで「ログインページが表示される」と判定された。
所有権の確認が済んでいない状態で出したので、他の指摘がそれに引きずられた可能性もある。
**審査が読む要素 (アプリ名・目的・Google のデータの用途・ポリシーへのリンク) は英語でも書き、サインインの導線は説明の後ろに置く。**
ポリシーの要件 ([answer 13806988](https://support.google.com/cloud/answer/13806988)) は access / use / share / protect / retain・delete の 5 つと
「Clearly associated with your application」で、`<h1>` にアプリ名が無かった。

**要件を満たしていても同じ指摘が返り続ける、という報告が Google Developer forums に複数ある** (2026-07〜08、基準日 2026-09-24)。
アプリ名の不一致・目的の説明なしが多い。「the identical findings return near-instantly each time, which suggests the
automated checker is serving a cached verdict rather than refetching」という観察もあり
([forum](https://discuss.google.dev/t/oauth-brand-verification-stuck-in-instant-rejection-loop-findings-provably-false-checker-appears-to-not-refetch/390870))、
解決策の報告は無い。勧められているのは審査のメールへの返信で人の再確認を頼むこと。
本プロジェクトでも 2 回目 (トップとポリシーを直して本番で確かめた後) に、所有権以外の 4 点が同じ文面で返った。

### 本番化した後の運用 (基準日 2026-09-24)

- **6 か月使われないクライアントは自動で消える** (トークンの要求も設定の変更も無い状態。2025-10-27 に追加された規則)。
  30 日前にメールが来て、消えた後も約 30 日は戻せる ([Clients](https://support.google.com/cloud/answer/15549257))
- client secret は作ったときにしか見られない。2 本まで持てるので、足してから古い方を無効にして回す
- 連絡先 (Owner・Editor・サポートメール) を最新に保つ。通知に応じないと API を使えなくなることがある

### `sub` は public subject type (設計への影響大)

discovery document (`https://accounts.google.com/.well-known/openid-configuration`) の実測値。

```
subject_types_supported: ["public"]
issuer: "https://accounts.google.com"
jwks_uri: "https://www.googleapis.com/oauth2/v3/certs"
id_token_signing_alg_values_supported: ["RS256"]
code_challenge_methods_supported: ["plain", "S256"]
```

`public` なので、**`sub` はアプリごとに異なる値ではなく、同じ Google アカウントなら全 OAuth
クライアントで同じ値**。公式も「unique among all Google Accounts and never reused」と書いている。

つまり素の `SHA-256(sub)` は、同じハッシュ関数を使う他サービスのデータと突合できる
グローバル識別子になる。**アプリ固有の秘密で HMAC する必要がある。**

### ID トークンの検証

- `iss` は **`https://accounts.google.com` と `accounts.google.com` の両方を許容する**。
  スキームなしも正当で、自前実装でよく落ちる
- `aud` がクライアント ID、`exp` が未来、`nonce` が一致することを確認する
- `alg` は RS256 のみ受け入れる (`none` / HS256 の混入を弾く)。`kid` でキーを引く
- `tokeninfo` エンドポイントは**デバッグ専用**。「For production purposes, retrieve Google's public
  keys from the keys endpoint and perform the validation locally」
- JWKS の実測 (2026-09-12): `cache-control: public, max-age=23651, must-revalidate` で約 6.6 時間、
  常に 2 本 (ローテーション中の新旧)。**未知の `kid` が来たらキャッシュを無視して 1 回だけ
  再取得する**経路を用意する

Workers は `RSASSA-PKCS1-v1_5` に対応しているので JWT を検証できる。Google の JWK は `n` / `e`
だけで SPKI 変換は不要。`importKey("jwk", ...)` に `alg` / `use` / `key_ops` を含めたまま渡すと
整合でエラーになる可能性があるので、`{kty, n, e}` だけ抜いて渡すのが無難 (未検証)。

### CSP は postMessage を妨げない (確定)

CSP Level 3 のディレクティブ一覧に**ウィンドウ間メッセージングを管轄するものは存在しない**。
CSP が検査するのはリソース取得 (fetch directives)、ナビゲーション (`form-action`,
`frame-ancestors`)、ドキュメント設定 (`base-uri`, `sandbox`) で、`postMessage` はどれにも属さない。
MDN の `Window.postMessage()` のセキュリティ節も防御機構として `targetOrigin` だけを挙げ、
CSP に言及していない。

**`window.open` も CSP では制限されない。** それを行うはずだった `navigate-to` ディレクティブは
**2022 年 9 月に CSP 仕様から削除され、どのブラウザにも出荷されなかった**。
`form-action 'self'` は form の submit のみを制限するので `window.open` には無関係。

### COOP の実測値 (2026-09-12)

**scrapbox.io はパスによって違う。**

| パス | COOP |
|---|---|
| `https://scrapbox.io/` | `same-origin` (opener が切れる) |
| `https://scrapbox.io/help-jp` | `unsafe-none` |
| `https://scrapbox.io/help-jp/Scrapbox` | `unsafe-none` |
| `https://scrapbox.io/villagepump/雑談` | `unsafe-none` |

**UserScript が動くのはプロジェクトページなので `unsafe-none`。** 親側で opener が切れる条件には
該当しない。ルート `/` だけ `same-origin` なのは後から強化したためと見られる。

**Google のサインイン画面は report-only。**

| ドキュメント | COOP |
|---|---|
| `accounts.google.com/o/oauth2/v2/auth` (302) | `cross-origin-opener-policy-report-only: same-origin` |
| `accounts.google.com/v3/signin/identifier` (実際の画面) | `cross-origin-opener-policy-report-only: same-origin` |
| `accounts.google.com/signin/oauth/error` | `cross-origin-opener-policy: same-origin` (enforced) |

report-only は強制しないので `window.opener` は維持される。
**ただし `report-to` が設定されているのは移行準備の典型で、enforced に切り替わるリスクがある。**
Bluesky は 2025 年 3 月に実際に壊れた (`popup.closed` が常に `true`、`popup.opener` が `null`)。

Worker 側のポップアップ用レスポンスには **COOP を付けない** (`unsafe-none`)。
`same-origin` を付けると opener が切れて設計が崩壊する。
`same-origin-allow-popups` は「開く側」のための緩和なので、開かれる側の Worker には効かない。

**`popup.closed` のポーリングに依存しない。** COOP 下では嘘をつく。
`postMessage` の受信をタイムアウト付きで待つ。

### ポップアップブロッカー

`window.open` は **transient activation** を必要とする。「within five seconds of user interaction」
で、`await` を挟むと失われる可能性が高い。

実装は **click ハンドラの同期的な先頭で `window.open('/auth/start', ...)` を呼び、
URL 構築とリダイレクトは Worker 側でやる**のが一番堅い。
`navigator.userActivation.isActive` で事前チェックもできる。

### state / nonce / PKCE の保持

**署名付き cookie が最も素直。** `HttpOnly; Secure; SameSite=Lax; Path=/auth; Max-Age=600`。
Google からの復帰は top-level GET navigation なので `SameSite=Lax` でも送られる
(`None` は不要で、その方が安全)。

**KV は state には使わない。** eventual consistency で、書いた直後の読み取りが別のロケーションで
miss しうる。OAuth の往復はまさにその時間スケール。

PKCE は Google が `S256` に対応している。Worker は client secret を持てるので必須ではないが、
認可コード横取り対策として付ける。

**実装では `__Host-grass-auth` にして `Path=/` にした** (2026-09-14、design §3、Issue #61)。`__Host-` は `Path=/` が必須で、
`Domain` を付けられないので同じ登録可能ドメインの別のサブドメインからの差し込みを防げる。`SameSite=Lax` なので、
scrapbox.io から来るクロスサイトの画像リクエスト (`/v1/*`) には付かない。

### クエリ文字列の正規化

`URLSearchParams.toString()` を署名対象にしてはいけない。AWS SigV4 が `UriEncode` を自前で
書くよう推奨しているのと同じ理由で、「standard UriEncode functions provided by your development
platform might not work because of differences in implementation」。
空白が `+` になる、エンコード集合が違う、順序が実装依存、重複キーの扱いが不定。

本プロジェクトは固定順・固定フィールドの改行区切りにするので、SigV4 のような汎用の正規化は不要。

### Cosense の認証プロバイダ

`/api/users/me` の `provider` は `"google" | "microsoft" | "email"`。

**非 Google 認証は有料のビジネス版限定で、かつ申込制。**
[プレスリリース](https://prtimes.jp/main/html/rd/p/000000059.000027275.html) (2021-01-07) に
「ビジネス版にて、Googleアカウント以外のログイン認証方法が設定できるようになりました」
「ご利用にはお申し込みが必要です」とある。SAML 認証もビジネス版向け。

**無料プランと個人利用の Cosense ユーザーは Google アカウントでしかログインできない。**
Google のみの対応で実質的な取りこぼしはない。

参考: GitHub OAuth は審査もポリシー URL も不要で要件が最も軽い。
Microsoft は `openid profile` のみなら publisher verification は不要と推定されるが、
必要になった場合は Partner Program のアカウントが要るのでハードルが高い。

---

## 7. まだ確認できていないこと

実装の前に潰すもの。どれも設計の前提になっている。

- **ECDSA P-256 のラウンドトリップ。** 2026-09-14 に Chrome で成立した (§5 の WebCrypto の節、#36)。Chrome 以外は未確認。
  `extractable: false` の秘密鍵を IndexedDB に保存して読み戻し、署名できることは Chromium (Claude Code の内蔵ブラウザ) でも確かめた
  (2026-09-15、`src/userscript/keys.ts`、Issue #61)
- **`importKey("jwk", ...)` に Google の JWK をそのまま渡して通るか。** `alg` / `use` / `key_ops` の
  整合でエラーになる可能性がある。**実装は `{kty, n, e}` だけを渡す形にした** (2026-09-14、Issue #61)。
  WebCrypto で作った RSA 鍵を Google と同じ形の JWK にして、workerd で読み込めることはテストで確かめた。
  **本物の JWKS でも成立した** (2026-09-14、持ち主がブラウザで `https://grass.soui.dev/auth/start` を開き、コードが表示された。
  コードは callback が ID トークンの署名とクレームを検証した後にだけ出る)
- **ポップアップから `window.opener.postMessage` が scrapbox.io のプロジェクトページに届くか。**
  COOP の実測値からは通るはずだが、設計の根幹なので確認する
- **ポリシー URL 未設定のまま non-sensitive スコープのアプリを publish できるか。**
  Google Cloud Console の Branding を空欄にして Audience の Publish app が押せるか
- **Rate Limiting binding が Free プランで使えるか。** 公式に plan gate の記述がない
- **no-op な UPDATE が rows written にカウントされるか。** `meta.rows_written` と翌日の
  アカウント集計値の両方を突き合わせる
- **`extractable: false` の `CryptoKey` を IndexedDB から読み戻せるか。** **Chrome では読み戻して署名できた** (2026-09-14、#36)。
  Firefox に読み出し失敗の報告があり、そちらは未確認
- **配布モジュールが 1 ドキュメントで 1 回しか評価されないか** (§2 の常駐)。import の 1 行が無いプロジェクトへアプリ内で移ったとき、
  センサーが止まらずに動き続けることで確かめる (段階 5、#49)
- **プレースホルダーの `scrapbox.Page.id` が保存の前後で変わらないか。** 傍証はある (§2 の 2026-09-26 の実測)。
  **REST の `user` が作成者で `created` が初回保存の時刻なことは確かめた** (§4、2026-09-26)。
  活動の概観の振り分け (ADR-0021) は作成者と作成日で決めるので、ID が変わっても判定は変わらない
- **元に戻す / やり直しで `by` が `undefined` になるか。別のタブでの自分の編集が `remote` で届くか** (§2 の `window.scrapbox` API)
- ~~UserScript が同一オリジンの WebSocket で送った commit が受理されるか~~ **2026-10-07 に確かめた** (§4 の WebSocket の節。`room:join` は要らない)。
  残りは、サーバがメタデータを計算し直すか、`disableRealtimeCollaboration` のプロジェクト、Chrome 以外 (ADR-0025)
- **`<img>` で読まれた SVG が外部の画像を読まないこと** (ADR-0024 でアイコンを `data:` で埋め込む前提)。Issue #208 の図の PR で実機で確かめる

設計に影響しないが残っているもの。

- `/api/commits` の保持期間がプランに依存するか (personal プランでのみ実測)
- `/api/commits` のレート制限
- ページリネーム時の一括リンク更新がどのユーザーの commit として記録されるか
- `page-edit-for-ai` が Cookie + `X-CSRF-TOKEN` でも通るか (CLI は PAT ヘッダのみ送っている)
- `[[ ]]` 記法とクエリ付き URL の組み合わせの実挙動 (`[ ]` を使うので回避している)。
  **2026-10-07 に、正規表現はクエリを許すと分かった** (§3)。実レンダリングは見ていない
- brand verification をせずに production で公開した場合、同意画面に実際に何が表示されるか

---

## 8. GitHub の Activity overview (基準日 2026-09-26、Issue #148 / #150)

活動の概観 (ADR-0021) の手本。**docs に書かれているのは 4 軸の意味と表示の設定まで**で、描き方はプロフィールの HTML と描画の JS から読んだ。
GitHub への書き込みはしていない (読み取りと GraphQL の読み取りクエリだけ)。

### 何を数えるか

- 4 軸は **Commits / Code review / Issues / Pull requests**。プロフィールの `div.js-activity-overview-graph-container` の
  `data-percentages` のキーがこの 4 つの名前そのもの
- 数えるのはどれも別の行為で、commit・PR review・Issue の作成・PR の作成
  ([What counts as a contribution](https://docs.github.com/en/account-and-profile/reference/profile-contributions-reference))。
  GraphQL の `ContributionsCollection` の `totalCommitContributions` / `totalPullRequestReviewContributions` /
  `totalIssueContributions` / `totalPullRequestContributions` がそれぞれの件数
  ([GraphQL リファレンス](https://docs.github.com/en/graphql/reference/users#object-contributionscollection))
- **図の % と GraphQL の値が合うのは、非公開のコントリビューション (`restrictedContributionsCount`) が 0 のユーザーだけ。** 非公開分も
  種類別に数えて % を出していると推定する (非公開分の内訳は外から見えないので確かめられない)
- **期間は表示中の草の期間。** 既定では直近 1 年、年を選べばその年。図の `<title>` が草と同じ期間を名乗り、
  2024 年を選んだときの % は GraphQL の 2024 年通年の値から計算した比率と合った
- **プロフィールの「Contribution settings」で「Activity overview」を有効にしたユーザーにだけ出る**
  ([docs](https://docs.github.com/en/account-and-profile/how-tos/contribution-settings/showing-an-overview-of-your-activity-on-your-profile))。
  閲覧者には read 権限のあるリポジトリの分しか見えない

### 描き方

`svg.js-activity-overview-graph` と、描画の JS (`profile-*.js` が遅延読み込みする chunk の `initializeOverviewGraphContainer`) から読んだ。

- **配置は十字。** 上 Code review / 右 Issues / 下 Pull requests / 左 Commits。固定の割り当てではなく、キーを文字数で並べて
  短い 2 つ (Issues, Commits) を左右、長い 2 つを上下に置く計算の結果。軸の線 2 本 (太さ 2、丸い端) も描く
- **% は合計 100 の整数で、サーバが計算して `data-percentages` に入れる。** 7 例とも合計 100。丸め方は JS に無く、
  2 例が「各値を四捨五入し、合計が 101 なら最大の値から 1 引く」と合った (最大剰余法とは合わなかった)。例が少ないので推定にとどまる
- **長さは「値 ÷ 4 軸の最大値」の線形** (`I / Math.max(...)`)。図の一辺は `max(container の幅, 250)`、軸の端はラベル幅の最大 + 10 だけ内側。
  中心以外の頂点は 4px 内側へ寄せる
- **四角形 1 つ**: `fill="#40c463" stroke="#40c463" opacity="0.5" stroke-width="7" stroke-linejoin="round"`。opacity は要素全体に掛かる
- **白丸は 0 でない軸の頂点だけ**: `ellipse rx=3 ry=3 fill="white" stroke-width="2"`、頂点から 2px 外側。白丸と軸の線の色は CSS 変数 (`--contribution-default-bgColor-4`)
- **0 の軸は % を出さず、頂点は中心、白丸も出さない。** 軸名は出す
- **全部 0 でも十字と軸名は出る。** 消えるのは四角形 (と白丸) だけ。全部 0 のときサーバが箱ごと出さないのかは、実例が見つからず確かめられなかった
- 置き場は草のすぐ下の箱で、広い画面では右半分に図、左半分にリポジトリの一覧

見たもの: [torvalds](https://github.com/torvalds)・[antfu](https://github.com/antfu) ほかの公開プロフィール (本体の HTML には図が無く、
include-fragment が `?action=show&controller=profiles&tab=contributions&user_id=<name>` を読み込む)、
[GraphQL のスキーマ](https://docs.github.com/public/fpt/schema.docs.graphql)、
[Activity overview の概念](https://docs.github.com/en/account-and-profile/concepts/contributions-on-your-profile)
