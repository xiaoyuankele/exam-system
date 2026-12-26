-- A note can own a drawing before its first save. A capture can outlive
-- the source material. Host checks run in the same writer as each mutation.
CREATE TABLE artworks (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('note','example','capture','review')),
    owner_id TEXT NOT NULL,
    material_id TEXT,
    question_id TEXT,
    revision INTEGER NOT NULL CHECK (revision > 0),
    source_json TEXT CHECK (source_json IS NULL OR json_valid(source_json)),
    scene_json TEXT NOT NULL CHECK (json_valid(scene_json)),
    original BLOB CHECK (original IS NULL OR length(original) BETWEEN 1 AND 15728640),
    original_mime TEXT,
    original_digest TEXT,
    preview BLOB NOT NULL CHECK (length(preview) BETWEEN 1 AND 15728640),
    preview_mime TEXT NOT NULL,
    preview_digest TEXT NOT NULL,
    CHECK ((kind='review')=(question_id IS NOT NULL)),
    CHECK (kind<>'note' OR (material_id IS NOT NULL AND revision=1)),
    CHECK (source_json IS NULL OR original IS NOT NULL),
    CHECK ((original IS NULL)=(original_mime IS NULL) AND (original IS NULL)=(original_digest IS NULL))
);
CREATE INDEX artwork_owner ON artworks(kind,owner_id,question_id);
CREATE INDEX artwork_notes ON artworks(material_id,owner_id) WHERE kind='note';
