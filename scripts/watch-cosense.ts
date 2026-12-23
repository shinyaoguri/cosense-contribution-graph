// Cosense の非公開の仕様と、記録が届いているかを毎日見張る (ADR-0030、Issue #253)。
//
//   node scripts/watch-cosense.ts
//
// UserScript は Cosense の REST・WebSocket・CSP に頼っていて、仕様が変わると黙って壊れる
// (#241 では commit の包み方が変わり、貼れなくなった)。2 種類の見張りを重ねる。
//
// - **外形** — ログインせずに確かめられる仕様を叩く。**判定は UserScript 本体の読み取り関数をそのまま使う**
//   (`originOf`・`idOf`・`parsePage`・`sendCommit`)。テストの前提と見張りの前提をずらさないため
// - **受信の途絶** — Worker の `/v1/health.json` (日ごとの送り手の数)。どこが壊れても最後は「届かない」に表れる
//
// ログインが要る仕様 (`window.scrapbox` のイベント、commit が受理されるか) はここでは見えない。
// 受信の途絶がそれを拾う。
//
// 結果は ok / ng / unknown (取得できず判定できない)。表を標準出力に出し、Actions の中なら
// `GITHUB_OUTPUT` に `result=` を、`GITHUB_STEP_SUMMARY` に表を書く。`WATCH_REPORT` があればそこに本文を書く。
// 終了コード: 0 = 全部 ok / 1 = ng がある / 2 = ng は無いが判定できないものがある (check-distribution.sh と同じ)
//
// **外部を見るので `npm run check` からは呼ばない。** 呼ぶのは .github/workflows/cosense-watch.yml だけで、required にしない。
import { appendFile, writeFile } from "node:fs/promises";
import { type SocketLike, sendCommit } from "../src/userscript/cosense-socket.ts";
import { parsePage } from "../src/userscript/page-insert.ts";
import { idOf, ME_PATH, originOf, pagePath } from "../src/userscript/sensor.ts";

export const COSENSE_ORIGIN = "https://scrapbox.io";

/** 見張りに使う公開プロジェクトとページ (配布ページ。消えたら distribution.yml も知らせる) */
export const WATCH_PROJECT = "cosense-grass";
export const WATCH_PAGE = "v1";

/**
 * 健康値を読む Worker。**独自ドメインではなく `workers.dev` から読む** (#257)。
 * `grass.soui.dev` は GitHub Actions のランナーからだと 403 を返し (手元からは 200)、
 * 稼働した 2026-11-29 から毎日 `health` が ng になっていた。Worker は `/v1/health.json` で 403 を返さないので、
 * 独自ドメインのゾーンの守りがランナーの IP を止めていると見ている。同じ Worker の別名なので判定は変わらない
 */
export const DEFAULT_WORKER_ORIGIN = "https://cosense-grass.soui.workers.dev";

/** Cron は 1 日 1 回。2 回続けて落ちたら知らせる */
export const HEALTH_STALE_MS = 48 * 3_600_000;

/** 送り手が続けて 0 なら途絶とみなす日数 */
export const SILENT_DAYS = 3;

/** 途絶の前に送り手がいたかを見る日数。この間ずっと 0 なら「使っていないだけ」で、壊れたとは言わない */
export const BASELINE_DAYS = 14;

const SOCKET_TIMEOUT_MS = 10_000;

export type Status = "ok" | "ng" | "unknown";

export type CheckResult = {
  readonly name: string;
  readonly status: Status;
  readonly detail: string;
};

export type WatchDependencies = {
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly openSocket: (url: string) => SocketLike;
  readonly now: () => number;
  readonly workerOrigin: string;
};

const cosense = (path: string) => `${COSENSE_ORIGIN}${path}`;

/** 取得に失敗したら unknown にする。**仕様の変化と通信の不調を分ける** (unknown は翌日に戻りうる) */
async function getText(
  deps: WatchDependencies,
  url: string,
): Promise<{ response: Response; text: string } | string> {
  try {
    const response = await deps.fetch(url, { headers: { accept: "application/json" } });
    return { response, text: await response.text() };
  } catch (error) {
    return `取得できない (${error instanceof Error ? error.message : String(error)})`;
  }
}

