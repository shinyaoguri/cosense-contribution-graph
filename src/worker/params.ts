import { fromEpochDay, toEpochDay } from "../shared/epoch-day.ts";
import { CELLS, type Cell, type GrassForm, SPANS, type Span } from "../shared/grass.ts";
import { isValidGyazoId } from "../shared/gyazo-id.ts";
import { isValidProjectName, isValidUserName } from "../shared/project-name.ts";
import type { FormLinks, Lang, Mode } from "./graph/grass.ts";
import { DEFAULT_SCHEME, isSchemeName, type SchemeName, type Theme } from "./graph/scheme.ts";

/**
 * 画像に描くプロジェクト名 (`?l=`。Issue #119、ADR-0007 決定 2 の再改訂)。
 *
 * **サーバは保存しない。** 描くときにだけ受け取り、`isValidProjectName` を通ったものだけ返す。
 * 形が外れていれば `undefined` — **描かないだけで 400 にはしない** (画像として読まれるので、
 * エラーにしても壊れた画像になるだけ。ほかのパラメータと同じ扱い)。
 */
export function parseLabel(search: URLSearchParams): string | undefined {
  const raw = search.get("l");
  return raw !== null && isValidProjectName(raw) ? raw : undefined;
}

/**
 * 画像に描くユーザー名 (`?u=`。Issue #134)。`parseLabel` と同じく**サーバは保存しない**。
 * `isValidUserName` を通ったものだけ返し、外れていれば `undefined` (描かないだけ)。
 * **形はプロジェクト名よりずっと広く、`<` `&` `"` も通る** (Issue #195)。描くときの `escapeXml` が塞ぐ
 */
export function parseUser(search: URLSearchParams): string | undefined {
  const raw = search.get("u");
  return raw !== null && isValidUserName(raw) ? raw : undefined;
}

/**
 * アイコンの Gyazo の画像 ID (`?i=`。ADR-0028)。**UserScript が、ログインしたブラウザで読んだページの `image` から取り出して渡す。**
 * 非公開プロジェクトのアイコンは Worker が Cosense から引けないため。`parseLabel` と同じく**サーバは保存しない**。
 *
 * **URL ではなく ID だけを受ける。** 取りに行く先は Worker が ID から組み立てる (`card-icon.ts`) ので、
 * 任意の URL を取らせる口にならない。`isValidGyazoId` を通ったものだけ返し、外れていれば `undefined` (描かないだけ。400 にしない)
 */
export function parseIcon(search: URLSearchParams): string | undefined {
  const raw = search.get("i");
  return raw !== null && isValidGyazoId(raw) ? raw : undefined;
}

const YEAR_PATTERN = /^\d{4}$/;

/**
 * 振り返る年 (`?year=`。Issue #128)。**その年の 12 月 31 日**を返す。
 *
 * **指定は年だけ。** 日付まで刻める必要がなく、年が分かれば「2025 年の草」として貼れる
 * (2026-09-18 に決めた)。返した日は呼び出し側が草の右端にし、**今日より後なら今日に落とす** —
 * 今年を指定したときは自然と「今日が右端」になる。
 *
 * **左端は厳密な 1 月 1 日にはならない。** 図は月曜始まりの週の列で並ぶので、12/31 の週の月曜から 52 週前の月曜が左端で、
 * 前年の末尾が 0〜6 日入る。**閏年で 12/31 が月曜の年 (次は 2040 年) だけは 1 月 1 日が入らない** (ADR-0026 の帰結)。
 * 週数を年ごとに変えると SVG の外寸が変わり、`<img>` に寸法を固定している UserScript 側で絵が崩れる。
 *
 * 形が外れていれば `undefined` を返し、呼び出し側が今日を使う。ほかのクエリと同じく **400 にはしない**。
 */
function parseYear(search: URLSearchParams): string | undefined {
  const raw = search.get("year");
  if (raw === null || !YEAR_PATTERN.test(raw)) {
    return undefined;
  }
  const lastDay = `${raw}-12-31`;
  // 4 桁ならここは必ず通るが、日付の組み立てが壊れていないことを往復で確かめる
  return fromEpochDay(toEpochDay(lastDay)) === lastDay ? lastDay : undefined;
}

/**
 * カードの図のラベルの言語 (`?lang=`。ADR-0024)。**`en` のときだけ英語で、それ以外は日本語** (未知の値も 400 にしない)。
 */
function parseLang(search: URLSearchParams): Lang {
  return search.get("lang") === "en" ? "en" : "ja";
}

