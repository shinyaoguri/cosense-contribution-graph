/**
 * カードの図の SVG の本文を、既知の答え (SHA-256) で固定する (草の `svg-golden.test.ts` と同じ考え方)。
 *
 * 本文が変わると ETag も変わり、共有 SVG のキャッシュが入れ替わる (ADR-0015 決定 2)。
 * **描画を意図して変える PR は、ここの答えを更新し、見た目の証跡 (Gyazo) を PR に貼る。**
 * デモは `DEMO_TODAY` に固定した日付と固定のアイコンで描くので、いつ走らせても同じ本文になる。
 */
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/shared/hash.ts";

const DEMO_URL = "https://example.com/v1/g/demo/card.svg";

const CASES: readonly (readonly [string, string, string])[] = [
  ["デモ (日本語・ライト)", "", "dbdb5994ee68e665fe13db72b8a573c503e5de8117187ad0b146f0b90af5658e"],
  [
    "デモ (日本語・ダーク)",
    "?theme=dark",
    "05073a43d7a50b747f007a415f9bc8f4bda1486b2312795d6febb9c6425a5b6d",
  ],
  [
    "デモ (英語・ライト)",
    "?lang=en",
    "d979156f5489779b0149fbb35e25f922199fe2835d209a1b66d92a2b8fc1810a",
  ],
  [
    "デモ (英語・ダーク)",
    "?lang=en&theme=dark",
    "dded1e2814a593c86f5216495664324da20b4dc697dfec57976377936675fb9a",
  ],
  ["半年 × 1 日", "?cell=day", "3f1015863aa4df69bfe710dcd309257fc35931fe3c6f467839d3d428e8c837d1"],
  [
    "1 年 × 3 分割",
    "?span=year",
    "389ce72d012d6ab37c3ae65fc84db2b185fc22a4a2550e86f8a73542d73c32fc",
  ],
  [
    "1 年 × 1 日",
    "?span=year&cell=day",
    "db00b44323dd05f7903d5c2dbe72df2bfeab6791486a42725749e95f450efbdc",
  ],
  [
    "1 年 × 1 日 (ダーク・英語)",
    "?span=year&cell=day&theme=dark&lang=en",
    "866545695e60da83bf21d5129904d69c77373b335f6ab40b4871fc8442ba39a3",
  ],
  [
    "書いた分だけ (mode=write)",
    "?mode=write",
    "176f3c65623f2f2dde0934908cd37ca05b9ccbffb0a1591e6bf1936f723579f6",
  ],
  [
    "過去の年 (記録の無い期間)",
    "?year=2025&cell=day",
    "57f482ec81388c175dc989081ee959ae7486cf1fbaa07274250f60db8ba62cb3",
  ],
];

describe("カードの図の SVG の本文 (ゴールデン)", () => {
  it.each(CASES)("%s", async (_name, query, expected) => {
    const res = await SELF.fetch(`${DEMO_URL}${query}`);
    expect(await sha256Hex(await res.text())).toBe(expected);
  });
});
