import { describe, expect, it } from "vitest";
import { parseFingerprint, stamp } from "../../scripts/bundle-fingerprint.ts";
import {
  alreadyPasted,
  buildPageName,
  buildPageProblem,
  chunkByBytes,
  codeOf,
  explainCosenseFailure,
  isRetryable,
  type Line,
  NEXT_TITLE,
  newBuildPageBody,
  newPointerPageBody,
  OLD_TITLE,
  type Op,
  type Page,
  type Progress,
  parseArgs,
  parsePointer,
  pasteBundle,
  planPaste,
  planSwap,
  pointerText,
  RETRY_WAITS_MS,
  SCRIPT_TITLE,
  type StrayState,
  strayStates,
  withRetries,
  worktreePaths,
  worktreeProblems,
} from "../../scripts/paste-distribution.ts";

/** 配布ページの形 (題 + コード記法 + 1 段インデントされたコード行) */
function page(code: readonly string[], trailing: readonly string[] = []): Page {
  const lines: Line[] = [
    { id: "L0", text: "dev" },
    { id: "L1", text: SCRIPT_TITLE },
    ...code.map((text, i) => ({ id: `C${i}`, text: ` ${text}` })),
    ...trailing.map((text, i) => ({ id: `T${i}`, text })),
  ];
  return { id: "PAGE", lines };
}

/**
 * Cosense が `/api/code/.../script.js` で配るもの。**同名のコード記法を上から連結する** (research §2)。
 * コード記法は `code:NAME` の行から、1 段インデントされた行が続くあいだ
 */
function served(lines: readonly Line[], name = "script.js"): string {
  const out: string[] = [];
  let current: string | undefined;
  for (const { text } of lines) {
    const title = /^code:(.+)$/.exec(text);
    if (title) {
      current = title[1];
      continue;
    }
    if (current !== undefined && text.startsWith(" ")) {
      if (current === name) {
        out.push(text.slice(1));
      }
      continue;
    }
    current = undefined;
  }
  return out.join("\n");
}

/**
 * ops を当てる偽のページ。**本物と同じく、当てるたびに行が増減する** ので、
 * 消す行を挿入の後に決める実装ならここで壊れる。`replace` は 1 行だけを受け付ける。
 */
function editable(initial: Page) {
  const lines = [...initial.lines];
  let next = 0;
  const applied: string[] = [];
  /** ops を 1 回当てた直後の配信物 */
  const snapshots: string[] = [];
  const find = (id: string) => {
    const at = lines.findIndex((line) => line.id === id);
    if (at === -1) {
      throw new Error(`HTTP 422: 行が無い ${id}`);
    }
    return at;
  };
  const apply = async (ops: readonly Op[], label: string) => {
    applied.push(label);
    for (const op of ops) {
      if ("delete" in op) {
        lines.splice(find(op.delete), 1);
        continue;
      }
      if ("replace" in op) {
        if (op.text.includes("\n")) {
          throw new Error("HTTP 422: replace に複数行");
        }
        lines[find(op.replace)] = { id: op.replace, text: op.text };
        continue;
      }
      const added = op.text.split("\n").map((text) => ({ id: `N${next++}`, text }));
      lines.splice(op.insertBefore === "_end" ? lines.length : find(op.insertBefore), 0, ...added);
    }
    snapshots.push(served(lines));
  };
  return {
    apply,
    applied,
    snapshots,
    readPage: async (): Promise<Page> => ({ id: initial.id, lines: [...lines] }),
    lines: () => [...lines],
    texts: () => lines.map((line) => line.text),
  };
}

const silent = () => undefined;

const bundle = (lines: readonly string[]) => `${lines.join("\n")}\n`;

// 1 リクエストに載らない大きさにして、挿入も削除も複数回に割れるようにする
const OLD = Array.from({ length: 1_500 }, (_, i) => `old ${i} ${"y".repeat(40)}`);
const NEW = Array.from({ length: 1_200 }, (_, i) => `new ${i} ${"z".repeat(40)}`);
const FINAL = ["dev", SCRIPT_TITLE, ...NEW.map((line) => ` ${line}`)];
const INSERTS = planPaste(page(OLD), bundle(NEW)).insertOps.length;

