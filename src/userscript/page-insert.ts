/**
 * Cosense のページにカードの図の行を貼り続ける (ADR-0025・0029、design §9)。
 * **UserScript がページに書く唯一の機能。**
 *
 * **貼り先は 2 か所で、仕組みは同じ。** 違うのはパスと挿入位置だけ (`TARGETS`)。
 *
 * | | ページ | 位置 | タイトルだけのページ |
 * |---|---|---|---|
 * | `profile` | 自分のユーザー名のページ | cosense-grass を読み込むコードブロックの最後の行の直後。無ければ末尾 | 貼らない |
 * | `roster` | 固定タイトル `cosense-grass` のページ | 末尾 | 貼る (図が並ぶためのページなので。ADR-0029 決定 2) |
 *
 * - 開くたびに REST でそのページを読み、**そのプロジェクトの publicId を含む `/v1/g/<publicId>/card.svg` の行**があるかを見る。
 *   あれば何もしない (普段は GET 1 回で終わる)。オリジン・`l` / `u`・行の前後の文字は問わない (ADR-0025 決定 4)。
 *   **publicId は人ごとに違うので、`roster` では他人の行を自分の行として数えない**
 * - **ページを作らない。** 無ければ何もしない。`roster` は**そのページがあること自体がプロジェクト側のオプトイン**になる
 * - **不変条件: `_insert` だけを送り (既存の行を update も delete もしない)、コードブロックの外に入れる** (ADR-0025 決定 3)。
 *   中に入ると配信される script.js が変わり、SHA1 の承認ゲートで UserScript そのものが止まる (research §2)
 * - 親が古ければ (`NotFastForwardError`) 読み直して確かめ直す (最大 3 回)。タブどうしは Web Locks で直列にする (ADR-0025 決定 5)。
 *   **ロックの名前と「この読み込みで確かめた」印は貼り先ごとに分ける**
 * - **1 回のページ読み込みで、1 つのプロジェクトの 1 つの貼り先につき 1 回だけ** 確かめる。2 つの貼り先は直列に確かめ、**片方の失敗は他方を止めない**
 * - **行の URL には、自分のプロフィールページの `image` が Gyazo ならその ID を `i=` で添える** (ADR-0028)。非公開プロジェクトのアイコンは
 *   Worker が引けないので、ログイン中のブラウザが読んだものを渡す。追加の取得はしない。
 *   **`roster` でも手がかりはプロフィールページから取る** — そのページの `image` は誰かのカードの図なので使えない (ADR-0029 決定 4)
 * - **URL・publicId・ページの中身はログに出さない** (`graph-dialog.ts` と同じ方針)
 *
 * commit とメタデータの形は `@cosense/std` (GitHub takker99/scrapbox-userscript-std) を 2026-10-07 に読んで合わせた。
 * - `websocket/push.ts` — commit は `{kind: "page", projectId, pageId, parentId, userId, changes, cursor: null, freeze: true}`
 * - `websocket/diffToChanges.ts` — 挿入は `{_insert: <この行の前に入れる行の id か "_end">, lines: {id, text}}`
 * - `websocket/id.ts` — 新しい行の id (`createNewLineId`)
 * - `websocket/makeChanges.ts` と `getPageMetadataFromLines.ts` — メタデータの差分。本文の差分の後に、変わったものだけを
 *   `title` / `links` / `projectLinks` / `icons` / `image` / `descriptions` / `files` / `helpfeels` / `infoboxDefinition` の順で足し、
 *   最後に `linesCount` と `charsCount` を必ず足す
 * - 行の区切り (コードブロック・テーブル) は `@progfay/scrapbox-parser` の `block/Pack.ts` (`std` が使うパーサ)
 *
 * カードの行が変えうるメタデータは `image` / `descriptions` / `linesCount` / `charsCount` だけ。画像の行は
 * リンク (`links` / `projectLinks`)・アイコン・ファイル (`scrapbox.io/files/…` ではない)・helpfeel・infobox を足さない。
 */
