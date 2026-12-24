-- D1 schema for anonymous aggregate visitor counter & 30-day salted epoch deduplication
CREATE TABLE IF NOT EXISTS site_counter (
	id TEXT PRIMARY KEY,
	count INTEGER NOT NULL DEFAULT 0
);

-- Legacy table/column names preserved for live D1 compatibility:
-- `day` stores the 30-day epoch expiry date (YYYY-MM-DD), purged lazily on new unique inserts.
CREATE TABLE IF NOT EXISTS daily_visitors (
	hash TEXT PRIMARY KEY,
	day TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_daily_visitors_day ON daily_visitors (day);