describe("planPaste", () => {
  it("**消す行はページのスナップショットから決め、古い見出しは最後に消す** (Issue #105・#166)", () => {
    const plan = planPaste(page(["a", "b", "c"]), bundle(["x"]));

    expect(plan.deleteOps.flat()).toEqual([
      { delete: "C0" },
      { delete: "C1" },
      { delete: "C2" },
      { delete: "L1" },
    ]);
    expect(plan.oldTitleId).toBe("L1");
    expect(plan.oldLines).toBe(3);
    expect(plan.newLines).toBe(1);
  });

  it("**新しいバンドルは配られない名前 (script.next.js) の見出しごと挿す**。末尾まで続くなら `_end`", () => {
    const plan = planPaste(page(["a"]), bundle(["x", "y"]));

    expect(plan.anchor).toBe("_end");
    expect(plan.insertOps.flat()).toEqual([
      { insertBefore: "_end", text: `${NEXT_TITLE}\n x\n y` },
    ]);
  });

  it("**コード記法の外に何か書いてあれば、その手前に挿す** (末尾に足すとコード記法から外れる)", () => {
    const plan = planPaste(page(["a"], ["", "この下は関係ない"]), bundle(["x"]));

    expect(plan.anchor).toBe("T0");
    // 消すのはコード記法の中と古い見出しだけ
    expect(plan.deleteOps.flat()).toEqual([{ delete: "C0" }, { delete: "L1" }]);
  });

  it("空行は 1 スペースになる (コード記法から外れない)", () => {
    const plan = planPaste(page([]), bundle(["x", "", "y"]));

    expect(plan.insertOps.flat()).toEqual([
      { insertBefore: "_end", text: `${NEXT_TITLE}\n x\n \n y` },
    ]);
  });

  it("コード記法が無いページは断る", () => {
    expect(() => planPaste({ id: "P", lines: [{ id: "L0", text: "dev" }] }, bundle(["x"]))).toThrow(
      /code:script\.js/,
    );
  });

  it("**前に止まった残骸 (script.next.js / script.old.js) があれば断る** (切り替えで見出しを取り違える)", () => {
    for (const leftover of [NEXT_TITLE, OLD_TITLE]) {
      expect(() => planPaste(page(["a"], [leftover, " x"]), bundle(["x"]))).toThrow(/残骸/);
    }
  });
});

describe("planSwap", () => {
  const inserted = (extra: readonly Line[] = []): Page => ({
    id: "P",
    lines: [
      ...page(["a"]).lines,
      { id: "N0", text: NEXT_TITLE },
      { id: "N1", text: " x" },
      ...extra,
    ],
  });

  it("**古い見出しを script.old.js に、新しい見出しを script.js にする 1 回の ops**", () => {
    expect(planSwap(inserted(), "L1")).toEqual([
      { replace: "L1", text: OLD_TITLE },
      { replace: "N0", text: SCRIPT_TITLE },
    ]);
  });

  it("既に切り替わっていれば何もしない (届いたのに応答だけ失敗したとき)", () => {
    const swapped: Page = {
      id: "P",
      lines: [
        { id: "L0", text: "dev" },
        { id: "L1", text: OLD_TITLE },
        { id: "C0", text: " a" },
        { id: "N0", text: SCRIPT_TITLE },
      ],
    };
    expect(planSwap(swapped, "L1")).toBeUndefined();
  });

  it("新しい見出しが 1 つでなければ断る", () => {
    expect(() => planSwap(page(["a"]), "L1")).toThrow(/0 個/);
    expect(() => planSwap(inserted([{ id: "N9", text: NEXT_TITLE }]), "L1")).toThrow(/2 個/);
  });
});

