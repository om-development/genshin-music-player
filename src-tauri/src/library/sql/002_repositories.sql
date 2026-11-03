-- Repository identity is metadata only; song identity remains song_files.sha256.
CREATE TABLE repositories (
    repository_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    version TEXT NOT NULL,
    package_sha256 TEXT NOT NULL,
    last_checked_at INTEGER
);
