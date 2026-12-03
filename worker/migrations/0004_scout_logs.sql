CREATE TABLE scout_logs (id TEXT PRIMARY KEY, date TEXT NOT NULL, log TEXT NOT NULL, updated TEXT NOT NULL);
CREATE INDEX scout_logs_date ON scout_logs(date);
