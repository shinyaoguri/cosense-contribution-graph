/**
 * 草のマス目 3×3 のアイコン (Issue #122・#130)。
 *
 * **UserScript のボタンと Worker の favicon が同じ絵を使う**ので、SVG はここで 1 か所だけ作る。
 * UserScript は data: URI にして `PageMenu.addMenu` に渡し (`src/userscript/menu-icon.ts`)、
 * Worker は `/favicon.svg` で配信する (`src/worker/favicon.ts`)。
 *
 * 3 つの状態を、塗りの有無と色、未サインインの印で見分ける。
 *
 * - `not-installed` … 点線の枠だけ。design §9 の「点線は計測開始前」と同じ使い方
 * - `local-only` … グレーで塗り、**右下のマスを琥珀の丸と `!` に置き換える** (Issue #270)。
 *   数えているが、このブラウザにしか記録が無い。押せばサインインに進めることを、色ではなく形で伝える
 * - `synced` … 青緑で塗る (送っている)
 * - `unknown` … 判定が済むまでの暫定。グレーで塗るが**印は付けない** — 判定の前や、登録済みなのに
 *   鍵が読めないだけのとき (`newer-key` など) に「サインインして」と誤って促さない
 *
 * **`src/worker/graph/` を import しない。** 色は値でコピーする
 * (`scripts/build-userscript.mjs` が Worker のコードの混入でビルドを落とす。ADR-0019)。
 * **ライトとダークで色を変えない** — Cosense のテーマはブラウザの `prefers-color-scheme` と
 * 独立しているので、どちらの背景でも見える中間の明度を選ぶ。
 */

/** アイコンが示す状態。 */
export type GrassIconState = "unknown" | "not-installed" | "local-only" | "synced";

/** マスの 1 辺と間隔 (viewBox の単位)。`3 * 5 + 2 * 1.5 + 2 * 1 = 20`。 */
const CELL = 5;
const GAP = 1.5;
const MARGIN = 1;
const SIZE = 20;

/**
 * マスの濃さ (0 が薄い)。**9 マスすべてを塗らない** — 均一に埋めると「草」ではなく単なる格子に見える。
 * 濃淡を散らして、活動の記録らしさを出す。
 */
const LEVELS = [1, 3, 0, 2, 3, 1, 0, 2, 2] as const;

/**
 * 青緑は配色 (violet-amber) の真ん中の列の light 段から取った値 (design §7、ADR-0023)。
 * 草らしい緑を選んだ。未サインインのグレーとは、P 型・D 型色覚では色差が小さい (ADR-0023 決定 3)。
 */
const SYNCED = ["#a5e0ca", "#73c2a7", "#30a282", "#00755b"] as const;

/** 未サインインのグレー。同じ明度の階段にして、色だけが違って見えるようにする。 */
const LOCAL = ["#d8dee4", "#afb8c1", "#8b949e", "#6e7781"] as const;

/** 点線の枠の色。ライトでもダークでも沈まない中間の明度。 */
const OUTLINE = "#8b949e";

/**
 * 未サインインの印。配色 (violet-amber) の琥珀の列の light 段 3 から取った値 (design §7)。
 * 赤は「壊れている・失敗した」と読まれやすいので使わない (Issue #270 で 3 案を比べて決めた)。
 * `!` は同じ琥珀の系統の濃い色にして、ライトでもダークでも丸の中で読めるようにする。
 */
const BADGE = "#d89f2b";
const BADGE_MARK = "#3d2600";

/** 印に置き換える右下のマス (`LEVELS` の添字)。 */
const BADGE_CELL = 8;

/** 状態に応じた SVG の本文。 */
export function grassIconSvg(state: GrassIconState): string {
  const badged = state === "local-only";
  const cells = LEVELS.map((level, index) =>
    badged && index === BADGE_CELL ? "" : cell(state, level, index),
  ).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">${cells}${badged ? badge() : ""}</svg>`;
}

/**
 * 右下のマスの位置に描く琥珀の丸と `!`。**半径 4 で中心を (16, 16)** にし、隣のマスにはほぼ掛けない。
 * 20px で縦棒と点が潰れない太さにしてある。
 */
function badge(): string {
  return (
    `<circle cx="16" cy="16" r="4" fill="${BADGE}"/>` +
    `<rect x="15.35" y="12.9" width="1.3" height="3.8" rx="0.5" fill="${BADGE_MARK}"/>` +
    `<circle cx="16" cy="18.3" r="0.8" fill="${BADGE_MARK}"/>`
  );
}

function cell(state: GrassIconState, level: number, index: number): string {
  const x = MARGIN + (index % 3) * (CELL + GAP);
  const y = MARGIN + Math.floor(index / 3) * (CELL + GAP);
  const box = `x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="1"`;
  if (state === "not-installed") {
    // **塗らず、点線の枠だけ。** 「ボタンは出ているが、このプロジェクトでは数えていない」
    return `<rect ${box} fill="none" stroke="${OUTLINE}" stroke-width="1" stroke-dasharray="2 1.5"/>`;
  }
  const palette = state === "synced" ? SYNCED : LOCAL;
  return `<rect ${box} fill="${palette[level] ?? palette[0]}"/>`;
}
