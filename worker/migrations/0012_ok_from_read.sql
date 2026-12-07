-- Read papers without a mark get OK
INSERT INTO feedback (entry_id, mark, date)
SELECT entry_id, 'ok', date FROM read_state
WHERE entry_id NOT IN (SELECT entry_id FROM feedback);