describe("pasteBundle", () => {
  it("**ops を 1 回当てるたびに、配られる script.js は旧か新のどちらか丸ごと** (#166)", async () => {
    const target = editable(page(OLD));

    const plan = await pasteBundle(page(OLD), bundle(NEW), {
      apply: target.apply,
      readPage: target.readPage,
      log: silent,
    });

    expect(plan.insertOps.length).toBeGreaterThan(1);
    expect(plan.deleteOps.length).toBeGreaterThan(1);
    // 挿入がすべて先、切り替えが 1 回、削除がすべて後
    expect(target.applied.map((label) => label.slice(0, 2))).toEqual([
      ...Array(plan.insertOps.length).fill("挿入"),
      "切り",
      ...Array(plan.deleteOps.length).fill("削除"),
    ]);
    const before = OLD.join("\n");
    const after = NEW.join("\n");
    target.snapshots.forEach((snapshot, i) => {
      expect([before, after], `${target.applied[i]} の直後`).toContain(snapshot);
    });
    // 切り替えの 1 回で旧から新へ移る
    expect(target.snapshots.indexOf(after)).toBe(plan.insertOps.length);
    expect(target.texts()).toEqual(FINAL);
  });

  it.each([
    ["挿入 2", { inserts: 1, swapped: false, deletes: 0 }],
    ["切り替え", { inserts: INSERTS, swapped: false, deletes: 0 }],
    ["削除 2", { inserts: INSERTS, swapped: true, deletes: 1 }],
  ])(
    "**%s で止まっても、読み直したページから宛先と消す行を決め直さずに続ける** (Issue #105・#166)",
    async (failAt, expected) => {
      const snapshot = page(OLD);
      const target = editable(snapshot);
      let state: Progress | undefined;

      // 1 回目: failAt で落ちる
      await expect(
        pasteBundle(snapshot, bundle(NEW), {
          apply: async (ops, label) => {
            if (label.startsWith(failAt)) {
              throw new Error("HTTP 503 Service Unavailable");
            }
            await target.apply(ops, label);
          },
          readPage: target.readPage,
          log: silent,
          remember: async (done) => {
            state = done;
          },
        }),
      ).rejects.toThrow(/503[\s\S]*script\.js は/);
      expect(state).toMatchObject({ ...expected, anchor: "_end", oldTitleId: "L1" });

      // 2 回目: **ページを読み直してから**再開する (本物と同じ手順)。挿入済みの行が混ざっている
      const reread = await target.readPage();
      await pasteBundle(reread, bundle(NEW), {
        apply: target.apply,
        readPage: target.readPage,
        log: silent,
        ...(state ? { resume: state } : {}),
      });

      expect(target.texts()).toEqual(FINAL);
      // 止まっていたあいだも含め、配られたのは旧か新のどちらか丸ごと
      for (const snapshot of target.snapshots) {
        expect([OLD.join("\n"), NEW.join("\n")]).toContain(snapshot);
      }
    },
  );

  it("**切り替えが届いたのに応答だけ失敗しても、再開で二重に切り替えない**", async () => {
    const target = editable(page(OLD));
    let state: Progress | undefined;

    await expect(
      pasteBundle(page(OLD), bundle(NEW), {
        apply: async (ops, label) => {
          await target.apply(ops, label);
          if (label === "切り替え") {
            throw new Error("HTTP 503 Service Unavailable");
          }
        },
        readPage: target.readPage,
        log: silent,
        remember: async (done) => {
          state = done;
        },
      }),
    ).rejects.toThrow("503");
    expect(state?.swapped).toBe(false);

    await pasteBundle(await target.readPage(), bundle(NEW), {
      apply: target.apply,
      readPage: target.readPage,
      log: silent,
      ...(state ? { resume: state } : {}),
    });
    expect(target.applied.filter((label) => label === "切り替え")).toHaveLength(1);
    expect(target.texts()).toEqual(FINAL);
  });
});

