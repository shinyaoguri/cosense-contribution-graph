import { describe, expect, it } from "vitest";
import { type GrassIconState, grassIconSvg } from "../../src/shared/grass-icon.ts";

describe("草のアイコン", () => {
  it("**単体で開ける SVG を返す** (favicon として配信するので名前空間が要る)", () => {
    const svg = grassIconSvg("synced");

    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 20 20"/);
    expect(svg).toMatch(/<\/svg>$/);
  });

  it("マスは 3×3 の 9 個 (未サインインは右下の 1 マスを印に置き換える)", () => {
    const states: GrassIconState[] = ["unknown", "not-installed", "synced"];
    for (const state of states) {
      expect(grassIconSvg(state).match(/<rect /g)).toHaveLength(9);
    }
    // 8 マス + `!` の縦棒
    expect(grassIconSvg("local-only").match(/<rect /g)).toHaveLength(9);
    expect(grassIconSvg("local-only")).not.toContain('x="14" y="14"');
  });

  it("**4 つの状態が別の絵になる** (アイコンだけで見分けられる)", () => {
    const icons = new Set(
      (["unknown", "not-installed", "local-only", "synced"] as const).map((s) => grassIconSvg(s)),
    );

    expect(icons.size).toBe(4);
  });

  it("**未サインインには琥珀の丸と `!` の印を付ける** (色ではなく形でサインインを促す。Issue #270)", () => {
    const svg = grassIconSvg("local-only");

    expect(svg).toContain('<circle cx="16" cy="16" r="4" fill="#d89f2b"/>');
    expect(svg).toContain('<circle cx="16" cy="18.3" r="0.8"');
    expect(svg).toContain('fill="#8b949e"');
  });

  it("**印は未サインインだけ** (判定の最中・数えていない・送っているでは促さない)", () => {
    for (const state of ["unknown", "not-installed", "synced"] as const) {
      expect(grassIconSvg(state)).not.toContain("<circle");
    }
  });

  it("**判定の最中は印の無いグレー** (登録済みなのに読めないだけのときに、サインインを誤って促さない)", () => {
    const svg = grassIconSvg("unknown");

    expect(svg).toContain('fill="#8b949e"');
    expect(svg).toContain('x="14" y="14"');
  });

  it("**数えていないときは塗らず、点線の枠だけ** (design §9 の「点線は計測開始前」と同じ使い方)", () => {
    const svg = grassIconSvg("not-installed");

    expect(svg).toContain("stroke-dasharray");
    expect(svg).not.toContain('fill="#');
  });

  it("送っているときは青緑で塗る", () => {
    const svg = grassIconSvg("synced");

    expect(svg).toContain('fill="#30a282"');
    expect(svg).not.toContain("stroke-dasharray");
  });

  it("**スクリプトも外部参照も持たない** (favicon として直接開かれても何も読まない)", () => {
    for (const state of ["unknown", "not-installed", "local-only", "synced"] as const) {
      const svg = grassIconSvg(state);
      expect(svg).not.toContain("<script");
      expect(svg).not.toContain("href");
    }
  });
});