/** 図の描画パラメータ (ADR-0026 決定 1)。 */
export type GrassParams = {
  readonly form: GrassForm;
  readonly theme: Theme;
  readonly mode: Mode;
  /** 配色 (design §6)。四分位のスケールには効かないので、どの配色でも Level は同じ */
  readonly palette: SchemeName;
  readonly lang: Lang;
  /** `?year=` の年の 12/31。今日より後かどうかは描く側が見る */
  readonly end?: string;
};

const isSpan = (value: string | null): value is Span => SPANS.some((span) => span === value);
const isCell = (value: string | null): value is Cell => CELLS.some((cell) => cell === value);

/**
 * 図の描画パラメータをクエリから読む (ADR-0026 決定 1、design §6)。**既定の形は URL ごとに違う**ので呼び出し側が渡す (決定 6)。
 *
 * **不正な値と範囲外は既定値に落とす。** 画像として読まれるので、400 を返しても Cosense では
 * 壊れた画像になるだけで、何が悪いかは伝わらない。未知のキーは無視する。
 * どのプロジェクトを描くかはクエリで指定しない (URL の publicId が決める)。
 *
 * - `span` (`half` / `year`) と `cell` (`slot` / `day`) は独立に選べる。外れた値は既定に落とす (400 にしない)
 * - **`year` があれば、`span` によらず 1 年にする** (年を振り返るのに半年では足りない)
 * - `weeks` は読まない (期間は 2 つに絞った。未知のキーと同じく無視する)
 */
export function parseGrassParams(search: URLSearchParams, defaults: GrassForm): GrassParams {
  const rawPalette = search.get("palette");
  const end = parseYear(search);
  const span = search.get("span");
  const cell = search.get("cell");
  return {
    form: {
      span: end !== undefined ? "year" : isSpan(span) ? span : defaults.span,
      cell: isCell(cell) ? cell : defaults.cell,
    },
    theme: search.get("theme") === "dark" ? "dark" : "light",
    mode: search.get("mode") === "write" ? "write" : "bi",
    palette: isSchemeName(rawPalette) ? rawPalette : DEFAULT_SCHEME,
    lang: parseLang(search),
    ...(end === undefined ? {} : { end }),
  };
}

/**
 * 図の中の切り替えのリンク先 (ADR-0031)。**同じ経路に、検証を通ったクエリだけを載せ直す** (入力をそのまま反射しない)。
 *
 * - 名前 (`l` `u`)・アイコン (`i`) と、描画のパラメータのうち既定でないもの (`theme` `mode` `palette` `lang`) を引き継ぐ
 * - `span` と `cell` はリンク先の形から明示する。経路ごとに既定の形が違うので、省くと別の形に戻りうる
 * - **`year` は 1 年へ行くリンクにだけ引き継ぐ。** `year` があると span が 1 年に固定されるので、半年へ行くときは外す。
 *   マスの組は期間を変えないので、`year` で 1 年を見ていればそのまま保つ (2026-12-06 の改訂、#259)
 * - href はパス始まり。`grass.soui.dev` と `workers.dev` のどちらで描いても同じ本文 (ETag) になる
 */
export function formLinks(
  pathname: string,
  search: URLSearchParams,
  defaults: GrassForm,
): FormLinks {
  const params = parseGrassParams(search, defaults);
  const kept: [string, string | undefined][] = [
    ["l", parseLabel(search)],
    ["u", parseUser(search)],
    ["i", parseIcon(search)],
  ];
  const style: [string, string | undefined][] = [
    ["theme", params.theme === "dark" ? "dark" : undefined],
    ["mode", params.mode === "write" ? "write" : undefined],
    ["palette", params.palette === DEFAULT_SCHEME ? undefined : params.palette],
    ["lang", params.lang === "en" ? "en" : undefined],
  ];
  const href = (form: GrassForm) => {
    const query = new URLSearchParams();
    for (const [key, value] of [
      ...kept,
      ["span", form.span],
      ["cell", form.cell],
      ["year", form.span === "year" ? params.end?.slice(0, 4) : undefined],
      ...style,
    ] as const) {
      if (value !== undefined) {
        query.set(key, value);
      }
    }
    return `${pathname}?${query.toString()}`;
  };
  const { span, cell } = params.form;
  return {
    span: { half: href({ span: "half", cell }), year: href({ span: "year", cell }) },
    cell: { slot: href({ span, cell: "slot" }), day: href({ span, cell: "day" }) },
  };
}