describe("withRetries (#166)", () => {
  const run = async (failures: readonly string[]) => {
    const waited: number[] = [];
    let calls = 0;
    const result = withRetries(
      async () => {
        const failure = failures[calls++];
        if (failure !== undefined) {
          throw new Error(failure);
        }
      },
      "挿入 1/5",
      { log: silent, wait: async (ms) => waited.push(ms) },
    );
    return { result, waited, calls: () => calls };
  };

  it("**一時的な失敗は、間隔を伸ばしながら通るまで試し直す**", async () => {
    const t = await run([
      "HTTP 503 Service Unavailable",
      "<!DOCTYPE html>",
      "HTTP 409 NotFastForward",
    ]);
    await t.result;
    expect(t.waited).toEqual([2_000, 4_000, 8_000]);
    expect(t.calls()).toBe(4);
  });

  it("**直らない失敗 (422 など) は 1 回で止める**", async () => {
    const t = await run(["HTTP 422 Unprocessable Entity"]);
    await expect(t.result).rejects.toThrow(/試し直しても通らない/);
    expect(t.calls()).toBe(1);
    expect(t.waited).toEqual([]);
  });

  it("試し尽くしたら止める", async () => {
    const t = await run(Array(10).fill("HTTP 503 Service Unavailable"));
    await expect(t.result).rejects.toThrow(`${RETRY_WAITS_MS.length + 1} 回試して通らなかった`);
    expect(t.waited).toEqual(RETRY_WAITS_MS);
  });

  it("**待ちは合計 3 分以上で、1 回は 60 秒まで** (大きいページの 503 が 1 分以上続く。#180)", () => {
    const total = RETRY_WAITS_MS.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(180_000);
    expect(Math.max(...RETRY_WAITS_MS)).toBeLessThanOrEqual(60_000);
    // 間隔は減らない
    RETRY_WAITS_MS.forEach((ms, i) => {
      expect(ms).toBeGreaterThanOrEqual(RETRY_WAITS_MS[i - 1] ?? 0);
    });
  });

  it("isRetryable: 4xx の一部だけを直らない失敗とみなす", () => {
    for (const status of [400, 401, 403, 404, 422]) {
      expect(isRetryable(`Command failed\nHTTP ${status} x`)).toBe(false);
    }
    for (const message of [
      "HTTP 409 NotFastForward",
      "HTTP 503",
      "HTTP 502",
      "<html>",
      "ECONNRESET",
    ]) {
      expect(isRetryable(message)).toBe(true);
    }
  });
});

describe("chunkByBytes", () => {
  it("**バイト数で割る** (行数ではない。日本語を含む行があるため)", () => {
    const chunks = chunkByBytes(["あいう", "えお", "x"], 10);

    // "あいう" は 9 バイト + 改行 1 で 10。次の行は入らない
    expect(chunks).toEqual([["あいう"], ["えお", "x"]]);
  });

  it("上限より長い 1 行は、単独の塊として通す (割れないので落とさない)", () => {
    expect(chunkByBytes(["x".repeat(50)], 10)).toEqual([["x".repeat(50)]]);
  });
});

describe("worktreeProblems (#138)", () => {
  const main = "933832cf0000000000000000000000000000abcd";
  const older = "5938070a0000000000000000000000000000abcd";

  it("**HEAD が origin/main と同じで、変更が無ければ問題なし**", () => {
    expect(worktreeProblems({ head: main, originMain: main, dirty: false })).toEqual([]);
  });

  it("**HEAD が origin/main と違えば止める** — 古い版に戻す・修正が届かないのに成功して見える", () => {
    const problems = worktreeProblems({ head: older, originMain: main, dirty: false });

    expect(problems).toHaveLength(1);
    // どのコミットとどのコミットが違うのかと、直し方 (ビルドし直す・意図して外す) が分かる
    expect(problems[0]).toContain("5938070");
    expect(problems[0]).toContain("933832c");
    expect(problems[0]).toContain("npm run build:userscript");
    expect(problems[0]).toContain("--allow-stale");
  });

  it("**追跡しているファイルに未コミットの変更があれば止める**", () => {
    const problems = worktreeProblems({ head: main, originMain: main, dirty: true });

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("未コミット");
  });

  it("**両方なら両方を出す**", () => {
    expect(worktreeProblems({ head: older, originMain: main, dirty: true })).toHaveLength(2);
  });
});

