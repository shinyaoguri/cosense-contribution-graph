import { createScheduledController, env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { PH_ALL } from "../../src/shared/ids.ts";
import { HEALTH_PATH, recordHealth } from "../../src/worker/health.ts";
import worker from "../../src/worker/index.ts";

const ORIGIN = "https://grass.example";
// 2026-11-29 03:17 UTC (Cron の予定時刻)
const NOW = Date.parse("2026-11-29T03:17:00Z");

async function insertDaily(uid: string, ph: string, day: string) {
  await env.DB.prepare("INSERT INTO daily (uid, ph, day, w, r) VALUES (?, ?, ?, 1, 0)")
    .bind(uid, ph, day)
    .run();
}

async function healthRows(): Promise<{ day: string; senders: number; checked: number }[]> {
  const { results } = await env.DB.prepare(
    "SELECT day, senders, checked FROM health ORDER BY day",
  ).all<{ day: string; senders: number; checked: number }>();
  return results;
}

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM daily"), env.DB.prepare("DELETE FROM health")]);
});

describe("recordHealth", () => {
  it("**日ごとに uid を重複なく数える** (プロジェクト別の行と全体の行を 1 人と数える)", async () => {
    await insertDaily("a", PH_ALL, "2026-11-28");
    await insertDaily("a", "0123456789abcdef", "2026-11-28");
    await insertDaily("b", PH_ALL, "2026-11-28");
    await insertDaily("a", PH_ALL, "2026-11-27");

    expect(await recordHealth(env.DB, NOW)).toBe(14);

    const rows = await healthRows();
    expect(rows.find((r) => r.day === "2026-11-28")?.senders).toBe(2);
    expect(rows.find((r) => r.day === "2026-11-27")?.senders).toBe(1);
  });

  it("**0 人の日も 0 で書く** (数えていない日と見分けるため)。今日から 14 日分", async () => {
    await recordHealth(env.DB, NOW);

    const rows = await healthRows();
    expect(rows.map((r) => r.day)).toHaveLength(14);
    expect(rows[0]?.day).toBe("2026-11-16");
    expect(rows.at(-1)?.day).toBe("2026-11-29");
    expect(rows.every((r) => r.senders === 0 && r.checked === NOW / 1000)).toBe(true);
  });

  it("**UTC の明日 (UTC+14 の今日) の行も数える**。14 日より前の daily は数えない", async () => {
    await insertDaily("a", PH_ALL, "2026-11-30");
    await insertDaily("a", PH_ALL, "2026-11-15");

    await recordHealth(env.DB, NOW);

    const days = (await healthRows()).map((r) => r.day);
    expect(days).toContain("2026-11-30");
    expect(days).not.toContain("2026-11-15");
  });

  it("**数え直しで上書きし、30 日より古い行を消す**", async () => {
    await env.DB.batch(
      [
        ["2026-10-30", 9],
        ["2026-10-31", 9],
        ["2026-11-28", 9],
      ].map(([day, senders]) =>
        env.DB.prepare("INSERT INTO health (day, senders, checked) VALUES (?, ?, 0)").bind(
          day,
          senders,
        ),
      ),
    );

    await recordHealth(env.DB, NOW);

    const rows = await healthRows();
    // 2026-11-29 の 29 日前が 2026-10-31 (今日を含めて 30 日)
    expect(rows.map((r) => r.day)).not.toContain("2026-10-30");
    expect(rows.find((r) => r.day === "2026-10-31")?.senders).toBe(9);
    expect(rows.find((r) => r.day === "2026-11-28")?.senders).toBe(0);
  });

  it("**Cron から呼ばれる**", async () => {
    await insertDaily("a", PH_ALL, "2026-11-28");
    const controller = createScheduledController({ scheduledTime: NOW, cron: "17 3 * * *" });

    await worker.scheduled(controller, env);

    expect((await healthRows()).find((r) => r.day === "2026-11-28")?.senders).toBe(1);
  });
});

describe(`GET ${HEALTH_PATH}`, () => {
  it("**Cron がまだ数えていなければ checked は null で days は空**", async () => {
    const res = await SELF.fetch(`${ORIGIN}${HEALTH_PATH}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ checked: null, days: [] });
  });

  it("**日付と人数だけを返す**。checked は最後に数えた時刻", async () => {
    await insertDaily("secret-uid", "0123456789abcdef", "2026-11-28");
    await recordHealth(env.DB, NOW);

    const res = await SELF.fetch(`${ORIGIN}${HEALTH_PATH}`);
    const text = await res.text();

    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(text).not.toContain("secret-uid");
    expect(text).not.toContain("0123456789abcdef");
    const body = JSON.parse(text);
    expect(body.checked).toBe("2026-11-29T03:17:00.000Z");
    expect(body.days).toContainEqual({ day: "2026-11-28", senders: 1 });
    expect(Object.keys(body.days[0]).sort()).toEqual(["day", "senders"]);
  });

  it("**ETag が合えば 304**", async () => {
    const first = await SELF.fetch(`${ORIGIN}${HEALTH_PATH}`);
    const etag = first.headers.get("etag") ?? "";
    await first.arrayBuffer();

    const second = await SELF.fetch(`${ORIGIN}${HEALTH_PATH}`, {
      headers: { "if-none-match": etag },
    });

    expect(second.status).toBe(304);
  });
});
