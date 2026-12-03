-- Old likes become OK
UPDATE feedback SET mark = 'ok' WHERE mark = 'like';
