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
  ["デモ (日本語・ライト)", "", "fa2dde6bb107c58c199acf34e8676d1d2481c55551ec4dd022bab6ae622e4d8e"],
  [
    "デモ (日本語・ダーク)",
    "?theme=dark",
    "35ebd18e26ab25e93022e51b819edb778d7bbc963c21f4561a79c12aef150624",
  ],
  [
    "デモ (英語・ライト)",
    "?lang=en",
    "41e54fe1613e635995e3e5e0110b62c62b0cea2e2e04f9d744749562b2c9a14e",
  ],
  [
    "デモ (英語・ダーク)",
    "?lang=en&theme=dark",
    "74dd9e34c0f3d718f56f9ff0e3a91642b08a45454156132b2034f10529dfe623",
  ],
  ["半年 × 1 日", "?cell=day", "40d92974d1e22758e2f5e312353e56fd50fd28205cb2f7fef8a3fc99ae3b1dc3"],
  [
    "1 年 × 3 分割",
    "?span=year",
    "7a920ad8e41091dd13c66e972e98b459b9338273d0c9da217042d4dad22c279c",
  ],
  [
    "1 年 × 1 日",
    "?span=year&cell=day",
    "dc142d6f4571d4d82c541f4e1676c236c19dc5e1204020538deb56108892ca96",
  ],
  [
    "1 年 × 1 日 (ダーク・英語)",
    "?span=year&cell=day&theme=dark&lang=en",
    "6c85548b6bb7bb5db483454a67375c0693d601fd4a766455c6d1b99c4272a306",
  ],
  [
    "書いた分だけ (mode=write)",
    "?mode=write",
    "1747aca161bb60fa65c73be8e270718bcf774147ae6b7cb2249bab9aef339949",
  ],
  [
    "過去の年 (記録の無い期間)",
    "?year=2025&cell=day",
    "248c71425a19ccb03005d4176d4ba26ac7d7051311ce5a977328b5db76daec7d",
  ],
];

describe("カードの図の SVG の本文 (ゴールデン)", () => {
  it.each(CASES)("%s", async (_name, query, expected) => {
    const res = await SELF.fetch(`${DEMO_URL}${query}`);
    expect(await sha256Hex(await res.text())).toBe(expected);
  });
});