describe("worktreePaths (#214)", () => {
  it("**`git worktree list --porcelain` の worktree 行だけを取り出す** (prunable や detached の行も含む)", () => {
    const porcelain = [
      "worktree /repo",
      "HEAD 0b2ebe1",
      "branch refs/heads/main",
      "",
      "worktree /repo/.claude/worktrees/a b",
      "HEAD 0b2ebe1",
      "detached",
      "prunable gitdir file points to non-existent location",
      "",
    ].join("\n");

    expect(worktreePaths(porcelain)).toEqual(["/repo", "/repo/.claude/worktrees/a b"]);
  });
});

describe("strayStates (#214)", () => {
  const stray = (page: string): StrayState => ({
    worktree: "/repo/.claude/worktrees/other",
    path: `/repo/.claude/worktrees/other/dist/paste-${page}.state.json`,
    page,
    modified: new Date("2026-09-29T10:00:00Z"),
  });

  it("**ほかの worktree に記録が無ければ何も言わない**", () => {
    expect(strayStates([], "b-0123456789ab")).toEqual({ blocking: [], notices: [] });
  });

  it("**これから貼るページの記録があれば止める** — こちらでは続きから再開できない", () => {
    const { blocking, notices } = strayStates([stray("v1")], "v1");

    expect(notices).toEqual([]);
    expect(blocking).toHaveLength(1);
    // どこで再開すればよいか (worktree・記録のパス・日時) が分かる
    expect(blocking[0]).toContain("/repo/.claude/worktrees/other/dist/paste-v1.state.json");
    expect(blocking[0]).toContain("2026-09-29T10:00:00.000Z");
    expect(blocking[0]).toContain("続きから再開");
  });

  it("**別のページの記録なら知らせるだけで止めない** — 古い残骸 1 つで配布が止まらない", () => {
    const { blocking, notices } = strayStates([stray("b-aaaaaaaaaaaa")], "b-0123456789ab");

    expect(blocking).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("b-aaaaaaaaaaaa");
    expect(notices[0]).toContain("/repo/.claude/worktrees/other");
  });

  it("**混ざっていれば、同じページだけを止める側に分ける**", () => {
    const { blocking, notices } = strayStates(
      [stray("b-aaaaaaaaaaaa"), stray("v1"), stray("b-bbbbbbbbbbbb")],
      "v1",
    );

    expect(blocking).toHaveLength(1);
    expect(notices).toHaveLength(2);
  });
});

describe("parseArgs (#138・#255)", () => {
  it("build は省略できるバンドルのパスを取る", () => {
    expect(parseArgs(["build"])).toEqual({
      command: "build",
      bundlePath: undefined,
      allowStale: false,
    });
    expect(parseArgs(["build", "dist/other.js"])).toEqual({
      command: "build",
      bundlePath: "dist/other.js",
      allowStale: false,
    });
  });

  it("**`--allow-stale` は位置を問わず、検査を外す印になる**", () => {
    expect(parseArgs(["build", "--allow-stale"]).allowStale).toBe(true);
    expect(parseArgs(["point", "--allow-stale", "v1"])).toEqual({
      command: "point",
      pointer: "v1",
      target: undefined,
      create: false,
      allowStale: true,
    });
  });

  it("point はポインタと、省略できる行き先と --create を取る", () => {
    expect(parseArgs(["point", "v1", "b-0123456789ab", "--create"])).toEqual({
      command: "point",
      pointer: "v1",
      target: "b-0123456789ab",
      create: true,
      allowStale: false,
    });
  });

  it("**知らないフラグは断る** (綴りを間違えて検査を外したつもりになるのを防ぐ)", () => {
    expect(() => parseArgs(["build", "--allow-stalee"])).toThrow(/--allow-stalee/);
    // --create は point だけ
    expect(() => parseArgs(["build", "--create"])).toThrow(/--create/);
  });

  it("サブコマンドが無いか知らなければ断る (古い `paste -- <page>` の形も)", () => {
    expect(() => parseArgs([])).toThrow(/build か point/);
    expect(() => parseArgs(["v1"])).toThrow(/build か point/);
  });

  it("**ビルドのページをポインタにしない・行き先はビルドのページだけ**", () => {
    expect(() => parseArgs(["point"])).toThrow(/point <pointer>/);
    expect(() => parseArgs(["point", "b-0123456789ab"])).toThrow(/ポインタにはしない/);
    expect(() => parseArgs(["point", "v1", "v2"])).toThrow(/b-<12 桁>/);
    expect(() => parseArgs(["point", "v1", "b-0123456789ab", "extra"])).toThrow(/point <pointer>/);
  });
});

