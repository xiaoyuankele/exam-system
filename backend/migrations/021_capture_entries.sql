-- Older suggestions cannot tell us how a person edited the final categories.
ALTER TABLE learning_captures ADD COLUMN filed_entries_json TEXT NOT NULL DEFAULT '[]';