import type { CommitResult } from "./cosense-socket.ts";
import { gyazoIdOf } from "./icon.ts";
import type { DeviceStore } from "./keys.ts";
import { DISTRIBUTION_PATH, ME_PATH } from "./sensor.ts";
import { cardLine, cardUrl, graphIds } from "./worker-origin.ts";

/** 読み直して確かめ直す回数の上限 (ADR-0025 決定 5) */
export const MAX_ATTEMPTS = 3;

/** ページの末尾に足すときの `_insert` の値 */
export const END = "_end";

/** ページの 1 行。REST `/api/pages/:project/:title` の `lines[]` のうち使うもの */
export type PageLine = { readonly id: string; readonly text: string };

/** REST `/api/pages/:project/:title` のうち使うもの (research §4) */
export type ProfilePage = {
  readonly id: string;
  /** 最新の commit。commit の `parentId` にする */
  readonly commitId: string;
  /** まだ保存されていないページは false (REST はそれでも 200 を返す) */
  readonly persistent: boolean;
  readonly image: string | null;
  readonly descriptions: readonly string[];
  /** 先頭はタイトル行 */
  readonly lines: readonly PageLine[];
};

/** 送る変更。**`_update` と `_delete` は型にも持たない** (決定 3) */
type InsertChange = {
  readonly _insert: string;
  readonly lines: { readonly id: string; readonly text: string };
};
type MetadataChange =
  | { readonly image: string | null }
  | { readonly descriptions: readonly string[] }
  | { readonly linesCount: number }
  | { readonly charsCount: number };

export type PageCommit = {
  readonly kind: "page";
  readonly parentId: string;
  readonly changes: readonly [InsertChange, ...MetadataChange[]];
  readonly cursor: null;
  readonly pageId: string;
  readonly userId: string;
  readonly projectId: string;
  readonly freeze: true;
};

/** 足す位置。`before` の行の前に入る (`_end` なら末尾)。`index` は足した後のその行の位置 */
export type InsertPoint = { readonly before: string; readonly index: number };

/** 貼り先 (ADR-0029)。**仕組みは同じで、パスと挿入位置の規則だけが違う** */
export type TargetKind = "profile" | "roster";

/** プロジェクト全員のカードが並ぶページのタイトル (ADR-0029 決定 2)。配布プロジェクトとページメニューの名乗りと同じ */
export const ROSTER_TITLE = "cosense-grass";

/** 貼り先ごとの違い。`pagePath` の `user` は自分の Cosense のユーザー名 */
const TARGETS: Record<
  TargetKind,
  {
    readonly pagePath: (project: string, user: string) => string;
    /** ログに出す名乗り。**URL も publicId も含めない** */
    readonly label: string;
  }
> = {
  profile: {
    pagePath: (project, user) =>
      `/api/pages/${encodeURIComponent(project)}/${encodeURIComponent(user)}`,
    label: "プロフィールページ",
  },
  roster: {
    pagePath: (project) => `/api/pages/${encodeURIComponent(project)}/${ROSTER_TITLE}`,
    label: "プロジェクト全員のページ",
  },
};

/** カードの図の URL のうち、publicId で決まる部分。**オリジンとクエリは問わない** (決定 4) */
function cardPathOf(publicId: string): string {
  return `/v1/g/${publicId}/card.svg`;
}

/** そのプロジェクトのカードの図の行がもうあるか。ほかのプロジェクトや合算のカードは数えない (publicId が違う) */
export function hasCardLine(lines: readonly PageLine[], publicId: string): boolean {
  const path = cardPathOf(publicId);
  return lines.some((line) => line.text.includes(path));
}

/** 行の字下げ。パーサと同じく先頭の空白類の長さ (`block/Row.ts`) */
function indentOf(text: string): number {
  return /^\s+/.exec(text)?.[0].length ?? 0;
}

/** タイトルを除いた行のまとまり。`end` は含まない */
type Pack = {
  readonly kind: "code" | "table" | "line";
  readonly start: number;
  end: number;
  readonly indent: number;
};

/**
 * 行をまとまりに分ける (`@progfay/scrapbox-parser` の `block/Pack.ts` と同じ規則)。
 * `code:` / `table:` で始まる行から、**それより深く字下げされた行が続く間**が 1 つのブロック。空行で終わる
 */
