-- Editing the library card does not open the document or revise its transcript.
ALTER TABLE materials ADD COLUMN metadata_revision INTEGER NOT NULL DEFAULT 0 CHECK (metadata_revision >= 0);
ALTER TABLE materials ADD COLUMN course TEXT NOT NULL DEFAULT '';
ALTER TABLE materials ADD COLUMN teacher TEXT NOT NULL DEFAULT '';
ALTER TABLE materials ADD COLUMN chapter TEXT NOT NULL DEFAULT '';
ALTER TABLE materials ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_type(tags_json) = 'array');
