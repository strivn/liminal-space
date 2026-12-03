CREATE TABLE takeaways (
	id TEXT PRIMARY KEY,
	entry_id TEXT NOT NULL,
	takeaway TEXT NOT NULL,
	recall_question TEXT,
	created TEXT NOT NULL,
	edited TEXT,
	source TEXT NOT NULL
);
CREATE INDEX takeaways_entry ON takeaways(entry_id);
