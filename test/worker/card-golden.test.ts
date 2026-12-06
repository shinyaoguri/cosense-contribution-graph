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
  ["デモ (日本語・ライト)", "", "590aebef61401cb3376e6cca008bc922f3e4045ec902a2e1fa94e861ca86dfef"],
  [
    "デモ (日本語・ダーク)",
    "?theme=dark",
    "e7096cce1c28f727e81d4e1f7436ae7c371c082e3a54bd54ba16706b3b3a80d1",
  ],
  [
    "デモ (英語・ライト)",
    "?lang=en",
    "ad4ac5409ed1d4b252c1f40f7128397e91af6a3290491c1c313301d24c4ab225",
  ],
  [
    "デモ (英語・ダーク)",
    "?lang=en&theme=dark",
    "8cdcc3ef5955cdd8428bc1cf9f2803381a00f34b01262ed3e3e0acf02bf5f5dd",
  ],
  ["半年 × 1 日", "?cell=day", "08f1a68eb0eeb42cafaf450e5a7512c29abe086e2b0a95b241ff150821a11bd8"],
  [
    "1 年 × 3 分割",
    "?span=year",
    "2a0760b96a8b3942f205fee9f174ecc3b4cd404d1537b9a189835751271c179e",
  ],
  [
    "1 年 × 1 日",
    "?span=year&cell=day",
    "0a389d952b6abdab258d666a1881cde05d41d9ae663851b0f880a9bd503a1b65",
  ],
  [
    "1 年 × 1 日 (ダーク・英語)",
    "?span=year&cell=day&theme=dark&lang=en",
    "adcb0f5f401aeec2410a928a6f54f275532d8aa9d311cc587695c5af2940d662",
  ],
  [
    "書いた分だけ (mode=write)",
    "?mode=write",
    "459ca9997fbed7146f5e508c394f10808964e3509afa630f95f96ffe9f2d91ef",
  ],
  [
    "過去の年 (記録の無い期間)",
    "?year=2025&cell=day",
    "c3d510d1f9552040e31f0f790fa869dcbbebdc1651cff19789479e02a2a92c04",
  ],
];

describe("カードの図の SVG の本文 (ゴールデン)", () => {
  it.each(CASES)("%s", async (_name, query, expected) => {
    const res = await SELF.fetch(`${DEMO_URL}${query}`);
    expect(await sha256Hex(await res.text())).toBe(expected);
  });
});