function packsOf(lines: readonly PageLine[]): Pack[] {
  const packs: Pack[] = [];
  for (let i = 1; i < lines.length; i++) {
    const text = lines[i]?.text ?? "";
    const indent = indentOf(text);
    const last = packs.at(-1);
    if (last !== undefined && last.kind !== "line" && indent > last.indent) {
      last.end = i + 1;
      continue;
    }
    const kind = /^\s*code:/.test(text) ? "code" : /^\s*table:/.test(text) ? "table" : "line";
    packs.push({ kind, start: i, end: i + 1, indent });
  }
  return packs;
}

/**
 * カードの行を足す位置 (ADR-0025 決定 2、ADR-0029 決定 2)。
 *
 * - `profile`: cosense-grass を読み込むコードブロック (中の行が `/api/code/cosense-grass/` を含む) の最後の行の直後。
 *   そのブロックが無ければ末尾。**タイトルの直後 (最上部) には置かない** — 利用者が書いた自己紹介を押し下げないため。
 *   ページがタイトルの 1 行だけなら末尾がタイトルの直後になるので、足さない (`undefined`)。
 *   導入済みならプロフィールページには import のコードブロックがあるはずで、ここに来るのは読み直しの間に消されたときくらい
 * - `roster`: **必ず末尾。タイトルの 1 行だけのページにも足す** (図が並ぶためのページなので)
 *
 * **行は字下げしないので、末尾がコードブロックのページでもブロックの外に入る** (ADR-0025 決定 3)。
 */
export function insertionPoint(
  lines: readonly PageLine[],
  kind: TargetKind = "profile",
): InsertPoint | undefined {
  // タイトルが無いページ (ありえないが、形が違う応答を読んだとき) には足さない
  if (lines.length === 0) {
    return undefined;
  }
  if (kind === "profile") {
    const block = packsOf(lines).find(
      (pack) =>
        pack.kind === "code" &&
        lines.slice(pack.start + 1, pack.end).some((line) => line.text.includes(DISTRIBUTION_PATH)),
    );
    if (block !== undefined) {
      return { before: lines[block.end]?.id ?? END, index: block.end };
    }
    if (lines.length < 2) {
      return undefined;
    }
  }
  return { before: END, index: lines.length };
}

/**
 * 新しい行の id。`@cosense/std` の `websocket/id.ts` の `createNewLineId` と同じ形
 * (秒の 16 進 8 桁 + userId の末尾 6 桁 + `0000` + 乱数の 16 進を 8 桁に詰めたもの)
 */
export function newLineId(userId: string, now: Date, random: () => number): string {
  const zero = (n: string) => n.padStart(8, "0");
  const time = Math.floor(now.getTime() / 1000).toString(16);
  const rand = Math.floor(0xfffffe * random()).toString(16);
  return `${zero(time).slice(-8)}${userId.slice(-6)}0000${zero(rand)}`;
}

/**
 * ページの `image` が指す画像を本文の中で探すための手がかり。
 * `image` は本文の URL から形を変えて作られる (Gyazo は `/raw` が付く、YouTube はサムネの URL になる。research §3)
 */
function imageKeyOf(image: string): string {
  return (
    /gyazo\.com\/([0-9a-f]{32})/.exec(image)?.[1] ??
    /i\.ytimg\.com\/vi\/([^/]+)\//.exec(image)?.[1] ??
    /\/files\/([0-9a-f]{24})/.exec(image)?.[1] ??
    image
  );
}

/**
 * 足した後の `image`。**変わらなければ `undefined`** (差分に入れない)。
 *
 * ページの `image` は本文の最初の画像 (タイトル・コードブロック・テーブルの中は除く。research §3)。
 * - 画像が無いページでは、カードの図が最初の画像になる
 * - 今の画像の行が足す位置より後ろにあれば、カードの図が最初の画像になる
 * - **今の画像の行が見つからなければ変えない。** 誤ってサムネを差し替えるより、変えずに残す方を選ぶ
 *   (本体が次にページを保存するときに計算し直す)
 */