/** CSP のディレクティブを読む。`img-src * data:` → `["*", "data:"]` */
export function cspDirective(header: string, name: string): readonly string[] | undefined {
  for (const part of header.split(";")) {
    const [directive, ...sources] = part.trim().split(/\s+/);
    if (directive?.toLowerCase() === name) {
      return sources;
    }
  }
  return undefined;
}

/** ビーコンが通る出口 (`img-src *`) と、ページに書く WebSocket (`connect-src`) が CSP に残っているか */
async function checkCsp(deps: WatchDependencies): Promise<CheckResult> {
  const name = "csp";
  const got = await getText(deps, cosense(`/${WATCH_PROJECT}/`));
  if (typeof got === "string") {
    return { name, status: "unknown", detail: got };
  }
  const header = got.response.headers.get("content-security-policy");
  if (header === null) {
    return { name, status: "ng", detail: "CSP ヘッダが無い" };
  }
  const img = cspDirective(header, "img-src");
  const connect = cspDirective(header, "connect-src") ?? cspDirective(header, "default-src");
  if (img === undefined || !img.includes("*")) {
    return {
      name,
      status: "ng",
      detail: `\`img-src\` に \`*\` が無い (\`${img?.join(" ") ?? "なし"}\`)。ビーコンが送れない`,
    };
  }
  if (connect === undefined || !connect.some((s) => s === "'self'" || s === "wss://scrapbox.io")) {
    return {
      name,
      status: "ng",
      detail: "`connect-src` に `'self'` も `wss://scrapbox.io` も無い",
    };
  }
  return { name, status: "ok", detail: "`img-src *` と同一オリジンの WebSocket" };
}

/** JSON の REST を 1 つ叩き、`read` (UserScript の読み取り関数) が読めるかを見る */
async function checkRest(
  deps: WatchDependencies,
  name: string,
  path: string,
  read: (text: string) => boolean,
): Promise<CheckResult> {
  const got = await getText(deps, cosense(path));
  if (typeof got === "string") {
    return { name, status: "unknown", detail: got };
  }
  if (got.response.status >= 500) {
    return { name, status: "unknown", detail: `\`${path}\` が ${got.response.status}` };
  }
  if (!got.response.ok) {
    return { name, status: "ng", detail: `\`${path}\` が ${got.response.status}` };
  }
  return read(got.text)
    ? { name, status: "ok", detail: `\`${path}\`` }
    : { name, status: "ng", detail: `\`${path}\` の形が UserScript の読み方と合わない` };
}

/** 未ログインの `/api/users/me` は `{"isGuest":true}`。ログイン中なら `id` を読めること */
function readMe(text: string): boolean {
  if (idOf(text) !== undefined) {
    return true;
  }
  try {
    const json: unknown = JSON.parse(text);
    return typeof json === "object" && json !== null && "isGuest" in json && json.isGuest === true;
  } catch {
    return false;
  }
}

/**
 * WebSocket の手順を、**本番の `sendCommit` に未ログインで送らせて**確かめる。
 *
 * 未ログインでは CONNECT に `44` (CONNECT_ERROR) が返り、`sendCommit` は `connect` で終わる。
 * ただ `connect` は「開けなかった」でも返るので、届いたパケットを横で見て、Engine.IO の open の後に `44` が来たかで分ける。
 * 手順が変わる (open の形が違う・CONNECT に応えない) と、`protocol` か `timeout` になるか、`44` が来ない
 */
