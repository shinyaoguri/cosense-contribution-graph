/**
 * カードの図の SVG を組み立てる (design §8、ADR-0024)。寸法と色は `graph/grass.ts` が決め、ここは文字列にするだけ。
 *
 * 草と同じく `<img>` で描かれるので、すべてインラインで自己完結させる。**アイコンも `data:` で埋め込む**
 * (`<img>` で読まれた SVG は外部の画像を読まない)。応答の CSP はカードだけ `img-src data:` を足す (`index.ts`)。
 * **本文を変えると ETag が変わる。** 属性とグループの順は `test/worker/card-golden.test.ts` が固定している。
 */
import {
  type ControlIcon,
  type GrassAxis,
  type GrassCell,
  type GrassInput,
  type GrassLayout,
  layoutGrass,
} from "./graph/grass.ts";
import { escapeXml } from "./xml.ts";

const n = (v: number) => Math.round(v * 100) / 100;

/** 角を丸めたマスの path。上のマスは上の角だけ、下のマスは下の角だけ、真ん中は四角。四隅を丸めるマスは `<rect>` にする */
function cellPath(cell: GrassCell, w: number, h: number, r: number): string {
  const { x, y } = cell;
  if (cell.shape === "top") {
    return `M${x} ${n(y + h)}V${n(y + r)}A${r} ${r} 0 0 1 ${n(x + r)} ${y}H${n(x + w - r)}A${r} ${r} 0 0 1 ${n(x + w)} ${n(y + r)}V${n(y + h)}Z`;
  }
  if (cell.shape === "bottom") {
    return `M${x} ${y}H${n(x + w)}V${n(y + h - r)}A${r} ${r} 0 0 1 ${n(x + w - r)} ${n(y + h)}H${n(x + r)}A${r} ${r} 0 0 1 ${x} ${n(y + h - r)}Z`;
  }
  return `M${x} ${y}H${n(x + w)}V${n(y + h)}H${x}Z`;
}

/**
 * 4 軸の線と、その下の軸名と %。説明の図 (`guide-svg.ts`) も同じものを拡大して描く (図と実物をずらさない)
 */
export function axisSvg(axis: GrassAxis, fontFamily: string): string {
  const lines = axis.lines
    .map(
      (line) =>
        `<line x1="${line.x1}" y1="${axis.y}" x2="${line.x2}" y2="${axis.y}" stroke="${line.stroke}"/>`,
    )
    .join("");
  // % は軸名より一段小さく淡く (よく見たら読める程度。ADR-0026 決定 5)。軸名が入らない区間は % だけ
  const percentAttrs = `font-size="${axis.percentSize}" letter-spacing="${axis.percentSpacing}" fill="${axis.percentColor}" fill-opacity="${axis.percentOpacity}"`;
  const axisName = (a: (typeof axis.names)[number]) =>
    a.name === undefined
      ? `<text x="${a.x}" y="${a.y}" ${percentAttrs}>${a.percent}</text>`
      : `<text x="${a.x}" y="${a.y}">${escapeXml(a.name)}<tspan dx="${axis.percentGap}" ${percentAttrs}>${a.percent}</tspan></text>`;
  const names =
    axis.names.length === 0
      ? ""
      : `<g data-part="axis-names" font-family="${fontFamily}" font-size="${axis.nameSize}" letter-spacing="${axis.letterSpacing}" fill="${axis.nameColor}">${axis.names.map(axisName).join("")}</g>`;
  return `<g data-part="axis" stroke-width="${axis.strokeWidth}" stroke-linecap="round">${lines}</g>${names}`;
}