describe("ビルドのページとポインタ (#255)", () => {
  const bundle = stamp("// banner\nrun();\n", { commit: "6f1103c", date: "2026-10-08" });
  const build = parseFingerprint(bundle)?.build ?? "";
  /** 題 + コード記法 + 任意の後ろの行 */
  const titled = (title: string, code: readonly string[], trailing: readonly string[] = []) => ({
    ...page(code, trailing),
    lines: [{ id: "L0", text: title }, ...page(code, trailing).lines.slice(1)],
  });

  it("ページ名は b- + 指紋の build", () => {
    expect(buildPageName(bundle)).toBe(`b-${build}`);
  });

  it("**指紋が無い・本体と合わないバンドルからはページを作らない**", () => {
    expect(() => buildPageName("run();\n")).toThrow(/指紋が無い/);
    expect(() => buildPageName(bundle.replace("run();", "run(1);"))).toThrow(/合わない/);
  });

  it("ポインタは 1 行の import で、読み戻せる", () => {
    const text = pointerText("b-0123456789ab");
    expect(text).toBe('import "/api/code/cosense-grass/b-0123456789ab/script.js";');
    expect(parsePointer(text)).toBe("b-0123456789ab");
  });

  it("ポインタでない中身・別のプロジェクトへの import は行き先にしない", () => {
    expect(parsePointer(bundle)).toBeUndefined();
    expect(parsePointer('import "/api/code/other/b-0123456789ab/script.js";')).toBeUndefined();
    expect(parsePointer(`${pointerText("b-0123456789ab")}\nrun();`)).toBeUndefined();
  });

  it("codeOf はコード記法の中身だけを返す (後ろの行は含めない)", () => {
    expect(
      codeOf(
        page(
          ["a", "", "b"].map((x) => x),
          ["説明"],
        ),
      ),
    ).toBe("a\n\nb");
    expect(codeOf({ id: "P", lines: [{ id: "L0", text: "v1" }] })).toBeUndefined();
  });

  it("**行き先は名前・指紋・本体が合うビルドのページだけ**", () => {
    const name = `b-${build}`;
    const lines = bundle.slice(0, -1).split("\n");
    expect(buildPageProblem(name, titled(name, lines))).toBeUndefined();
    // 無い・貼りかけ (仮の 1 行のまま)・別のビルド・手で書き換えた
    expect(buildPageProblem(name, undefined)).toMatch(/paste:build/);
    expect(buildPageProblem(name, titled(name, ["// 貼り付け中"]))).toMatch(/合わない/);
    expect(buildPageProblem("b-000000000000", titled("b-000000000000", lines))).toMatch(/合わない/);
    expect(
      buildPageProblem(
        name,
        titled(
          name,
          lines.map((x) => x.replace("run();", "run(1);")),
        ),
      ),
    ).toMatch(/合わない/);
    expect(buildPageProblem("v1", titled("v1", lines))).toMatch(/ビルドのページの名前/);
  });

  it("**新しく作ったビルドのページは、そのまま差し替えられる形** (2 行目が見出し、本体は後ろの説明の手前に入る)", async () => {
    const name = `b-${build}`;
    const [title = "", ...rest] = newBuildPageBody(name).split("\n");
    const created: Page = {
      id: "PAGE",
      lines: [title, ...rest].map((text, i) => ({ id: `L${i}`, text })),
    };
    const edit = editable(created);

    await pasteBundle(created, bundle, { apply: edit.apply, readPage: edit.readPage, log: silent });

    expect(served(edit.lines())).toBe(bundle.slice(0, -1));
    expect(buildPageProblem(name, await edit.readPage())).toBeUndefined();
    // 説明の行はコード記法の外に残る
    expect(edit.texts().at(-1)).toContain("中身を書き換えない");
  });

  it("**本体を持つ v1 をポインタに差し替えると、配られるのは import の 1 行だけになる** (初回の移行)", async () => {
    const edit = editable(titled("v1", OLD));

    await pasteBundle(titled("v1", OLD), `${pointerText("b-0123456789ab")}\n`, {
      apply: edit.apply,
      readPage: edit.readPage,
      log: silent,
    });

    expect(served(edit.lines())).toBe(pointerText("b-0123456789ab"));
    expect(codeOf(await edit.readPage())).toBe(pointerText("b-0123456789ab"));
    // どこで止まっても、配られるのは古い本体かポインタのどちらか丸ごと
    for (const snapshot of edit.snapshots) {
      expect([OLD.join("\n"), pointerText("b-0123456789ab")]).toContain(snapshot);
    }
  });

  it("新しいポインタのページは 1 回で作り終わる形", () => {
    const [, title, code] = newPointerPageBody("v2", "b-0123456789ab").split("\n");
    expect(title).toBe(SCRIPT_TITLE);
    expect(code).toBe(` ${pointerText("b-0123456789ab")}`);
  });
});

