/**
 * 健康値 (design §6、ADR-0030)。**Cosense の仕様が変わって記録が届かなくなったことに、外から気付くため。**
 *
 * どこが壊れても (CSP・`window.scrapbox`・REST・WebSocket)、最後は「記録が届かない」に表れる。
 * Cron が日ごとに送ってきた利用者の数を `health` に置き、`GET /v1/health.json` が数字だけを返す。
 * 読むのは GitHub Actions の見張り (`scripts/watch-cosense.ts`) で、急に 0 になったら Issue で知らせる。
 *
 * - **返すのは日付と人数だけ。** uid・プロジェクト・時刻の細かさは出さない (privacy の「共有される範囲」に書いてある)
 * - **リクエストのたびに daily を数えない。** 未認証で叩ける URL から全走査させると、D1 の rows read を外から食われる。
 *   数えるのは Cron の 1 日 1 回で、応答は `health` の高々 30 行を読むだけ
 */
import { fromEpochDay } from "../shared/epoch-day.ts";

export const HEALTH_PATH = "/v1/health.json";

/** Cron が数え直す日数 (今日を含めて遡る)。届くのが遅れた記録 (次に開いたときに送られる) を拾い直すため */
const HEALTH_RECOUNT_DAYS = 14;

/** `health` に残す日数。これより古い行は Cron が消す */
const HEALTH_RETENTION_DAYS = 30;

const DAY_MS = 86_400_000;

/** 見張りが読む形。`checked` が null なら Cron がまだ一度も数えていない */
export type Health = {
  readonly checked: string | null;
  readonly days: readonly { readonly day: string; readonly senders: number }[];
};

/**
 * 直近 `HEALTH_RECOUNT_DAYS` 日の送り手の数を数えて `health` に置き、古い行を消す。数え直した日数を返す。
 *
 * **0 人の日も 0 で書く。** 書かないと「数えて 0」と「数えていない」が見分けられない。
 * day はクライアントのローカル日付なので、UTC の明日 (UTC+14 の今日) の行があればそれも数える。
 */
export async function recordHealth(db: D1Database, nowMs: number): Promise<number> {
  const today = Math.floor(nowMs / DAY_MS);
  const from = fromEpochDay(today - (HEALTH_RECOUNT_DAYS - 1));
  const { results } = await db
    .prepare("SELECT day, COUNT(DISTINCT uid) AS senders FROM daily WHERE day >= ? GROUP BY day")
    .bind(from)
    .all<{ day: string; senders: number }>();

  const counts = new Map<string, number>();
  for (let i = HEALTH_RECOUNT_DAYS - 1; i >= 0; i--) {
    counts.set(fromEpochDay(today - i), 0);
  }
  for (const row of results) {
    counts.set(row.day, Number(row.senders));
  }

  const checked = Math.floor(nowMs / 1000);
  const rows = [...counts].map(([day, senders]) => [day, senders]);
  // 行ごとに文を分けず、JSON 1 つを `json_each` で展開する (cron.ts の backfill と同じ理由)
  await db.batch([
    db
      .prepare(
        `INSERT INTO health (day, senders, checked)
         SELECT json_extract(v.value, '$[0]'), json_extract(v.value, '$[1]'), ?
         FROM json_each(?) AS v WHERE true
         ON CONFLICT (day) DO UPDATE SET senders = excluded.senders, checked = excluded.checked`,
      )
      .bind(checked, JSON.stringify(rows)),
    db
      .prepare("DELETE FROM health WHERE day < ?")
      .bind(fromEpochDay(today - (HEALTH_RETENTION_DAYS - 1))),
  ]);
  return rows.length;
}

/** `health` を読む。`checked` は全行の最新 (Cron が最後に数えた時刻) */
export async function loadHealth(db: D1Database): Promise<Health> {
  const { results } = await db
    .prepare("SELECT day, senders, checked FROM health ORDER BY day")
    .all<{ day: string; senders: number; checked: number }>();
  const latest = results.reduce((max, row) => Math.max(max, Number(row.checked)), 0);
  return {
    checked: results.length === 0 ? null : new Date(latest * 1000).toISOString(),
    days: results.map((row) => ({ day: row.day, senders: Number(row.senders) })),
  };
}