function imageAfter(page: ProfilePage, at: number, src: string): string | undefined {
  if (page.image === null) {
    return src;
  }
  const key = imageKeyOf(page.image);
  const found = packsOf(page.lines).find(
    (pack) => pack.kind === "line" && page.lines[pack.start]?.text.includes(key),
  );
  if (found === undefined || found.start < at) {
    return undefined;
  }
  return src;
}

/** 説明 (`descriptions`) は本文の先頭 5 つ。`getPageMetadataFromLines.ts` と同じ */
const MAX_DESCRIPTIONS = 5;
const MAX_DESCRIPTION_LENGTH = 200;

/**
 * 足した後の `descriptions`。**変わらなければ `undefined`**。
 *
 * 説明は、タイトルの後の中身のある行とコードブロックを上から 5 つ (テーブルと空行は数えない)。
 * 足す位置より前に 5 つ以上あれば変わらない。前にある数が今の説明の数より多いときは、数え方が本体と食い違っているので変えない
 */
function descriptionsAfter(
  page: ProfilePage,
  at: number,
  text: string,
): readonly string[] | undefined {
  const before = packsOf(page.lines).filter(
    (pack) =>
      pack.end <= at &&
      (pack.kind === "code" ||
        (pack.kind === "line" && (page.lines[pack.start]?.text ?? "").trim() !== "")),
  ).length;
  if (before >= MAX_DESCRIPTIONS || before > page.descriptions.length) {
    return undefined;
  }
  return [
    ...page.descriptions.slice(0, before),
    text.trim().slice(0, MAX_DESCRIPTION_LENGTH),
    ...page.descriptions.slice(before),
  ].slice(0, MAX_DESCRIPTIONS);
}

/**
 * カードの行を 1 つ足す commit を組み立てる。**変更は `_insert` 1 つとメタデータの差分だけ** (決定 3)。
 * `text` は貼る行、`src` はその行の画像の URL (ページの `image` になりうる)
 */
export function buildCommit(input: {
  readonly page: ProfilePage;
  readonly point: InsertPoint;
  readonly text: string;
  readonly src: string;
  readonly lineId: string;
  readonly userId: string;
  readonly projectId: string;
}): PageCommit {
  const { page, point, text } = input;
  const after = [
    ...page.lines.slice(0, point.index).map((line) => line.text),
    text,
    ...page.lines.slice(point.index).map((line) => line.text),
  ];
  const metadata: MetadataChange[] = [];
  const image = imageAfter(page, point.index, input.src);
  if (image !== undefined && image !== page.image) {
    metadata.push({ image });
  }
  const descriptions = descriptionsAfter(page, point.index, text);
  if (descriptions !== undefined) {
    metadata.push({ descriptions });
  }
  metadata.push(
    { linesCount: after.length },
    // 文字数はコードポイントで数える (`[...line].length`)
    { charsCount: after.reduce((sum, line) => sum + [...line].length, 0) },
  );
  return {
    kind: "page",
    parentId: page.commitId,
    changes: [{ _insert: point.before, lines: { id: input.lineId, text } }, ...metadata],
    cursor: null,
    pageId: page.id,
    userId: input.userId,
    projectId: input.projectId,
    freeze: true,
  };
}

/** REST の応答からページを読む。形が違えば `undefined` */
export function parsePage(text: string): ProfilePage | undefined {
  const json = parseJson(text);
  if (!isObject(json) || typeof json.id !== "string" || typeof json.commitId !== "string") {
    return undefined;
  }
  if (!Array.isArray(json.lines)) {
    return undefined;
  }
  const lines: PageLine[] = [];
  for (const line of json.lines) {
    if (!isObject(line) || typeof line.id !== "string" || typeof line.text !== "string") {
      return undefined;
    }
    lines.push({ id: line.id, text: line.text });
  }
  const descriptions = Array.isArray(json.descriptions)
    ? json.descriptions.filter((d): d is string => typeof d === "string")
    : [];
  return {
    id: json.id,
    commitId: json.commitId,
    persistent: json.persistent !== false,
    image: typeof json.image === "string" ? json.image : null,
    descriptions,
    lines,
  };
}