function toSvg(layout: GrassLayout): string {
  const { width, height } = layout;
  const cell = (c: GrassCell) => {
    const height = c.height ?? layout.cellHeight;
    // 計測開始前の日は塗らず、点線の枠だけ (Issue #80)
    const paint =
      c.outline === undefined
        ? `fill="${c.fill}"${c.opacity === undefined ? "" : ` fill-opacity="${c.opacity}"`}`
        : `fill="none" stroke="${c.outline}" stroke-dasharray="1 1"`;
    return c.shape === "whole"
      ? `<rect x="${c.x}" y="${c.y}" width="${layout.cellWidth}" height="${height}" rx="${layout.cellRadius}" ${paint}/>`
      : `<path d="${cellPath(c, layout.cellWidth, height, layout.cellRadius)}" ${paint}/>`;
  };
  const text = (t: { x: number; y: number; text: string; anchor: string; fill: string }) =>
    `<text x="${t.x}" y="${t.y}"${t.anchor === "start" ? "" : ` text-anchor="${t.anchor}"`} fill="${t.fill}">${escapeXml(t.text)}</text>`;

  const { name } = layout;
  const project =
    name.project === undefined
      ? ""
      : // **`<img>` で貼られている間は押せない** (research §3)。画像そのものを開いたときに効く
        `<a href="${escapeXml(name.project.href)}"><text x="${name.project.x}" y="${name.project.y}" font-size="${name.project.size}" font-weight="500" fill="${name.project.fill}">${escapeXml(name.project.text)}</text></a>`;
  const separator =
    name.separator === undefined
      ? ""
      : `<text x="${name.separator.x}" y="${name.separator.y}" font-size="${name.separator.size}" fill="${name.separator.fill}">${escapeXml(name.separator.text)}</text>`;
  const icon =
    name.icon === undefined
      ? ""
      : `<clipPath id="card-icon"><circle cx="${name.icon.cx}" cy="${name.icon.cy}" r="${name.icon.r}"/></clipPath>` +
        `<image href="${escapeXml(name.icon.href)}" x="${n(name.icon.cx - name.icon.r)}" y="${n(name.icon.cy - name.icon.r)}" width="${name.icon.r * 2}" height="${name.icon.r * 2}" preserveAspectRatio="xMidYMid slice" clip-path="url(#card-icon)"/>`;
  const user =
    name.user === undefined
      ? ""
      : `<text x="${name.user.x}" y="${name.user.y}" font-size="${name.user.size}" font-weight="500" fill="${name.user.fill}">${escapeXml(name.user.text)}</text>`;
  const mark = name.mark
    .map(
      (s) =>
        `<rect x="${s.x}" y="${s.y}" width="${name.markCellSize}" height="${name.markCellSize}" rx="${name.markCellRadius}" fill="${s.fill}"/>`,
    )
    .join("");
  const nameRow = mark + project + separator + icon + user;

  // **`<img>` で貼られている間は押せない** (research §3)。気づかせるためのもので、画像そのものを開いたときに効く (ADR-0027)。
  // `i` はフォントに頼らず点と棒で描く
  const { help } = layout;
  const half = help.hit / 2;
  const helpIcon =
    `<g data-part="help"><a href="${escapeXml(help.href)}"><title>${escapeXml(help.label)}</title>` +
    `<rect x="${n(help.cx - half)}" y="${n(help.cy - half)}" width="${help.hit}" height="${help.hit}" fill-opacity="0"/>` +
    `<circle cx="${help.cx}" cy="${help.cy}" r="${n(help.r - 0.5)}" fill="none" stroke="${help.stroke}"/>` +
    `<circle cx="${help.cx}" cy="${n(help.cy - 2.4)}" r="0.85" fill="${help.stroke}"/>` +
    `<rect x="${n(help.cx - 0.6)}" y="${n(help.cy - 0.9)}" width="1.2" height="3.7" rx="0.6" fill="${help.stroke}"/>` +
    "</a></g>";

  // 右下のアイコン (ADR-0031・0032)。**`<img>` の間は押せず、画像そのものを開いたときに効く** (ヘルプと同じ)。
  // 組ごとに枠で囲み、今の形はリンクにせず下地を敷く。フォントに頼らず図形で描く。
  // **中に `<g>` を入れない** (テストが `<g data-part="switch">…</g>` を最短一致で外す)
  const controls = layout.controls;
  const controlSvg =
    controls === undefined
      ? ""
      : '<g data-part="switch">' +
        (layout.controlFrames ?? [])
          .map(
            (f) =>
              `<rect x="${f.x}" y="${f.y}" width="${f.width}" height="${f.height}" rx="4" fill="none" stroke="${f.stroke}"/>`,
          )
          .join("") +
        controls
          .map((c) => {
            const shape = controlIcon(c.icon, c.x, c.y, c.width, c.height, c.color);
            const b = c.background;
            const background =
              b === undefined
                ? ""
                : `<rect x="${b.x}" y="${b.y}" width="${n(b.width)}" height="${n(b.height)}" rx="3" fill="${b.fill}"/>`;
            return c.href === undefined || c.hit === undefined
              ? background + shape
              : `<a href="${escapeXml(c.href)}"><title>${escapeXml(c.title)}</title>` +
                  `<rect x="${c.hit.x}" y="${c.hit.y}" width="${c.hit.width}" height="${c.hit.height}" fill-opacity="0"/>${shape}</a>`;
          })
          .join("") +
        "</g>";

  // width / height / viewBox の 3 つを必ず出す。欠けると Cosense でサイズが崩れる (design §8)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<g data-part="labels" font-family="${layout.fontFamily}" font-size="${layout.fontSize}">${layout.labels.map(text).join("")}</g>` +
    `<g data-part="grid">${layout.grid.map(cell).join("")}</g>` +
    `<g data-part="sum">${layout.sum.map(cell).join("")}</g>` +
    axisSvg(layout.axis, layout.fontFamily) +
    // 名前が無ければ (合算の印も無ければ) グループごと省く
    (nameRow === ""
      ? ""
      : `<g data-part="name" font-family="${layout.fontFamily}">${nameRow}</g>`) +
    helpIcon +
    controlSvg +
    "</svg>"
  );
}

