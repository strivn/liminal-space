-- Earlier comments are the owner's
ALTER TABLE comments ADD COLUMN author TEXT NOT NULL DEFAULT 'owner';
