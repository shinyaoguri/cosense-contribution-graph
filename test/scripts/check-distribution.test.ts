import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stamp } from "../../scripts/bundle-fingerprint.ts";

const SCRIPT = join(import.meta.dirname, "../../scripts/check-distribution.sh");

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const CODE = '// banner\n"use strict";\nrun();\n';
const source = (commit: string) => ({ commit, date: "2026-10-08" });

interface Run {
  readonly status: number | null;
  readonly output: string;
  /** `GITHUB_OUTPUT` に書かれた `key=value` */
  readonly outputs: Record<string, string>;
}

/**
 * 手元のバンドルと配信物 (`DISTRIBUTION_BASE=file://...` の `<page>/script.js`) を置いて走らせる。
 * `served` が null なら配信物を置かない (取得できない場合)。`bundle` が null ならバンドルを置かない
 */
function run(bundle: string | null, served: string | null): Run {
  return runPages(bundle, served === null ? {} : { dev: served }, "dev");
}

/** 複数のページを置いて `page` を見る。ポインタ (`v1` → `b-…`) を辿る場合のため */
function runPages(bundle: string | null, pages: Record<string, string>, page: string): Run {
  const root = mkdtempSync(join(tmpdir(), "check-distribution-"));
  roots.push(root);
  mkdirSync(join(root, page));
  for (const [name, served] of Object.entries(pages)) {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, "script.js"), served.replace(/\n$/, ""));
  }
  const bundlePath = join(root, "bundle.js");
  if (bundle !== null) {
    writeFileSync(bundlePath, bundle);
  }
  const outputPath = join(root, "github-output");
  writeFileSync(outputPath, "");
  const result = spawnSync(SCRIPT, [page, bundlePath], {
    encoding: "utf8",
    env: {
      ...process.env,
      DISTRIBUTION_BASE: `file://${root}`,
      GITHUB_OUTPUT: outputPath,
      GITHUB_STEP_SUMMARY: "",
    },
  });
  const outputs: Record<string, string> = {};
  for (const line of readFileSync(outputPath, "utf8").split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) {
      outputs[line.slice(0, at)] = line.slice(at + 1);
    }
  }
  return { status: result.status, output: `${result.stdout}${result.stderr}`, outputs };
}

function check(bundle: string, served: string): Run {
  return run(bundle, served);
}

describe("check-distribution.sh", () => {
  it("同じものなら一致", () => {
    const bundle = stamp(CODE, source("6f1103c"));
    const { status, output } = check(bundle, bundle);
    expect(status, output).toBe(0);
    expect(output).not.toContain("注意");
  });

  it("commit だけ違う指紋は一致とみなす (比べるのは指紋の行を除いた本体)", () => {
    const { status, output } = check(
      stamp(CODE, source("6f1103c")),
      stamp(CODE, source("abcdef0")),
    );
    expect(status, output).toBe(0);
  });

  it("指紋の無い配信物でも、本体が同じなら一致", () => {
    const { status, output } = check(stamp(CODE, source("6f1103c")), CODE);
    expect(status, output).toBe(0);
    expect(output).toContain("(指紋なし)");
  });

  it("本体が違えば違うと言う", () => {
    const { status, output } = check(
      stamp(CODE, source("6f1103c")),
      stamp(`${CODE}more();\n`, source("6f1103c")),
    );
    expect(status, output).toBe(1);
  });

  it("配信物の指紋が本体と合わなければ注意を添える", () => {
    const bundle = stamp(CODE, source("6f1103c"));
    const tampered = bundle.replace("run();", "run(1);");
    const { output } = check(bundle, tampered);
    expect(output).toContain("注意: 配布ページの指紋");
  });

  // **判定できなかったことも結果として書き出す** (Issue #238)。黙って終わると、呼び手
  // (distribution.yml) が Issue を立てられず、赤い run だけが残って誰にも届かない
  describe("判定できないとき", () => {
    it("配信物を取得できなければ result=unknown と理由を書き出す", () => {
      const { status, outputs, output } = run(stamp(CODE, source("6f1103c")), null);
      expect(status, output).toBe(2);
      expect(outputs.result).toBe("unknown");
      expect(outputs.reason).toBe("fetch_failed");
      expect(outputs.detail).toContain("取得できなかった");
      expect(outputs.url).toContain("dev/script.js");
    });

    it("手元のバンドルが無ければ result=unknown と bundle_missing を書き出す", () => {
      const { status, outputs, output } = run(null, stamp(CODE, source("6f1103c")));
      expect(status, output).toBe(2);
      expect(outputs.result).toBe("unknown");
      expect(outputs.reason).toBe("bundle_missing");
    });

    it("一致・不一致のときは unknown を書き出さない", () => {
      const bundle = stamp(CODE, source("6f1103c"));
      expect(run(bundle, bundle).outputs.result).toBe("fresh");
      expect(run(bundle, CODE.replace("run();", "run(1);")).outputs.result).toBe("stale");
    });
  });

  // **`v1` は 1 行の import で、本体はビルドごとのページ `b-<build>` にある** (ADR-0005 の 2026-11-29 の改訂、#255)。
  // 見張りは `v1` を相手にしたまま、行き先の本体を比べる
  describe("ポインタを辿る", () => {
    const pointer = (target: string) => `import "/api/code/cosense-grass/${target}/script.js";`;

    it("行き先の本体が一致すれば一致で、行き先を書き出す", () => {
      const bundle = stamp(CODE, source("6f1103c"));
      const { status, output, outputs } = runPages(
        bundle,
        { v1: pointer("b-0123456789ab"), "b-0123456789ab": bundle },
        "v1",
      );
      expect(status, output).toBe(0);
      expect(outputs.target).toBe("b-0123456789ab");
      expect(output).toContain("v1 → b-0123456789ab");
    });

    it("行き先の本体が違えば違うと言う", () => {
      const { status, output, outputs } = runPages(
        stamp(CODE, source("6f1103c")),
        {
          v1: pointer("b-0123456789ab"),
          "b-0123456789ab": stamp(`${CODE}more();\n`, source("6f1103c")),
        },
        "v1",
      );
      expect(status, output).toBe(1);
      expect(outputs.result).toBe("stale");
    });

    it("行き先が無ければ判定できない", () => {
      const { status, output, outputs } = runPages(
        stamp(CODE, source("6f1103c")),
        { v1: pointer("b-0123456789ab") },
        "v1",
      );
      expect(status, output).toBe(2);
      expect(outputs.result).toBe("unknown");
      expect(outputs.url).toContain("b-0123456789ab/script.js");
    });

    it("**辿るのは 1 段だけ** — 行き先もポインタなら判定できない", () => {
      const { status, output, outputs } = runPages(
        stamp(CODE, source("6f1103c")),
        { v1: pointer("v2"), v2: pointer("b-0123456789ab") },
        "v1",
      );
      expect(status, output).toBe(2);
      expect(outputs.reason).toBe("pointer_loop");
    });

    it("import の 1 行に別のコードが付いていればポインタとみなさない", () => {
      const bundle = stamp(CODE, source("6f1103c"));
      const { status, output, outputs } = runPages(
        bundle,
        { v1: `${pointer("b-0123456789ab")}\nrun();`, "b-0123456789ab": bundle },
        "v1",
      );
      expect(status, output).toBe(1);
      expect(outputs.target).toBeUndefined();
    });
  });
});
