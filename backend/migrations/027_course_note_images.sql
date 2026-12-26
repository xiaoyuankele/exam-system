-- An image may precede the first save. Its note UUID is already reserved
-- for this material. Do not attach it to a visible, empty note or a single
-- revision: historical bodies must still resolve it after removing a block.
CREATE TABLE course_note_images (
    id TEXT PRIMARY KEY NOT NULL,
    material_id TEXT NOT NULL REFERENCES materials(id),
    note_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
    size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 15728640),
    width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 12000),
    height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 12000),
    original BLOB NOT NULL CHECK (length(original)=size),
    UNIQUE (note_id, digest)
);

-- A second request ID returning the same image must also remain idempotent.
CREATE TABLE course_note_uploads (
    request_id TEXT PRIMARY KEY NOT NULL,
    image_id TEXT NOT NULL REFERENCES course_note_images(id)
);
