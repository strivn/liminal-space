-- Counts papers without reading entries
CREATE INDEX entries_papers ON entries(date, id) WHERE json_extract(json, '$.type') = 'paper';
