// 配布ページ (Cosense の公開プロジェクト /cosense-grass) へバンドルを貼る (ADR-0013 決定 3 の 2026-09-15 の改訂、Issue #105)。
//
//   npm run paste:build [-- <bundle>] [--allow-stale]     本体をビルドごとのページ b-<build> に貼る
//   npm run paste:point -- <pointer> [b-<build>] [--create] [--allow-stale]
//                                                         pointer (v1 など) を b-<build> への 1 行の import にする
//
// ## 本体はビルドごとの不変のページ、利用者が import する v1 は 1 行のポインタ (ADR-0005 の 2026-11-29 の改訂、#255)
//
//   v1:          import "/api/code/cosense-grass/b-<build>/script.js";
//   b-<build>:   指紋の行 + 本体。build は指紋の 12 桁 (scripts/bundle-fingerprint.ts)
//
// - 大きい本体は**新しいページに貼るだけ**なので、新旧 2 本が 1 ページに載って 503 が続く問題 (#180) を踏まない
// - `b-<build>` は作った後は触らない。**古い版もページとして残る**ので、戻すときは `paste:point` で v1 の 1 行を向け直す
// - 貼り終わる前の `b-<build>` を素の URL で開くと、その中身が 2 時間キャッシュされる (#244)。このスクリプトは
//   `?nocache=` を付けて読む `check-distribution.sh` しか使わない。**貼り終わるまで import もブラウザで開くこともしない**
//
// **貼る前に 2 つ確かめる** (#137・#138)。どちらも書き込みの前なので、止まっても配布ページは変わらない。
// - **作業ツリーが最新の main か。** `HEAD` が `origin/main` と同じコミットで、追跡しているファイルに変更が無いこと。
//   手元のバンドルが古いと、配布ページを古い版に戻すか、「既に一致している」と成功して見える (修正が届いていないのに)。
//   差し戻しなど、意図して古い版を貼るときだけ `--allow-stale` で外す
// - **`cosense` CLI が使えるか。** 無ければ入れ方と PAT の設定を案内して終わる
//
// **ほかの worktree に残った途中の記録も見る** (#214)。記録は `dist/` にあり worktree ごとにしか見えないので、
// これから貼るページの記録が別の worktree にあれば止め (そこで再開する)、別のページの記録なら知らせて続ける。
// `--allow-stale` でも見る
//
// **CI では走らせない。** 認証は手元の `cosense` CLI が持つ Personal Access Token で、
// PAT はスコープを持たない (そのユーザーが見られる範囲すべて)。GitHub の Secrets には置かない。
//
// ## 順番を間違えると配布ページが空になる
//
// ops は 1 リクエスト 30KB 前後にしか載らない (research §4) ので、全面差し替えは複数の commit に割れる。
// **先に新しい行を挿入し、後で古い行を消す** — 逆順だと、途中で配布ページが空になり、
// その間 import している人に壊れたスクリプトが配られる。
//
// **消す行は挿入より前に決める。** 2026-09-15 に、挿入した後でページを読み直して
// 「コード行を全部消す」としたために、入れたばかりの新しい行まで消して dev を 40 秒空にした (#105)。
// `pasteBundle` は消す行をページのスナップショットからだけ決め、**読み直したページからは決めない**ことで、
// この間違いを構造的に起こせなくしている。
//
// ## 別名のコード記法に入れてから、見出しの付け替え 1 回で切り替える (#166)
//
// `code:script.js` は、ページ内の同名のコード記法を上から連結して配られる (research §2)。
// 同じ名前のまま「挿入 → 削除」すると、その間は新旧 2 本が並んだ壊れた JS が配られ、
// Cosense の 5xx で途中で止まるとそのまま残った (2026-09-26〜27 に 3 回)。そこで:
//
// 1. 挿入: 新しいバンドルを `code:script.next.js` として挿す。名前が違うので配られない
// 2. 切り替え: 古い見出しを `code:script.old.js`、新しい見出しを `code:script.js` にする。**1 commit**
// 3. 削除: 古い見出しとコード行を消す。残骸は `script.old.js` なので配られない
//
// **どこで止まっても、配られる `script.js` は旧か新のどちらか丸ごと**になる。
import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildId, parseFingerprint } from "./bundle-fingerprint.ts";

const execFile = promisify(execFileCallback);

const PROJECT_URL = "https://scrapbox.io/cosense-grass";

/** 1 リクエストに載せる ops のおよそのバイト数。31KB は通り、それ以上は未確認 (research §4) */
const CHUNK_BYTES = 25_000;

/** 1 リクエストに入れる delete の数。1 件およそ 40 バイト */
const DELETES_PER_REQUEST = 600;

/**
 * 試し直しの待ち。preview はページが大きいほど遅く (3,000 行で 4〜25 秒。research §4)、貼っている途中の
 * 新旧 2 本ぶん (約 6,000 行) では `503 Service Unavailable` や HTML のエラーページが 1 分以上続く (#166・#180)。
 * 間隔を伸ばしながら 8 回試し直す (1 回の待ちは 60 秒まで、合計約 4 分)。どこで止まっても配信物は壊れないので
 * (#178)、長く待つことに害は無い。preview からやり直す (previewId は 1 回限り)
 */
export const RETRY_WAITS_MS: readonly number[] = [
  2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000,
];

