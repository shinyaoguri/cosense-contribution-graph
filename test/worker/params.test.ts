import { describe, expect, it } from "vitest";
import { CARD_FORM, GRAPH_FORM } from "../../src/shared/grass.ts";
import { formLinks, parseGrassParams, parseIcon } from "../../src/worker/params.ts";

const parse = (query: string, defaults = CARD_FORM) =>
  parseGrassParams(new URLSearchParams(query), defaults);

describe("parseGrassParams (ADR-0026 決定 1)", () => {
  it("**既定の形は呼び出し側が渡す** (URL ごとに違う)", () => {
    expect(parse("").form).toEqual({ span: "half", cell: "slot" });
    expect(parse("", GRAPH_FORM).form).toEqual({ span: "year", cell: "day" });
    expect(parse("")).toEqual({
      form: CARD_FORM,
      theme: "light",
      mode: "bi",
      palette: "violet-amber",
      lang: "ja",
    });
  });

  it("span と cell は独立に選べる", () => {
    expect(parse("span=year").form).toEqual({ span: "year", cell: "slot" });
    expect(parse("cell=day").form).toEqual({ span: "half", cell: "day" });
    expect(parse("span=half&cell=slot", GRAPH_FORM).form).toEqual(CARD_FORM);
  });

  it("**外れた値は既定に落とす** (400 にしない)", () => {
    expect(parse("span=month&cell=hour").form).toEqual(CARD_FORM);
    expect(parse("span=YEAR&cell=").form).toEqual(CARD_FORM);
  });

  it("**year があれば span によらず 1 年**。右端はその年の 12/31", () => {
    expect(parse("year=2025")).toMatchObject({
      form: { span: "year", cell: "slot" },
      end: "2025-12-31",
    });
    expect(parse("year=2025&span=half").form.span).toBe("year");
    // 形の外れた year は無視する
    expect(parse("year=25").form.span).toBe("half");
    expect(parse("year=25")).not.toHaveProperty("end");
  });

  it("**weeks は読まない**", () => {
    expect(parse("weeks=53")).toEqual(parse(""));
    expect(parse("weeks=8", GRAPH_FORM).form).toEqual(GRAPH_FORM);
  });

  it("theme / mode / palette / lang を受ける", () => {
    expect(parse("theme=dark&mode=write&lang=en")).toMatchObject({
      theme: "dark",
      mode: "write",
      lang: "en",
    });
  });
});

describe("parseIcon (ADR-0028)", () => {
  const ID = "0123456789abcdef0123456789abcdef";

  it("`?i=` の Gyazo の画像 ID を返す", () => {
    expect(parseIcon(new URLSearchParams(`l=proj&u=taro&i=${ID}`))).toBe(ID);
  });

  it("**無ければ undefined。形が外れていても 400 にせず undefined** (描かないだけ)", () => {
    expect(parseIcon(new URLSearchParams(""))).toBeUndefined();
    for (const raw of [
      "",
      "0".repeat(31),
      "0".repeat(33),
      ID.toUpperCase(),
      "https://gyazo.com/x/raw",
      "../../x",
    ]) {
      expect(parseIcon(new URLSearchParams({ i: raw })), raw).toBeUndefined();
    }
  });
});

describe("formLinks (ADR-0031)", () => {
  const all = (query: string, defaults = CARD_FORM, path = "/v1/g/abc/card.svg") =>
    formLinks(path, new URLSearchParams(query), defaults);
  const links = (query: string, defaults = CARD_FORM, path = "/v1/g/abc/card.svg") =>
    all(query, defaults, path).span;

  it("同じ経路に span と今の cell を明示する (経路ごとに既定が違う)", () => {
    expect(links("")).toEqual({
      half: "/v1/g/abc/card.svg?span=half&cell=slot",
      year: "/v1/g/abc/card.svg?span=year&cell=slot",
    });
    expect(links("", GRAPH_FORM, "/v1/g/abc.svg").half).toBe("/v1/g/abc.svg?span=half&cell=day");
  });

  it("**名前・アイコンと、既定でない描画のパラメータを引き継ぐ**", () => {
    const { year } = links(
      "l=my-proj&u=taro&i=0123456789abcdef0123456789abcdef&theme=dark&mode=write&lang=en&cell=day",
    );
    expect(year).toBe(
      "/v1/g/abc/card.svg?l=my-proj&u=taro&i=0123456789abcdef0123456789abcdef&span=year&cell=day&theme=dark&mode=write&lang=en",
    );
  });

  it("**未知のキーと形の外れた値は載せない** (入力をそのまま反射しない)", () => {
    const { half } = links("evil=1&theme=light&palette=nope&lang=fr&l=%3Cbad%3E&span=month");
    expect(half).toBe("/v1/g/abc/card.svg?span=half&cell=slot");
  });

  it("**year は 1 年へのリンクにだけ引き継ぎ、半年へ行くときは外す**", () => {
    expect(links("year=2025&cell=day")).toEqual({
      half: "/v1/g/abc/card.svg?span=half&cell=day",
      year: "/v1/g/abc/card.svg?span=year&cell=day&year=2025",
    });
  });

  it("**マスの組は今の span を明示し、cell だけを替える** (#259)", () => {
    expect(all("").cell).toEqual({
      slot: "/v1/g/abc/card.svg?span=half&cell=slot",
      day: "/v1/g/abc/card.svg?span=half&cell=day",
    });
    expect(all("", GRAPH_FORM, "/v1/g/abc.svg").cell.slot).toBe(
      "/v1/g/abc.svg?span=year&cell=slot",
    );
  });

  it("**マスの組は year を保つ** (期間を変えないので、年の振り返りのまま)", () => {
    expect(all("year=2025&theme=dark&evil=1").cell).toEqual({
      slot: "/v1/g/abc/card.svg?span=year&cell=slot&year=2025&theme=dark",
      day: "/v1/g/abc/card.svg?span=year&cell=day&year=2025&theme=dark",
    });
  });
});