/** カードの図の SVG を返す。 */
/** 期間のアイコンの草 (3 段 × 列)。マスの一辺と間隔 */
const MINI_CELL = 2.2;
const MINI_PITCH = 3;

/** 3 段 × `columns` 列の小さな草を、箱の真ん中に 1 本の `<path>` で描く (期間の長さを草の長さで表す) */
function miniGrass(
  columns: number,
  x: number,
  y: number,
  width: number,
  height: number,
  color: string,
) {
  const span = (count: number) => count * MINI_PITCH - (MINI_PITCH - MINI_CELL);
  const left = x + (width - span(columns)) / 2;
  const top = y + (height - span(3)) / 2;
  let d = "";
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < columns; col++) {
      d += `M${n(left + col * MINI_PITCH)} ${n(top + row * MINI_PITCH)}h${MINI_CELL}v${MINI_CELL}h-${MINI_CELL}z`;
    }
  }
  return `<path d="${d}" fill="${color}"/>`;
}

/**
 * 右下のアイコンの図形 (箱の左上 `x, y`、幅 `width`・高さ `height`)。`slot` は 3 段のマス、`day` は 1 マス (草のマスの形)、
 * `half` は 3 列の短い草、`year` は 6 列の長い草 (期間の長さ。ADR-0031 の改訂 (4))、`json` は波かっこ (日ごとの数値)。
 * `half` と `year` 以外は高さの正方形に描く
 */
function controlIcon(
  icon: ControlIcon,
  x: number,
  y: number,
  width: number,
  height: number,
  color: string,
): string {
  if (icon === "half" || icon === "year") {
    return miniGrass(icon === "half" ? 3 : 6, x, y, width, height, color);
  }
  const u = height / 10;
  const p = (dx: number, dy: number) => `${n(x + dx * u)},${n(y + dy * u)}`;
  switch (icon) {
    case "slot":
      return [0.4, 3.6, 6.8]
        .map(
          (dy) =>
            `<rect x="${n(x + 2 * u)}" y="${n(y + dy * u)}" width="${n(6 * u)}" height="${n(2.8 * u)}" rx="${n(0.8 * u)}" fill="${color}"/>`,
        )
        .join("");
    case "day":
      return `<rect x="${n(x + u)}" y="${n(y + u)}" width="${n(8 * u)}" height="${n(8 * u)}" rx="${n(1.6 * u)}" fill="${color}"/>`;
    case "json":
      return (
        `<path d="M${p(3.6, 0.6)}C${p(2.2, 0.6)} ${p(2.2, 1.6)} ${p(2.2, 3)}L${p(2.2, 3.9)}C${p(2.2, 4.6)} ${p(1.7, 5)} ${p(0.8, 5)}C${p(1.7, 5)} ${p(2.2, 5.4)} ${p(2.2, 6.1)}L${p(2.2, 7)}C${p(2.2, 8.4)} ${p(2.2, 9.4)} ${p(3.6, 9.4)}` +
        `M${p(6.4, 0.6)}C${p(7.8, 0.6)} ${p(7.8, 1.6)} ${p(7.8, 3)}L${p(7.8, 3.9)}C${p(7.8, 4.6)} ${p(8.3, 5)} ${p(9.2, 5)}C${p(8.3, 5)} ${p(7.8, 5.4)} ${p(7.8, 6.1)}L${p(7.8, 7)}C${p(7.8, 8.4)} ${p(7.8, 9.4)} ${p(6.4, 9.4)}" ` +
        `fill="none" stroke="${color}" stroke-width="1.2" stroke-linecap="round"/>`
      );
  }
}

export function renderGrass(input: GrassInput): string {
  return toSvg(layoutGrass(input));
}
