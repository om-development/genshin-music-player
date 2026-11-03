-- Migration 1: initial library schema.
-- Timestamps are unix milliseconds. *_norm columns hold lower-cased, whitespace-collapsed text
-- (SQLite LOWER() is ASCII-only, so normalisation happens in Rust).

CREATE TABLE songs (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    title          TEXT    NOT NULL,
    title_norm     TEXT    NOT NULL,
    duration_ms    INTEGER,
    track_count    INTEGER,
    note_count     INTEGER,
    bpm            REAL,
    status         TEXT    NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'missing', 'invalid')),
    status_detail  TEXT,
    imported_at    INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL,
    last_played_at INTEGER,
    play_count     INTEGER NOT NULL DEFAULT 0
);

-- Content identity lives here. managed_name is "<sha256>.<ext>" inside library/files/ (never a user path).
CREATE TABLE song_files (
    song_id           INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
    sha256            TEXT    NOT NULL UNIQUE,
    managed_name      TEXT    NOT NULL UNIQUE,
    file_size         INTEGER NOT NULL,
    original_filename TEXT    NOT NULL,
    filename_norm     TEXT    NOT NULL,
    format            TEXT    NOT NULL CHECK (format IN ('midi', 'json', 'text'))
);

-- Single source of truth for favorites: presence of a row.
CREATE TABLE favorites (
    song_id    INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
);

CREATE TABLE tags (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    name      TEXT NOT NULL,
    name_norm TEXT NOT NULL UNIQUE
);

CREATE TABLE song_tags (
    song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
    PRIMARY KEY (song_id, tag_id)
);

CREATE TABLE playlists (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    name_norm  TEXT    NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

-- A song appears at most once per playlist; position is an explicit 0-based order.
CREATE TABLE playlist_items (
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    song_id     INTEGER NOT NULL REFERENCES songs(id)     ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, song_id)
);

-- One row per meaningful playback start; pruned to the most recent 1000 rows.
CREATE TABLE play_history (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id   INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    played_at INTEGER NOT NULL
);

CREATE INDEX idx_songs_title_norm     ON songs(title_norm);
CREATE INDEX idx_songs_imported_at    ON songs(imported_at);
CREATE INDEX idx_songs_last_played_at ON songs(last_played_at);
CREATE INDEX idx_songs_status         ON songs(status);
CREATE INDEX idx_song_tags_tag        ON song_tags(tag_id);
CREATE INDEX idx_playlist_items_order ON playlist_items(playlist_id, position);
CREATE INDEX idx_playlist_items_song  ON playlist_items(song_id);
CREATE INDEX idx_play_history_song    ON play_history(song_id);
