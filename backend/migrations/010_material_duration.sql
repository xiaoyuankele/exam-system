ALTER TABLE materials ADD COLUMN duration_seconds REAL CHECK (duration_seconds > 0);
