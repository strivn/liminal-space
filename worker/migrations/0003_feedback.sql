CREATE TABLE feedback (entry_id TEXT PRIMARY KEY, mark TEXT NOT NULL, date TEXT NOT NULL);
CREATE INDEX feedback_date ON feedback(date);
