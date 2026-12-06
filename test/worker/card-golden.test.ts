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
  ["デモ (日本語・ライト)", "", "f39bee01eee7a8a499ab164bb23db94e9020e903261f7709f10f6e9bb106cb62"],
  [
    "デモ (日本語・ダーク)",
    "?theme=dark",
    "dcb6bf78ec84f987e9a4878b3bfbc9025f9b84b217c15d92993b57b07cf7d8ac",
  ],
  [
    "デモ (英語・ライト)",
    "?lang=en",
    "de4df6fdae148d61b38ace7df5fe0813d6de5d4d7e4c3d3ca4f35f4f368c5015",
  ],
  [
    "デモ (英語・ダーク)",
    "?lang=en&theme=dark",
    "4d746a5c71765b16760143b9d19385f2669c4feeb0e1708428286d08aaeaf8d1",
  ],
  ["半年 × 1 日", "?cell=day", "34212707aa04209551c737dc8a11abb3d97fb8f85d5d672a72ea7af82ae0a4d8"],
  [
    "1 年 × 3 分割",
    "?span=year",
    "aeded75bf9cdce590844d3d4e2f4ed3919fd853dd571a0fc777739f0efd63f46",
  ],
  [
    "1 年 × 1 日",
    "?span=year&cell=day",
    "2794624a4c51f2fdbab869eb8c36119d0aee5d8ccda709452aa67c687e3a8d34",
  ],
  [
    "1 年 × 1 日 (ダーク・英語)",
    "?span=year&cell=day&theme=dark&lang=en",
    "bb837706d4a159174cfe19ec090fd94bf3f8564a29c8280e80fcc6a91c272f80",
  ],
  [
    "書いた分だけ (mode=write)",
    "?mode=write",
    "41a271c95d7527c6a3073551588326ab31b78bf592a83836b93924f74a7a3b8c",
  ],
  [
    "過去の年 (記録の無い期間)",
    "?year=2025&cell=day",
    "8e65a4e5f501cb0b1eaf8aeb78a77089ab4925bd255bcc703dc668e706f92a87",
  ],
];

describe("カードの図の SVG の本文 (ゴールデン)", () => {
  it.each(CASES)("%s", async (_name, query, expected) => {
    const res = await SELF.fetch(`${DEMO_URL}${query}`);
    expect(await sha256Hex(await res.text())).toBe(expected);
  });
});
