CREATE TABLE notification_sends (kind TEXT NOT NULL, date TEXT NOT NULL, PRIMARY KEY (kind, date));
CREATE INDEX read_state_date ON read_state(date);
