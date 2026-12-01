-- Multi-episode files (#25): where each episode starts and ends inside the shared file, in seconds
-- of the file. Computed on demand (chapters, else a split by runtime or into equal parts) and
-- recomputed when the file or its set of episodes changes; `manual` rows are set by an admin.
CREATE TABLE media_file_segments (
    file_id INTEGER NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
    start_s REAL NOT NULL,
    end_s REAL NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('chapter', 'split', 'manual')),
    size INTEGER,
    mtime INTEGER,
    PRIMARY KEY (file_id, item_id)
);
CREATE INDEX idx_media_file_segments_item ON media_file_segments(item_id);
