-- D1 schema for anonymous aggregate visitor counter & 30-day salted epoch deduplication
CREATE TABLE IF NOT EXISTS site_counter (
	id TEXT PRIMARY KEY,
	count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS daily_visitors (
	hash TEXT PRIMARY KEY,
	day TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_daily_visitors_day ON daily_visitors (day);