async function checkSocket(deps: WatchDependencies): Promise<CheckResult> {
  const name = "socket";
  const seen: string[] = [];
  const result = await sendCommit(
    {},
    {
      openSocket: (url) => {
        const socket = deps.openSocket(url);
        socket.addEventListener("message", (event) => {
          if (typeof event.data === "string") {
            seen.push(event.data);
          }
        });
        return socket;
      },
      setTimeout: (handler, ms) => Number(setTimeout(handler, ms)),
      clearTimeout: (id) => clearTimeout(id),
      timeoutMs: SOCKET_TIMEOUT_MS,
    },
  );
  const opened = seen.some((packet) => packet.startsWith("0{"));
  const summary = `\`${result.kind}${"reason" in result ? `/${result.reason}` : ""}\``;
  if (!opened) {
    // 開く前に終わった。通信の不調と見分けられないので unknown
    return result.kind === "failed" && result.reason === "connect" && seen.length === 0
      ? { name, status: "unknown", detail: `開けなかった (${summary})` }
      : { name, status: "ng", detail: `Engine.IO の open (\`0{…}\`) が来ない (${summary})` };
  }
  if (
    result.kind === "failed" &&
    result.reason === "connect" &&
    seen.some((p) => p.startsWith("44"))
  ) {
    return { name, status: "ok", detail: "open → CONNECT → 未ログインの CONNECT_ERROR (`44`)" };
  }
  // 未ログインで名前空間に入れた (`rejected` など) のも、ログインの扱いが変わったということ
  return { name, status: "ng", detail: `未ログインの CONNECT に想定外の応答 (${summary})` };
}

/** Node の `WebSocket` は第 2 引数でヘッダを渡せる (ブラウザには無いので DOM の型に無い) */
type WebSocketWithHeaders = new (
  url: string,
  init: { readonly headers: Readonly<Record<string, string>> },
) => SocketLike;

/**
 * 見張りの WebSocket を開く。**ブラウザと同じく `Origin` を名乗る** (#278)。
 *
 * Cosense は 2026-12-13 頃から、`Origin` の無いハンドシェイクを 400 `Forbidden` で断る。
 * ブラウザは必ず付けるが Node は付けないので、UserScript は動いているのに見張りだけが開けなくなっていた
 */
export function openWatchSocket(url: string): SocketLike {
  return new (WebSocket as unknown as WebSocketWithHeaders)(url, {
    headers: { origin: COSENSE_ORIGIN },
  });
}

type HealthDay = { readonly day: string; readonly senders: number };

/**
 * `/v1/health.json` を判定する。
 *
 * - `checked` が無いか古い → ng (Cron が回っていない)
 * - **数え終わった日** (`checked` の UTC の日付より前) の直近 `SILENT_DAYS` 日が全部 0 で、
 *   その前の `BASELINE_DAYS` 日に 1 以上の日がある → ng (途絶)
 * - 前からずっと 0 なら ok (使っていないだけ。壊れたとは言えない)
 */
export function judgeHealth(json: unknown, nowMs: number): Omit<CheckResult, "name"> {
  if (typeof json !== "object" || json === null || !("days" in json) || !Array.isArray(json.days)) {
    return { status: "ng", detail: "`/v1/health.json` の形が違う" };
  }
  const checked =
    "checked" in json && typeof json.checked === "string" ? Date.parse(json.checked) : NaN;
  if (Number.isNaN(checked)) {
    return { status: "ng", detail: "Cron がまだ一度も数えていない (`checked` が無い)" };
  }
  if (nowMs - checked > HEALTH_STALE_MS) {
    return { status: "ng", detail: `Cron が ${new Date(checked).toISOString()} から数えていない` };
  }
  const checkedDay = new Date(checked).toISOString().slice(0, 10);
  const days = (json.days as unknown[])
    .filter(
      (d): d is HealthDay =>
        typeof d === "object" &&
        d !== null &&
        typeof (d as HealthDay).day === "string" &&
        typeof (d as HealthDay).senders === "number",
    )
    .filter((d) => d.day < checkedDay)
    .sort((a, b) => a.day.localeCompare(b.day));
  const recent = days.slice(-SILENT_DAYS);
  const baseline = days.slice(-(SILENT_DAYS + BASELINE_DAYS), -SILENT_DAYS);
  const shown = recent.map((d) => `${d.day}: ${d.senders}`).join("、");
  if (recent.length < SILENT_DAYS) {
    return {
      status: "ok",
      detail: `数え終わった日がまだ ${recent.length} 日 (${shown || "なし"})`,
    };
  }
  if (recent.every((d) => d.senders === 0) && baseline.some((d) => d.senders > 0)) {
    return {
      status: "ng",
      detail: `直近 ${SILENT_DAYS} 日の送り手が 0 (${shown})。その前の ${BASELINE_DAYS} 日には届いていた`,
    };
  }
  return { status: "ok", detail: `直近 ${SILENT_DAYS} 日の送り手 ${shown}` };
}