/** REST の応答から `id` を読む (`/api/users/me` と `/api/projects/:project`)。未ログインなどで無ければ `undefined` */
function idOf(text: string | undefined): string | undefined {
  const json = text === undefined ? undefined : parseJson(text);
  return isObject(json) && typeof json.id === "string" && json.id !== "" ? json.id : undefined;
}

export type PageInsertDependencies = {
  readonly keys: Pick<DeviceStore, "read">;
  /** Cosense のユーザー名 (`scrapbox.User.name`)。**未ログインなら `undefined`** */
  readonly userName: () => string | undefined;
  /**
   * 同一オリジンのパスを読む (`sensor.ts` と同じ約束)。**成功でなければ `undefined`** (404 = ページが無い)、
   * 通信の失敗は例外。読み直しで古い版を掴まないよう、本番はキャッシュを使わない
   */
  readonly fetchText: (path: string) => Promise<string | undefined>;
  readonly sendCommit: (commit: PageCommit) => Promise<CommitResult>;
  /** 本番は Web Locks、無ければそのまま走らせる */
  readonly withLock: <T>(name: string, run: () => Promise<T>) => Promise<T>;
  readonly now: () => Date;
  readonly random: () => number;
  /** 貼ったことを知らせる。URL や publicId は渡さない */
  readonly log: (message: string) => void;
  /** 貼れなかった理由の種類だけを渡す */
  readonly warn: (message: string) => void;
};

type InsertOutcome =
  | "not-enrolled"
  | "not-logged-in"
  /** このページ読み込みで、この貼り先はもう確かめた */
  | "already-checked"
  /** ページが無い・まだ保存されていない (`roster` なら、そのプロジェクトは参加していない) */
  | "no-page"
  | "present"
  /** 最上部にしか置けない (タイトルだけのプロフィールページ) */
  | "no-position"
  | "inserted"
  /** 読み直しても親が古いまま (上限に達した) */
  | "conflict"
  | "failed";

/** 貼り先ごとの結果。**片方の失敗は他方を止めない** */
type InsertOutcomes = Record<TargetKind, InsertOutcome>;

export type PageInserter = {
  /** **そのプロジェクトに導入済みのときだけ呼ぶ** (呼ぶ側が判定する。index.ts) */
  ensure(project: string): Promise<InsertOutcomes>;
};

export function createPageInserter(deps: PageInsertDependencies): PageInserter {
  const checked = new Set<string>();

  return {
    async ensure(project) {
      const both = (outcome: InsertOutcome): InsertOutcomes => ({
        profile: outcome,
        roster: outcome,
      });
      let uid: string;
      try {
        const device = await deps.keys.read();
        if (device.kind !== "found") {
          return both("not-enrolled");
        }
        uid = device.record.uid;
      } catch {
        return both("not-enrolled");
      }
      const user = deps.userName();
      if (user === undefined || user === "") {
        return both("not-logged-in");
      }
      const { publicId } = await graphIds(uid, project);
      // **自分の id とプロジェクトの id は、2 つの貼り先で 1 回だけ引く** (commit に要る)
      let ids: { userId: string; projectId: string } | undefined;
      const resolveIds = async () => (ids ??= await idsOf(project, deps));

      const run = async (kind: TargetKind, icon: string | undefined) => {
        const target = TARGETS[kind];
        const key = `${project}:${kind}`;
        if (checked.has(key)) {
          return { outcome: "already-checked" as InsertOutcome, icon };
        }
        // **失敗しても印を付ける。** 同じ読み込みで何度も試さない (次にページを開いたときに試し直す)
        checked.add(key);
        try {
          const result = await deps.withLock(`cosense-grass:${kind}:${project}`, () =>
            insertIfMissing({
              pagePath: target.pagePath(project, user),
              kind,
              publicId,
              names: { project, user },
              icon,
              resolveIds,
              deps,
            }),
          );
          if (result.outcome === "inserted") {
            deps.log(`${target.label}にカードの図を貼りました`);
          } else if (result.outcome === "conflict") {
            deps.warn(`${target.label}が続けて更新されていたので、カードの図を貼りませんでした`);
          }
          return result;
        } catch {
          deps.warn(`${target.label}を確かめられませんでした`);
          return { outcome: "failed" as InsertOutcome, icon };
        }
      };

      // **プロフィールページを先に確かめる。** その読みで分かったアイコンの手がかりを全員のページへ渡す (ADR-0029 決定 4)
      const profile = await run("profile", undefined);
      const roster = await run("roster", profile.icon);
      return { profile: profile.outcome, roster: roster.outcome };
    },
  };
}