/** 配信されるファイルの見出し */
export const SCRIPT_TITLE = "code:script.js";
/** 挿入中の新しいバンドルの見出し。**配られない名前** */
export const NEXT_TITLE = "code:script.next.js";
/** 切り替えた後の古いバンドルの見出し。消し終わるまでの残骸 */
export const OLD_TITLE = "code:script.old.js";

/** コード記法の中身は 1 段のインデント。空行は " " になる */
const INDENT = " ";

export type Line = { readonly id: string; readonly text: string };

export type Page = { readonly id: string; readonly lines: readonly Line[] };

export type Op =
  | { readonly insertBefore: string; readonly text: string }
  /** 1 行の本文を置き換える。**text は 1 行だけ** (research §4) */
  | { readonly replace: string; readonly text: string }
  | { readonly delete: string };

/** 途中まで進んだこと。**スナップショットから決めたものを持ち越す** — 再開時のページからは決め直せない (#105) */
export type Progress = {
  /** 挿入の宛先。再開時のページでは、挿入済みの見出しが邪魔をして決め直せない */
  readonly anchor: string;
  /** 古い見出し (`code:script.js`) の行 */
  readonly oldTitleId: string;
  /** 消す行 (古いコード行と、最後に古い見出し) */
  readonly deleteIds: readonly string[];
  readonly inserts: number;
  readonly swapped: boolean;
  readonly deletes: number;
};

export type Plan = {
  /** 挿入の宛先。コード記法がページ末尾まで続くなら `_end` */
  readonly anchor: string;
  readonly oldTitleId: string;
  /** 挿入。配列順に適用する。先頭の塊が `code:script.next.js` の見出しから始まる */
  readonly insertOps: readonly (readonly Op[])[];
  /** 削除。**挿入より前のページから決める** */
  readonly deleteOps: readonly (readonly Op[])[];
  readonly deleteIds: readonly string[];
  readonly newLines: number;
  readonly oldLines: number;
};