async function checkHealth(deps: WatchDependencies): Promise<CheckResult> {
  const name = "health";
  const got = await getText(deps, `${deps.workerOrigin}/v1/health.json`);
  if (typeof got === "string") {
    return { name, status: "unknown", detail: got };
  }
  if (!got.response.ok) {
    return {
      name,
      status: got.response.status >= 500 ? "unknown" : "ng",
      detail: `\`/v1/health.json\` が ${got.response.status}`,
    };
  }
  let json: unknown;
  try {
    json = JSON.parse(got.text);
  } catch {
    return { name, status: "ng", detail: "`/v1/health.json` が JSON でない" };
  }
  return { name, ...judgeHealth(json, deps.now()) };
}

/** すべての検査を走らせる。**どれかが落ちても残りは走らせる** */
export async function runChecks(deps: WatchDependencies): Promise<CheckResult[]> {
  const page = pagePath(WATCH_PROJECT, WATCH_PAGE);
  return Promise.all([
    checkCsp(deps),
    checkRest(deps, "rest.me", ME_PATH, readMe),
    checkRest(deps, "rest.page-v2", page, (text) => originOf(text, "") !== undefined),
    checkRest(deps, "rest.page", page, (text) => parsePage(text) !== undefined),
    checkRest(
      deps,
      "rest.project",
      `/api/projects/${WATCH_PROJECT}`,
      (text) => idOf(text) !== undefined,
    ),
    checkSocket(deps),
    checkHealth(deps),
  ]);
}

/** 全体の結果。ng が 1 つでもあれば ng、無くて unknown があれば unknown */
export function overall(results: readonly CheckResult[]): Status {
  if (results.some((r) => r.status === "ng")) {
    return "ng";
  }
  return results.some((r) => r.status === "unknown") ? "unknown" : "ok";
}

const MARK: Record<Status, string> = { ok: "✅ ok", ng: "❌ ng", unknown: "❔ unknown" };

/** Markdown の表。`|` は中身に出さない */
export function renderTable(results: readonly CheckResult[]): string {
  const rows = results.map(
    (r) => `| \`${r.name}\` | ${MARK[r.status]} | ${r.detail.replaceAll("|", "\\|")} |`,
  );
  return ["| 検査 | 結果 | 詳細 |", "|---|---|---|", ...rows].join("\n");
}

/** 参考: 本体のバンドルの更新時刻。**判定には使わない** (ほぼ毎日変わる。分割されていて中身の文字列も追えない) */
async function appUpdated(deps: WatchDependencies): Promise<string> {
  try {
    const response = await deps.fetch(cosense("/assets/index.js"), { method: "HEAD" });
    return response.headers.get("last-modified") ?? "不明";
  } catch {
    return "不明";
  }
}

const EXIT: Record<Status, number> = { ok: 0, ng: 1, unknown: 2 };

async function main(): Promise<number> {
  const deps: WatchDependencies = {
    fetch: (url, init) => fetch(url, init),
    openSocket: openWatchSocket,
    now: () => Date.now(),
    workerOrigin: process.env.WORKER_ORIGIN ?? DEFAULT_WORKER_ORIGIN,
  };
  const [results, updated] = await Promise.all([runChecks(deps), appUpdated(deps)]);
  const result = overall(results);
  const report = `${renderTable(results)}\n\n参考: Cosense 本体のバンドルの更新 ${updated}`;
  console.log(report);

  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `result=${result}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      `## Cosense の見張り: ${result}\n\n${report}\n`,
    );
  }
  if (process.env.WATCH_REPORT) {
    await writeFile(process.env.WATCH_REPORT, `${report}\n`);
  }
  return EXIT[result];
}

if (process.argv[1]?.endsWith("watch-cosense.ts")) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error);
      process.exitCode = 2;
    },
  );
}
