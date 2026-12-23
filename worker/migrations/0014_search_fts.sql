CREATE VIRTUAL TABLE entries_fts USING fts5(
	title,
	authors,
	abstract,
	description,
	source,
	venue,
	tokenize='trigram'
);

CREATE VIRTUAL TABLE comments_fts USING fts5(
	text,
	tokenize='trigram'
);

CREATE VIRTUAL TABLE takeaways_fts USING fts5(
	takeaway,
	tokenize='trigram'
);

INSERT INTO entries_fts(rowid, title, authors, abstract, description, source, venue)
SELECT
	seq,
	json_extract(json, '$.title'),
	json_extract(json, '$.authors'),
	json_extract(json, '$.abstract'),
	json_extract(json, '$.description'),
	json_extract(json, '$.source'),
	json_extract(json, '$.venue')
FROM entries;

INSERT INTO comments_fts(rowid, text)
SELECT rowid, text FROM comments;

INSERT INTO takeaways_fts(rowid, takeaway)
SELECT rowid, takeaway FROM takeaways;

CREATE TRIGGER entries_fts_ai AFTER INSERT ON entries BEGIN
	DELETE FROM entries_fts WHERE rowid = new.seq;
	INSERT INTO entries_fts(rowid, title, authors, abstract, description, source, venue)
	VALUES (
		new.seq,
		json_extract(new.json, '$.title'),
		json_extract(new.json, '$.authors'),
		json_extract(new.json, '$.abstract'),
		json_extract(new.json, '$.description'),
		json_extract(new.json, '$.source'),
		json_extract(new.json, '$.venue')
	);
END;

CREATE TRIGGER entries_fts_ad AFTER DELETE ON entries BEGIN
	DELETE FROM entries_fts WHERE rowid = old.seq;
END;

CREATE TRIGGER entries_fts_au AFTER UPDATE ON entries BEGIN
	DELETE FROM entries_fts WHERE rowid = old.seq;
	INSERT INTO entries_fts(rowid, title, authors, abstract, description, source, venue)
	VALUES (
		new.seq,
		json_extract(new.json, '$.title'),
		json_extract(new.json, '$.authors'),
		json_extract(new.json, '$.abstract'),
		json_extract(new.json, '$.description'),
		json_extract(new.json, '$.source'),
		json_extract(new.json, '$.venue')
	);
END;

CREATE TRIGGER comments_fts_ai AFTER INSERT ON comments BEGIN
	DELETE FROM comments_fts WHERE rowid = new.rowid;
	INSERT INTO comments_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TRIGGER comments_fts_ad AFTER DELETE ON comments BEGIN
	DELETE FROM comments_fts WHERE rowid = old.rowid;
END;

CREATE TRIGGER comments_fts_au AFTER UPDATE ON comments BEGIN
	DELETE FROM comments_fts WHERE rowid = old.rowid;
	INSERT INTO comments_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TRIGGER takeaways_fts_ai AFTER INSERT ON takeaways BEGIN
	DELETE FROM takeaways_fts WHERE rowid = new.rowid;
	INSERT INTO takeaways_fts(rowid, takeaway) VALUES (new.rowid, new.takeaway);
END;

CREATE TRIGGER takeaways_fts_ad AFTER DELETE ON takeaways BEGIN
	DELETE FROM takeaways_fts WHERE rowid = old.rowid;
END;

CREATE TRIGGER takeaways_fts_au AFTER UPDATE ON takeaways BEGIN
	DELETE FROM takeaways_fts WHERE rowid = old.rowid;
	INSERT INTO takeaways_fts(rowid, takeaway) VALUES (new.rowid, new.takeaway);
END;
