ALTER TABLE paper_pages ADD COLUMN revision TEXT NOT NULL DEFAULT '';
UPDATE paper_pages SET revision = lower(hex(randomblob(16)));
