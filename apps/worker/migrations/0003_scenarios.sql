-- F28: random scenarios. Too large for the Chaster configuration (30 rule sets ≈ 180 KB), so they live here.
-- A set belongs to a configuration (also a shared-lock template); a running lock gets its own copy.
CREATE TABLE IF NOT EXISTS scenario_sets (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_scenarios (
  session_id TEXT PRIMARY KEY,
  set_id TEXT,
  version INTEGER NOT NULL,
  json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