async function insertIfMissing(input: {
  readonly pagePath: string;
  readonly kind: TargetKind;
  readonly publicId: string;
  readonly names: { readonly project: string; readonly user: string };
  /** 渡されたアイコンの手がかり (`roster`)。`profile` は読んだページから自分で作る */
  readonly icon: string | undefined;
  readonly resolveIds: () => Promise<{ userId: string; projectId: string } | undefined>;
  readonly deps: PageInsertDependencies;
}): Promise<{ readonly outcome: InsertOutcome; readonly icon: string | undefined }> {
  const { pagePath, kind, publicId, deps } = input;
  let icon = input.icon;
  const done = (outcome: InsertOutcome) => ({ outcome, icon });

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const body = await deps.fetchText(pagePath);
    const page = body === undefined ? undefined : parsePage(body);
    // **ページを作らない。** 無いページに足すと新しいページができてしまう
    if (page === undefined || !page.persistent) {
      return done("no-page");
    }
    // **アイコンの手がかりは、プロフィールページの `image` から取る** (ADR-0028・0029 決定 4)。非公開プロジェクトでは Worker が
    // アイコンを引けないので、ここで読めるログイン中のブラウザが渡す。追加の取得は要らない。
    // 読み直したページで作り直す (画像が替わっていてもその版に合う)
    if (kind === "profile") {
      icon = gyazoIdOf(page.image);
    }
    if (hasCardLine(page.lines, publicId)) {
      return done("present");
    }
    const names = { ...input.names, icon };
    const text = cardLine(publicId, names);
    const src = cardUrl(publicId, names);
    const point = insertionPoint(page.lines, kind);
    if (point === undefined) {
      return done("no-position");
    }
    const ids = await input.resolveIds();
    if (ids === undefined) {
      deps.warn("Cosense のユーザーかプロジェクトを読めなかったので、カードの図を貼りませんでした");
      return done("failed");
    }
    const result = await deps.sendCommit(
      buildCommit({
        page,
        point,
        text,
        src,
        lineId: newLineId(ids.userId, deps.now(), deps.random),
        ...ids,
      }),
    );
    if (result.kind === "committed") {
      return done("inserted");
    }
    // 親が古い: ほかの編集が先に入った。読み直して、行があるかから確かめ直す
    if (result.kind === "rejected" && result.name.includes("NotFastForward")) {
      continue;
    }
    deps.warn(
      `${TARGETS[kind].label}にカードの図を貼れませんでした (${result.kind === "rejected" ? nameOf(result.name) : result.reason})`,
    );
    return done("failed");
  }
  return done("conflict");
}

/** 自分の id とプロジェクトの id (commit に要る。research §4)。どちらかが読めなければ `undefined` */
async function idsOf(
  project: string,
  deps: Pick<PageInsertDependencies, "fetchText">,
): Promise<{ userId: string; projectId: string } | undefined> {
  const [me, info] = await Promise.all([
    deps.fetchText(ME_PATH),
    deps.fetchText(`/api/projects/${encodeURIComponent(project)}`),
  ]);
  const userId = idOf(me);
  const projectId = idOf(info);
  return userId !== undefined && projectId !== undefined ? { userId, projectId } : undefined;
}

/** サーバのエラーの名前をログに出す形に絞る (想定外の長い文字列を出さない) */
function nameOf(name: string): string {
  return /^\w{1,64}$/.test(name) ? name : "error";
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
