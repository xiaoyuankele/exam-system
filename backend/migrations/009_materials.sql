CREATE TABLE materials (
    id TEXT PRIMARY KEY NOT NULL,
    digest TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    module TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('pdf','text','video','audio')),
    size INTEGER NOT NULL CHECK (size > 0),
    position REAL NOT NULL DEFAULT 0 CHECK (position >= 0),
    updated_at TEXT NOT NULL,
    transcript_status TEXT NOT NULL DEFAULT 'empty'
        CHECK (transcript_status IN ('empty','running','ready','failed')),
    revision INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    worker_pid INTEGER,
    job_id TEXT
);

CREATE TABLE material_transcripts (
    material_id TEXT NOT NULL REFERENCES materials(id),
    revision INTEGER NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('original','manual','machine')),
    raw_text TEXT,
    created_at TEXT NOT NULL,
    segment_count INTEGER NOT NULL,
    PRIMARY KEY (material_id, revision)
);

CREATE TABLE material_segments (
    material_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    position REAL NOT NULL CHECK (position >= 0),
    text TEXT NOT NULL,
    PRIMARY KEY (material_id, revision, ordinal),
    FOREIGN KEY (material_id, revision) REFERENCES material_transcripts(material_id, revision)
);

CREATE TABLE material_bookmarks (
    id TEXT PRIMARY KEY NOT NULL,
    material_id TEXT NOT NULL REFERENCES materials(id),
    position REAL NOT NULL CHECK (position >= 0),
    note TEXT NOT NULL,
    concept_id TEXT REFERENCES learning_concepts(id)
);
CREATE INDEX material_bookmark_positions ON material_bookmarks(material_id, position);
CREATE INDEX material_bookmark_concepts ON material_bookmarks(concept_id) WHERE concept_id IS NOT NULL;
