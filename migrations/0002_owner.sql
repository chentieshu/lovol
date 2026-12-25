-- Existing approvals, credentials, account IDs and cookies are retained.
ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1));
ALTER TABLE users ADD COLUMN access_mask INTEGER NOT NULL DEFAULT 7 CHECK(access_mask BETWEEN 0 AND 7);
ALTER TABLE users ADD COLUMN revision TEXT NOT NULL DEFAULT '0';
ALTER TABLE users ADD COLUMN last_login INTEGER;
CREATE TABLE access_policy (
  id INTEGER PRIMARY KEY CHECK(id=1),
  registration INTEGER NOT NULL DEFAULT 1 CHECK(registration IN (0,1)),
  session_days INTEGER NOT NULL DEFAULT 7 CHECK(session_days IN (1,7,30)),
  revision TEXT NOT NULL DEFAULT '0'
);
INSERT INTO access_policy(id) VALUES(1);
CREATE TABLE admin_events (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  subject TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX admin_events_recent ON admin_events(created_at DESC,id);
CREATE INDEX users_review ON users(status,disabled,created_at);
CREATE INDEX usage_recent ON usage_events(created_at,kind);