describe("explainCosenseFailure (#137)", () => {
  it("**cosense が PATH に無い (ENOENT) ときは、入れ方と PAT の設定を案内する**", () => {
    const error = Object.assign(new Error("spawn cosense ENOENT"), { code: "ENOENT" });

    const text = explainCosenseFailure(error);

    expect(text).toContain("@helpfeel/cosense-cli");
    expect(text).toContain("cosense-cli プラグイン");
    expect(text).toContain("cosense login https://scrapbox.io");
  });

  it("**PAT が無いときも、ログインの案内にする**", () => {
    const error = Object.assign(new Error("Command failed: cosense readPage https://x"), {
      stderr:
        "No Personal Access Token found for https://scrapbox.io. Run `cosense login https://scrapbox.io`",
    });

    expect(explainCosenseFailure(error)).toContain("cosense login https://scrapbox.io");
  });

  it("**それ以外の失敗 (503 など) は案内を付けない** — 試し直しの対象を横取りしない", () => {
    expect(explainCosenseFailure(new Error("HTTP 503 Service Unavailable"))).toBeUndefined();
    expect(explainCosenseFailure("文字列")).toBeUndefined();
  });
});

describe("alreadyPasted", () => {
  const bundle = stamp("// banner\nrun();\n", { commit: "6f1103c", date: "2026-10-08" });
  const [fingerprint = "", ...rest] = bundle.slice(0, -1).split("\n");
  const base = { bodyMatches: true, resuming: false, bundleText: bundle };

  it("本体が一致し、ページ冒頭に同じ build の指紋があれば貼らない", () => {
    expect(alreadyPasted({ ...base, page: page([fingerprint, ...rest]) })).toBe(true);
  });

  it("commit だけ違う指紋なら貼らない (コードは同じ)", () => {
    const other = fingerprint.replace("6f1103c", "abcdef0");
    expect(alreadyPasted({ ...base, page: page([other, ...rest]) })).toBe(true);
  });

  it("本体が一致しても、指紋が無いページには貼る (どのコードか分かるようにする)", () => {
    expect(alreadyPasted({ ...base, page: page(rest) })).toBe(false);
  });

  it("本体が違えば貼る", () => {
    expect(alreadyPasted({ ...base, bodyMatches: false, page: page([fingerprint, ...rest]) })).toBe(
      false,
    );
  });

  it("途中経過があれば続ける", () => {
    expect(alreadyPasted({ ...base, resuming: true, page: page([fingerprint, ...rest]) })).toBe(
      false,
    );
  });
});