/** バイト数で割る (`insertBefore` の text は改行で複数行になるので、行数ではなくバイト数で割る) */
export function chunkByBytes(lines: readonly string[], limit: number): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const line of lines) {
    const bytes = Buffer.byteLength(line) + 1;
    if (current.length > 0 && size + bytes > limit) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(line);
    size += bytes;
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/** コード記法の中身とみなす行 (1 段インデントされている) */
function inCodeBlock(text: string): boolean {
  return text.startsWith(INDENT);
}

/**
 * 差し替えの手順を決める。**ページのスナップショットからだけ決める**ので、
 * ここで返した `deleteOps` は挿入の影響を受けない。
 *
 * `resume` を渡すと、宛先・古い見出し・消す行はそれを使い、ページは見ない。**途中から再開するときは必ず渡す** —
 * 再開時のページには挿入済みの新しい行が混ざっており、そこから決め直すと入れたばかりの行まで消す (#105)。
 */
export function planPaste(
  page: Page,
  bundleText: string,
  resume?: Pick<Progress, "anchor" | "oldTitleId" | "deleteIds">,
): Plan {
  let anchor: string;
  let oldTitleId: string;
  let deleteIds: readonly string[];
  if (resume === undefined) {
    const lines = page.lines;
    if (lines.length < 2 || lines[1]?.text !== SCRIPT_TITLE) {
      throw new Error(`2 行目が ${SCRIPT_TITLE} でない: ${JSON.stringify(lines[1]?.text)}`);
    }
    // 前に止まった残骸があると、切り替えで見出しを取り違える。人が確かめてから消す
    const leftover = lines.find((line) => line.text === NEXT_TITLE || line.text === OLD_TITLE);
    if (leftover !== undefined) {
      throw new Error(`前に止まった残骸 ${leftover.text} がある。Cosense で確かめて消してから貼る`);
    }
    const body = lines.slice(2);
    // コード記法の外に何か書いてあれば、その手前に挿し込む (末尾に足すとコード記法から外れる)
    const after = body.findIndex((line) => !inCodeBlock(line.text));
    const code = after === -1 ? body : body.slice(0, after);
    anchor = after === -1 ? "_end" : (body[after]?.id ?? "_end");
    oldTitleId = lines[1]?.id ?? "";
    // 古い見出しは最後に消す。途中で止まっても、残骸が `script.old.js` のまとまりとして読める
    deleteIds = [...code.map((line) => line.id), oldTitleId];
  } else {
    ({ anchor, oldTitleId, deleteIds } = resume);
  }

  const source = bundleText.split("\n");
  if (source.at(-1) === "") {
    source.pop();
  }
  const indented = source.map((line) => INDENT + line);

  return {
    anchor,
    oldTitleId,
    // 見出しごと挿す。見出しはインデントしないので、古いコード記法はその手前で閉じる
    insertOps: chunkByBytes([NEXT_TITLE, ...indented], CHUNK_BYTES).map((part) => [
      { insertBefore: anchor, text: part.join("\n") },
    ]),
    // **ここが要。** 消すのは、挿入より前に決めた行だけ
    deleteOps: chunk(deleteIds, DELETES_PER_REQUEST).map((ids) =>
      ids.map((id) => ({ delete: id })),
    ),
    deleteIds,
    newLines: indented.length,
    oldLines: deleteIds.length - 1,
  };
}

/**
 * 切り替えの ops。**挿入した後のページ**から新しい見出しを探す (行 ID は挿入の後でしか分からない)。
 * 消す行はここで決めない (#105)。
 *
 * 切り替えが届いたのに応答だけ失敗したときに備え、既に切り替わっていれば `undefined` を返す。
 */
export function planSwap(page: Page, oldTitleId: string): readonly Op[] | undefined {
  const nexts = page.lines.filter((line) => line.text === NEXT_TITLE);
  const oldTitle = page.lines.find((line) => line.id === oldTitleId);
  if (nexts.length === 0 && oldTitle?.text === OLD_TITLE) {
    return undefined;
  }
  const next = nexts[0];
  if (nexts.length !== 1 || next === undefined) {
    throw new Error(`${NEXT_TITLE} の見出しが ${nexts.length} 個ある (1 個のはず)`);
  }
  if (oldTitle?.text !== SCRIPT_TITLE) {
    throw new Error(`古い見出しが ${SCRIPT_TITLE} でない: ${JSON.stringify(oldTitle?.text)}`);
  }
  return [
    { replace: oldTitleId, text: OLD_TITLE },
    { replace: next.id, text: SCRIPT_TITLE },
  ];
}

export type PasteDependencies = {
  /** ops をページに適用する (preview → submit)。**失敗したら投げる** */
  readonly apply: (ops: readonly Op[], label: string) => Promise<void>;
  /** 切り替えの直前に、新しい見出しの行 ID を知るために 1 回だけ読む */
  readonly readPage: () => Promise<Page>;
  readonly log: (message: string) => void;
  /**
   * 途中まで進んだことを覚える。再実行で同じ挿入を繰り返さないため。
   * **消す行の一覧も一緒に渡す** — 再開時のページからは決め直せない (#105)
   */
  readonly remember?: (done: Progress) => Promise<void>;
  /** 前回どこまで進んだか。宛先・古い見出し・消す行は最初に決めたもの */
  readonly resume?: Progress;
};

/** 止まったときに、配られている `script.js` がどうなっているかを添える */
function stoppedAt(phase: "insert" | "swap" | "delete", error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const state = {
    insert: "script.js は古いまま動いている (切り替え前)",
    swap: "script.js は古いか新しいかのどちらか丸ごとで、壊れてはいない (もう一度走らせると確かめて進む)",
    delete: "script.js は新しいものに切り替え済み。script.old.js の残骸が残っている",
  }[phase];
  return new Error(`${message}\n${state}`);
}

/**
 * 差し替えを実行する。**ページを読み直さない** — 受け取ったスナップショットから決めた手順だけを流す。
 */
export async function pasteBundle(
  page: Page,
  bundleText: string,
  deps: PasteDependencies,
): Promise<Plan> {
  // **再開なら、宛先と消す行は前回決めたものを使う。** 今のページから決め直すと、挿入済みの行まで消す (#105)
  const plan = planPaste(page, bundleText, deps.resume);
  let progress: Progress = deps.resume ?? {
    anchor: plan.anchor,
    oldTitleId: plan.oldTitleId,
    deleteIds: plan.deleteIds,
    inserts: 0,
    swapped: false,
    deletes: 0,
  };
  const step = async (next: Partial<Progress>) => {
    progress = { ...progress, ...next };
    await deps.remember?.(progress);
  };
  deps.log(
    `${plan.oldLines} 行を ${plan.newLines} 行に差し替える (挿入 ${plan.insertOps.length} 回 → 切り替え → 削除 ${plan.deleteOps.length} 回)`,
  );

  try {
    for (const [i, ops] of plan.insertOps.entries()) {
      if (i < progress.inserts) {
        deps.log(`  挿入 ${i + 1}/${plan.insertOps.length}: 済み`);
        continue;
      }
      await deps.apply(ops, `挿入 ${i + 1}/${plan.insertOps.length}`);
      await step({ inserts: i + 1 });
    }
  } catch (error) {
    throw stoppedAt("insert", error);
  }

  if (progress.swapped) {
    deps.log("  切り替え: 済み");
  } else {
    try {
      const ops = planSwap(await deps.readPage(), plan.oldTitleId);
      if (ops === undefined) {
        deps.log("  切り替え: 前回の実行で済んでいた");
      } else {
        await deps.apply(ops, "切り替え");
      }
      await step({ swapped: true });
    } catch (error) {
      throw stoppedAt("swap", error);
    }
  }

  try {
    for (const [i, ops] of plan.deleteOps.entries()) {
      if (i < progress.deletes) {
        deps.log(`  削除 ${i + 1}/${plan.deleteOps.length}: 済み`);
        continue;
      }
      await deps.apply(ops, `削除 ${i + 1}/${plan.deleteOps.length}`);
      await step({ deletes: i + 1 });
    }
  } catch (error) {
    throw stoppedAt("delete", error);
  }
  return plan;
}

// ---- 事前検査 (#137・#138)。判定は純粋関数で、git と CLI を呼ぶ層は下にある ----

/** 貼る前の検査で止めたことを表す。**何も書き込んでいない**ので、再開の案内は付けない */
export class PreflightError extends Error {}

// ---- ビルドごとのページとポインタ (#255) ----

/** ビルドごとのページ名。`b-` + 指紋の build 12 桁 */
const BUILD_PAGE = /^b-[0-9a-f]{12}$/;

/** バンドルを置くページの名前。**指紋が無いか本体と合わなければ断る** (どのコードか分からないページを作らない) */
export function buildPageName(bundleText: string): string {
  const fingerprint = parseFingerprint(bundleText);
  if (fingerprint === undefined) {
    throw new PreflightError("バンドルの先頭に指紋が無い。`npm run build:userscript` で作り直す");
  }
  if (fingerprint.build !== buildId(bundleText)) {
    throw new PreflightError(
      `バンドルの指紋 (${fingerprint.build}) が本体 (${buildId(bundleText)}) と合わない。` +
        "`npm run build:userscript` で作り直す",
    );
  }
  return `b-${fingerprint.build}`;
}

/** ポインタのページの中身。**この 1 行だけ**にする (`check-distribution.sh` は 1 行だけのときに辿る) */
export function pointerText(target: string): string {
  return `import "/api/code/cosense-grass/${target}/script.js";`;
}

/** ポインタの中身から行き先を読む。ポインタでなければ `undefined` */
export function parsePointer(code: string): string | undefined {
  return /^import "\/api\/code\/cosense-grass\/([A-Za-z0-9_-]+)\/script\.js";?$/.exec(code)?.[1];
}

/**
 * ページの `code:script.js` の中身 (インデントを外して改行でつないだもの)。見出しが無ければ `undefined`。
 * 同名のコード記法が 2 つ目以降にあっても見ない (このスクリプトが作るページは 1 つだけ)
 */
export function codeOf(page: Page): string | undefined {
  const title = page.lines.findIndex((line) => line.text === SCRIPT_TITLE);
  if (title === -1) {
    return undefined;
  }
  const code: string[] = [];
  for (const line of page.lines.slice(title + 1)) {
    if (!inCodeBlock(line.text)) {
      break;
    }
    code.push(line.text.slice(INDENT.length));
  }
  return code.join("\n");
}

/**
 * ポインタを向けてよいビルドのページか。問題が無ければ `undefined`。
 * **ページ名・指紋・本体の 3 つが合うこと** — 貼りかけのページや、手で書き換えたページに利用者を向けない
 */
export function buildPageProblem(name: string, page: Page | undefined): string | undefined {
  if (!BUILD_PAGE.test(name)) {
    return `${name} はビルドのページの名前 (b-<12 桁>) でない`;
  }
  const code = page === undefined ? undefined : codeOf(page);
  if (code === undefined || code === "") {
    return `${name} が無いか、code:script.js が空 (先に \`npm run paste:build\` で貼る)`;
  }
  const build = parseFingerprint(code)?.build;
  if (build !== name.slice(2) || buildId(code) !== build) {
    return `${name} の中身が名前と合わない (指紋 ${build ?? "なし"}・本体 ${buildId(code)})。貼りかけか、手で書き換えられた`;
  }
  return undefined;
}

/** 新しく作るビルドのページの本文。**コード記法は仮の 1 行で作り、本体は `pasteBundle` で入れる** */
export function newBuildPageBody(name: string): string {
  return [
    name,
    SCRIPT_TITLE,
    `${INDENT}// 貼り付け中`,
    "",
    "cosense-grass のビルド。v1 などのポインタから import される。中身を書き換えない (リポジトリの ADR-0005)",
  ].join("\n");
}

/** 新しく作るポインタのページの本文 (1 回で作り終わる) */
export function newPointerPageBody(name: string, target: string): string {
  return [name, SCRIPT_TITLE, `${INDENT}${pointerText(target)}`].join("\n");
}

export type WorktreeState = {
  readonly head: string;
  readonly originMain: string;
  /** 追跡しているファイルに未コミットの変更があるか (未追跡のファイルは見ない) */
  readonly dirty: boolean;
};

const shortSha = (sha: string) => sha.slice(0, 7);

/**
 * 貼ってはいけない作業ツリーの状態。空なら貼ってよい。
 *
 * 手元のバンドル (`dist/userscript.js`) は最後に `npm run build:userscript` を走らせた時点のもので、
 * 検査はどのコミットから作ったかを知らない。**`HEAD` が最新の main であること**で、「古いバンドルを貼る」を防ぐ (#138)
 */
export function worktreeProblems(state: WorktreeState): string[] {
  const problems: string[] = [];
  if (state.head !== state.originMain) {
    problems.push(
      `HEAD (${shortSha(state.head)}) が origin/main (${shortSha(state.originMain)}) と同じコミットではない。` +
        "古いバンドルを貼ると、配布ページを古い版に戻したり、修正が届いていないのに「一致している」と成功して見えたりする。" +
        "最新の main に切り替えて `npm run build:userscript` で作り直してから貼る。" +
        "意図して別のコミットを貼るとき (差し戻しなど) は `--allow-stale` を付ける",
    );
  }
  if (state.dirty) {
    problems.push(
      "追跡しているファイルに未コミットの変更がある。バンドルがコミットと一致しなくなるので、コミットするか戻してから貼る。" +
        "意図して貼るときは `--allow-stale` を付ける",
    );
  }
  return problems;
}

/** `git worktree list --porcelain` から worktree のパスを取り出す (`prunable` の行も含めて全部) */
export function worktreePaths(porcelain: string): string[] {
  return porcelain
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

/** ほかの worktree の `dist/` に残っている途中の記録 (#214) */
export type StrayState = {
  readonly worktree: string;
  readonly path: string;
  readonly page: string;
  readonly modified: Date;
};

/**
 * ほかの worktree に残った途中の記録を、止めるものと知らせるものに分ける (#214)。
 *
 * 途中の記録は `dist/` にあるので worktree ごとにしか見えず、別の worktree から貼ると気付かない
 * (2026-09-29 の残骸に 8 日気付かなかった)。
 * - **これから貼るページと同じ**なら止める。そのページには中途半端な行が残っていて、記録の無いこちらでは続きから再開できない
 * - **別のページ**なら知らせるだけ。止めると、古い `b-<build>` の残骸 1 つで以後の配布が全部止まる
 */
export function strayStates(
  found: readonly StrayState[],
  page: string,
): { blocking: string[]; notices: string[] } {
  const blocking: string[] = [];
  const notices: string[] = [];
  for (const state of found) {
    const where = `${state.path} (${state.modified.toISOString()})`;
    if (state.page === page) {
      blocking.push(
        `${page} は別の worktree で貼りかけのまま止まっている: ${where}。` +
          `ページに中途半端な行が残っているので、その worktree (${state.worktree}) で同じコマンドを打って続きから再開する。` +
          "再開しないなら、Cosense でページを確かめて残骸を消してから、その記録を消す",
      );
    } else {
      notices.push(
        `注意: 別の worktree に ${state.page} の途中の記録が残っている: ${where}。` +
          `${state.page} に中途半端な行が残っているかもしれない (再開はその worktree (${state.worktree}) で同じコマンドを打つ)`,
      );
    }
  }
  return { blocking, notices };
}

export type Args =
  | {
      readonly command: "build";
      readonly bundlePath: string | undefined;
      readonly allowStale: boolean;
    }
  | {
      readonly command: "point";
      readonly pointer: string;
      /** 省略したら手元のバンドルの build */
      readonly target: string | undefined;
      /** ポインタのページが無ければ作る。綴り違いで公開ページを作らないよう、明示したときだけ */
      readonly create: boolean;
      readonly allowStale: boolean;
    };

/**
 * `build [bundle] [--allow-stale]` / `point <pointer> [b-<build>] [--create] [--allow-stale]`。
 * **知らないサブコマンドとフラグは断る** (綴り違いで検査を外したつもりになるのを防ぐ)
 */
export function parseArgs(argv: readonly string[]): Args {
  const [command, ...rest] = argv;
  const positional: string[] = [];
  const flags = new Set<string>();
  const known = command === "point" ? ["--allow-stale", "--create"] : ["--allow-stale"];
  for (const arg of rest) {
    if (!arg.startsWith("--")) {
      positional.push(arg);
    } else if (known.includes(arg)) {
      flags.add(arg);
    } else {
      throw new PreflightError(`知らないフラグ: ${arg} (使えるのは ${known.join(" ")})`);
    }
  }
  const allowStale = flags.has("--allow-stale");
  if (command === "build") {
    if (positional.length > 1) {
      throw new PreflightError(`build に渡せるのはバンドルのパスだけ: ${positional.join(" ")}`);
    }
    return { command, bundlePath: positional[0], allowStale };
  }
  if (command === "point") {
    const [pointer, target, ...extra] = positional;
    if (pointer === undefined || extra.length > 0) {
      throw new PreflightError(
        "point <pointer> [b-<build>] の形で渡す (例: npm run paste:point -- v1)",
      );
    }
    // ビルドのページをポインタにすると、不変のはずの本体を書き換えてしまう
    if (BUILD_PAGE.test(pointer)) {
      throw new PreflightError(`${pointer} はビルドのページ。ポインタにはしない`);
    }
    if (target !== undefined && !BUILD_PAGE.test(target)) {
      throw new PreflightError(`行き先はビルドのページ (b-<12 桁>) にする: ${target}`);
    }
    return { command, pointer, target, create: flags.has("--create"), allowStale };
  }
  throw new PreflightError(
    `サブコマンドを渡す: build か point (受け取ったもの: ${command ?? "なし"})`,
  );
}

const COSENSE_SETUP =
  "cosense CLI を使えるようにして、Personal Access Token を設定する。\n" +
  "  - 入れる: `npm install -g @helpfeel/cosense-cli` (fnm など Node の版ごとにグローバルが分かれる環境では、Node を上げると見えなくなる)\n" +
  "  - または、Claude Code の cosense-cli プラグインに同梱されている `bin/cosense` を PATH に足す\n" +
  "  - ログイン: `cosense login https://scrapbox.io`";

/**
 * `cosense` を呼んだ失敗が「使える状態になっていない」ことによるものなら、案内の文面を返す。
 * それ以外 (503 など) は `undefined` — 試し直しの対象を横取りしない
 */
export function explainCosenseFailure(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const { code, message, stderr } = error as {
    code?: unknown;
    message?: unknown;
    stderr?: unknown;
  };
  if (code === "ENOENT") {
    return `cosense が PATH に見つからない。\n${COSENSE_SETUP}`;
  }
  const text = `${typeof message === "string" ? message : ""}\n${typeof stderr === "string" ? stderr : ""}`;
  if (text.includes("No Personal Access Token")) {
    return `cosense の Personal Access Token が無い。\n${COSENSE_SETUP}`;
  }
  return undefined;
}

/**
 * 貼らずに済むか。**本体が一致し、ページ冒頭に同じ指紋が付いているときだけ**。
 *
 * 本体の比較 (`check-distribution.sh`) は指紋の行を除くので、指紋が付く前に貼ったページや、
 * 指紋の行だけ消されたページも「一致」になる。そのままにすると、ページを見てもどのコードか分からないので貼り直す。
 * 指紋の `commit` だけが違うのは貼り直さない — コードは同じで、指紋の `build` も同じ
 */
export function alreadyPasted(input: {
  readonly bodyMatches: boolean;
  /** 前回の途中経過がある。切り替えた後に止まると、配信物は一致しても古い行が残っている */
  readonly resuming: boolean;
  readonly page: Page;
  readonly bundleText: string;
}): boolean {
  if (!input.bodyMatches || input.resuming) {
    return false;
  }
  const title = input.page.lines.findIndex((line) => line.text === SCRIPT_TITLE);
  const first = input.page.lines[title + 1]?.text;
  if (title === -1 || first === undefined || !inCodeBlock(first)) {
    return false;
  }
  const pasted = parseFingerprint(first.slice(INDENT.length));
  return pasted !== undefined && pasted.build === parseFingerprint(input.bundleText)?.build;
}

// ---- ここから下は CLI (ネットワークとファイルを触る) ----

async function cosense(args: readonly string[], stdin?: string): Promise<string> {
  const child = execFile("cosense", [...args], { maxBuffer: 64 * 1024 * 1024 });
  if (stdin !== undefined) {
    child.child.stdin?.end(stdin);
  }
  try {
    const { stdout } = await child;
    return stdout;
  } catch (error) {
    // 使える状態でないだけなら、何をすればよいかを出す (#137)。そうなるのは最初の呼び出しなので、何も書き込んでいない
    const explanation = explainCosenseFailure(error);
    throw explanation === undefined ? error : new PreflightError(explanation);
  }
}

async function git(...args: string[]): Promise<string> {
  const { stdout } = await execFile("git", args);
  return stdout.trim();
}

/** `git fetch` のあとの作業ツリーの状態 (#138)。取得できなければ、何をすればよいかを添えて止める */
async function inspectWorktree(): Promise<WorktreeState> {
  try {
    await git("fetch", "origin", "main");
  } catch (error) {
    throw new PreflightError(
      `origin/main を取得できなかった (${error instanceof Error ? error.message : String(error)})。` +
        "通信を確かめるか、意図して貼るなら `--allow-stale` を付ける",
    );
  }
  return {
    head: await git("rev-parse", "HEAD"),
    originMain: await git("rev-parse", "origin/main"),
    dirty: (await git("status", "--porcelain", "--untracked-files=no")) !== "",
  };
}

function field(output: string, name: string): string | undefined {
  return output
    .split("\n")
    .find((line) => line.startsWith(`${name}:`))
    ?.slice(name.length + 1)
    .trim();
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 試し直せば通りうる失敗か。**直らない失敗 (400 / 401 / 403 / 404 / 422) はすぐ止める** —
 * 待っても通らず、1 分待たせるだけになる。それ以外 (5xx・HTML のエラーページ・通信の失敗) は試し直す。
 * 409 `NotFastForward` は preview から作り直せば通るので試し直す側
 */
export function isRetryable(message: string): boolean {
  return !/\bHTTP (400|401|403|404|422)\b/.test(message);
}

/** 間隔を伸ばしながら試し直す (#166)。試し直さない失敗と、試し尽くした失敗は投げる */
export async function withRetries(
  task: () => Promise<void>,
  label: string,
  deps: {
    readonly log: (message: string) => void;
    readonly wait: (ms: number) => Promise<unknown>;
    readonly waits?: readonly number[];
  },
): Promise<void> {
  const waits = deps.waits ?? RETRY_WAITS_MS;
  const attempts = waits.length + 1;
  for (let attempt = 1; ; attempt++) {
    try {
      await task();
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!isRetryable(message)) {
        throw new Error(`${label}: 試し直しても通らない失敗 — ${message.slice(0, 300)}`);
      }
      const delay = waits[attempt - 1];
      if (delay === undefined) {
        throw new Error(`${label}: ${attempts} 回試して通らなかった — ${message.slice(0, 300)}`);
      }
      deps.log(
        `  ${label}: ${attempt}/${attempts} 回目が失敗、${delay / 1000} 秒後に試し直す (${message.slice(0, 120)})`,
      );
      await deps.wait(delay);
    }
  }
}

function makeApply(pageId: string, log: (message: string) => void) {
  return async (ops: readonly Op[], label: string) => {
    const payload = JSON.stringify({ ops });
    await withRetries(
      async () => {
        const preview = await cosense(["previewEdit", PROJECT_URL, pageId], payload);
        const previewId = field(preview, "previewId");
        if (previewId === undefined) {
          throw new Error(`previewId を読めなかった: ${preview.slice(0, 200)}`);
        }
        const submitted = await cosense(["submitEdit", PROJECT_URL, previewId]);
        log(`  ${label}: ok (${payload.length} バイト, commit ${field(submitted, "commitId")})`);
      },
      label,
      { log, wait },
    );
  };
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

type State = Progress & {
  readonly page: string;
  readonly pageId: string;
  readonly bundleSha: string;
};

async function readState(path: string): Promise<State | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as State;
  } catch {
    return undefined;
  }
}

const STATE_FILE = /^paste-(.+)\.state\.json$/;

/** 自分以外の worktree の `dist/paste-*.state.json` を集める (#214)。消えた worktree は飛ばす */
async function findStrayStates(): Promise<StrayState[]> {
  const self = await realpath(await git("rev-parse", "--show-toplevel"));
  const found: StrayState[] = [];
  for (const worktree of worktreePaths(await git("worktree", "list", "--porcelain"))) {
    const resolved = await realpath(worktree).catch(() => undefined);
    if (resolved === undefined || resolved === self) {
      continue;
    }
    const files = await readdir(join(resolved, "dist")).catch(() => [] as string[]);
    for (const file of files) {
      const matched = STATE_FILE.exec(file);
      if (matched === null) {
        continue;
      }
      const path = join(resolved, "dist", file);
      const state = await readState(path);
      const modified = (await stat(path)).mtime;
      found.push({ worktree: resolved, path, page: state?.page ?? matched[1] ?? file, modified });
    }
  }
  return found;
}

/** `page` を貼る前に、ほかの worktree の途中の記録を見る。同じページなら止め、別のページなら知らせる (#214) */
async function checkStrayStates(page: string, log: (message: string) => void): Promise<void> {
  const { blocking, notices } = strayStates(await findStrayStates(), page);
  for (const notice of notices) {
    log(notice);
  }
  if (blocking.length > 0) {
    throw new PreflightError(blocking.join("\n"));
  }
}

type FetchedPage = Page & { persistent?: boolean };

const readPage = async (name: string): Promise<FetchedPage> =>
  JSON.parse(await cosense(["readPage", `${PROJECT_URL}/${name}`])) as FetchedPage;

/** 新しいページを作る (`previewEdit --new`)。1 行目が題 */
async function createPage(body: string, log: (message: string) => void): Promise<void> {
  await withRetries(
    async () => {
      const preview = await cosense(["previewEdit", "--new", PROJECT_URL], body);
      const previewId = field(preview, "previewId");
      if (previewId === undefined) {
        throw new Error(`previewId を読めなかった: ${preview.slice(0, 200)}`);
      }
      await cosense(["submitEdit", PROJECT_URL, previewId]);
    },
    "ページを作る",
    { log, wait },
  );
}

/** 作業ツリーが最新の main か (#138)。`--allow-stale` なら見ない */
async function preflight(allowStale: boolean): Promise<void> {
  if (!allowStale) {
    const problems = worktreeProblems(await inspectWorktree());
    if (problems.length > 0) {
      throw new PreflightError(problems.join("\n"));
    }
  }
  await cosense(["--version"]);
}

/**
 * `name` の `code:script.js` を `text` に差し替える。途中で止まっても同じコマンドで続きから再開する。
 * **`fetched` は差し替える前のページ** (消す行はここからだけ決める。#105)
 */
async function replaceCode(
  name: string,
  fetched: Page,
  text: string,
  log: (message: string) => void,
): Promise<void> {
  const statePath = `dist/paste-${name}.state.json`;
  const previous = await readState(statePath);
  const bundleSha = sha256(text);
  let resume: State | undefined;
  if (previous?.pageId === fetched.id && previous.page === name) {
    if (previous.bundleSha !== bundleSha) {
      throw new Error(
        `前回の途中経過 (${statePath}) が別の中身のもの。` +
          "ページに中途半端な行が残っているので、Cosense で確かめてから消す",
      );
    }
    // #166 より前の形 (宛先と古い見出しを持たない) からは続けられない
    if (
      !Array.isArray(previous.deleteIds) ||
      typeof previous.anchor !== "string" ||
      typeof previous.oldTitleId !== "string"
    ) {
      throw new Error(
        `前回の途中経過 (${statePath}) の形が古い。Cosense で確かめて手で直してからやり直す`,
      );
    }
    resume = previous;
    log(
      `前回の続きから (挿入 ${previous.inserts}・切り替え ${previous.swapped ? "済み" : "まだ"}・削除 ${previous.deletes} まで、消す行 ${previous.deleteIds.length})`,
    );
  }

  const remember = async (done: Progress) => {
    const state: State = { page: name, pageId: fetched.id, bundleSha, ...done };
    await writeFile(statePath, JSON.stringify(state));
  };

  log(`${name}: ${fetched.lines.length} 行 / 新しい中身 ${text.length} バイト`);
  await pasteBundle(fetched, text, {
    apply: makeApply(fetched.id, log),
    readPage: () => readPage(name),
    log,
    remember,
    ...(resume
      ? {
          resume: {
            anchor: resume.anchor,
            oldTitleId: resume.oldTitleId,
            deleteIds: resume.deleteIds,
            inserts: resume.inserts,
            swapped: resume.swapped === true,
            deletes: resume.deletes,
          },
        }
      : {}),
  });
  await rm(statePath, { force: true });
}

/** 本体をビルドごとのページ `b-<build>` に貼る。無ければ作る */
async function pasteBuild(bundlePath: string, log: (message: string) => void): Promise<void> {
  const bundleText = await readFile(bundlePath, "utf8");
  const name = buildPageName(bundleText);
  await checkStrayStates(name, log);
  const resuming = (await readState(`dist/paste-${name}.state.json`))?.page === name;

  let fetched = await readPage(name);
  if (fetched.persistent === false) {
    log(`${name} を作る`);
    await createPage(newBuildPageBody(name), log);
    fetched = await readPage(name);
    if (fetched.persistent === false) {
      throw new Error(`${name} を作ったはずが、まだ無い`);
    }
  } else {
    // 既にある。**中身が同じなら何もしない** (不変のページを貼り直さない)
    const check = await execFile("./scripts/check-distribution.sh", [name, bundlePath]).catch(
      (error: { code?: number; stdout?: string; stderr?: string }) => error,
    );
    if ("code" in check && check.code === 2) {
      throw new Error(`配信物を取得できなかった: ${check.stderr ?? ""}`);
    }
    if (alreadyPasted({ bodyMatches: !("code" in check), resuming, page: fetched, bundleText })) {
      log(`${name} は既に手元のバンドルと一致している。何もしない`);
      return;
    }
  }

  await replaceCode(name, fetched, bundleText, log);

  // 配信物と手元のバンドルを SHA-256 で突き合わせる (末尾の改行だけは Cosense 側に無い)
  const { stdout } = await execFile("./scripts/check-distribution.sh", [name, bundlePath]);
  log(stdout.trim());
  log(
    `次は \`npm run paste:point -- v1 ${name}\` で v1 を向ける (先に自分のページで ${name} を import して確かめる)`,
  );
}

/** ポインタ (`v1` など) を `target` への 1 行の import にする */
async function point(
  args: Extract<Args, { command: "point" }>,
  bundlePath: string,
  log: (message: string) => void,
): Promise<void> {
  const target = args.target ?? buildPageName(await readFile(bundlePath, "utf8"));
  await checkStrayStates(args.pointer, log);
  // **向ける前に行き先を確かめる。** 貼りかけ・手で書き換えたページに全利用者を向けない
  const targetPage = await readPage(target);
  const problem = buildPageProblem(
    target,
    targetPage.persistent === false ? undefined : targetPage,
  );
  if (problem !== undefined) {
    throw new PreflightError(problem);
  }

  const text = pointerText(target);
  const fetched = await readPage(args.pointer);
  if (fetched.persistent === false) {
    if (!args.create) {
      throw new PreflightError(
        `${args.pointer} がまだ無い。新しいポインタを作るなら --create を付ける (公開ページなので綴りを確かめる)`,
      );
    }
    log(`${args.pointer} を作って ${target} に向ける`);
    await createPage(newPointerPageBody(args.pointer, target), log);
  } else {
    const current = codeOf(fetched);
    if (current === text) {
      log(`${args.pointer} は既に ${target} を向いている。何もしない`);
      return;
    }
    const from = current === undefined ? undefined : parsePointer(current);
    log(`${args.pointer}: ${from ?? "(本体を直接持っている)"} → ${target}`);
    await replaceCode(args.pointer, fetched, `${text}\n`, log);
  }

  const after = await readPage(args.pointer);
  if (codeOf(after) !== text) {
    throw new Error(`${args.pointer} の中身が ${JSON.stringify(text)} になっていない`);
  }
  log(`OK: ${args.pointer} → ${target}`);
  // 手元のバンドルを向けたときは、配信物まで突き合わせる (ポインタを辿って本体を比べる)
  if (args.target === undefined) {
    const { stdout } = await execFile("./scripts/check-distribution.sh", [
      args.pointer,
      bundlePath,
    ]);
    log(stdout.trim());
  }
}

async function main(): Promise<void> {
  if (process.env.CI) {
    throw new Error("CI では走らせない (PAT を Secrets に置かない。ADR-0013 決定 3)");
  }
  const args = parseArgs(process.argv.slice(2));
  const log = (message: string) => console.log(message);

  // **配信物と比べるより前に確かめる。** 古い手元のバンドルが配布ページと一致して「何もしない」で終わると、
  // 修正が届いていないのに成功して見える (#138)。CLI が無いことも、配布ページを読む前に分かるようにする (#137)。
  // 行き先を名前で渡した point は手元のバンドルを使わない (差し戻しなど) ので、作業ツリーを見ない
  await preflight(args.allowStale || (args.command === "point" && args.target !== undefined));

  if (args.command === "build") {
    await pasteBuild(args.bundlePath ?? "dist/userscript.js", log);
  } else {
    await point(args, "dist/userscript.js", log);
  }
}

// CLI として起動したときだけ走らせる (テストから import しても何もしない)
if (process.argv[1]?.endsWith("paste-distribution.ts")) {
  main().catch((error: unknown) => {
    console.error(`NG: ${error instanceof Error ? error.message : String(error)}`);
    // 事前検査で止まったときは何も書き込んでいないので、再開の案内は出さない (#137)
    if (!(error instanceof PreflightError)) {
      console.error(
        "途中で止まったときは、**この worktree で**同じコマンドをもう一度走らせると続きから再開する " +
          `(${join(process.cwd(), "dist")}/paste-<page>.state.json に進み具合が残っている。` +
          "ほかの worktree からは続きを再開できず、ページに中途半端な行が残る)",
      );
    }
    process.exitCode = 1;
  });
}
