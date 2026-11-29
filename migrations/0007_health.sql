-- 健康値 (design §5、ADR-0030)。Cron が日ごとに「記録を送ってきた利用者の数」を数えて置き、
-- `GET /v1/health.json` が読む。Cosense の仕様が変わって記録が届かなくなったことに気付くため。
--
-- **数だけを持つ。** uid もプロジェクトも持たない。day は daily と同じクライアントのローカル日付。
-- 受け口は触らない (書き込みは Cron の 1 日 15 行ほど)。30 日より古い行は Cron が消す。
CREATE TABLE health (
  day     TEXT NOT NULL PRIMARY KEY,  -- YYYY-MM-DD
  senders INTEGER NOT NULL,           -- その日の daily に行がある uid の数
  checked INTEGER NOT NULL            -- 数えた Cron の予定時刻 (unix 秒)
) WITHOUT ROWID;
