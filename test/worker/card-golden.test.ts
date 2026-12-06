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
  ["デモ (日本語・ライト)", "", "1ab88c6ae974d9ca1258212277d730c6ce9e11d93d31ee925ee961edb190967f"],
  [
    "デモ (日本語・ダーク)",
    "?theme=dark",
    "c85e5e85bb5ee8ff8dc40a0d2d0afe7ef9b10958a3af44266cfee31e20bb33f2",
  ],
  [
    "デモ (英語・ライト)",
    "?lang=en",
    "851960cee1dd621bf61e5be92928119f5903e4a6ecaebfe53ad6d9776dbb469b",
  ],
  [
    "デモ (英語・ダーク)",
    "?lang=en&theme=dark",
    "97ba03d62e6748feaef0714706e93282ff46e70e2a1bd470336a86edd4fe52b5",
  ],
  ["半年 × 1 日", "?cell=day", "e2c9798bfb17eacb8322f8e40878e6caf3bbd774d0d2906aa87a644a9d8d6ed3"],
  [
    "1 年 × 3 分割",
    "?span=year",
    "87ce436bd66df1e20da273fe3887074778f48ee300b6f0ea6988b3bff77866f6",
  ],
  [
    "1 年 × 1 日",
    "?span=year&cell=day",
    "9764b17047a8916e91eaeb0f2153921d396fd38516ba8c949ad6ded6bc4c7510",
  ],
  [
    "1 年 × 1 日 (ダーク・英語)",
    "?span=year&cell=day&theme=dark&lang=en",
    "665484ba5e53d15c122470e584faf2a46103a877c80e5a7b64b93b5fbe7bc593",
  ],
  [
    "書いた分だけ (mode=write)",
    "?mode=write",
    "7ec89cd53d6dc6dc3c1888a85aecf9a13cc13865b461cea733369a62172b9765",
  ],
  [
    "過去の年 (記録の無い期間)",
    "?year=2025&cell=day",
    "476e887d9744f46a26678f26d4458b74408853a96d5d946855bd6e0509a58a7e",
  ],
];

describe("カードの図の SVG の本文 (ゴールデン)", () => {
  it.each(CASES)("%s", async (_name, query, expected) => {
    const res = await SELF.fetch(`${DEMO_URL}${query}`);
    expect(await sha256Hex(await res.text())).toBe(expected);
  });
});
