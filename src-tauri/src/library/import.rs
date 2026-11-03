//! 导入：校验 → 哈希 → 暂存 → 事务写库并移入受管目录。
//!
//! 一致性：文件先写到 staging/，数据库事务内插入记录后才把暂存文件改名到 files/，
//! 任何一步失败都回滚事务并清理这一次放置的文件，不会留下“有记录没文件”或“有文件没记录”。
//! 重复导入（同 SHA-256）不产生新行、不产生新文件，也不改动收藏 / 标签 / 歌单。

use std::cell::Cell;

use rusqlite::{OptionalExtension, Transaction, params};
use sha2::{Digest, Sha256};

use super::error::LibraryError;
use super::model::{ImportItem, ImportStatus, ImportSummary};
use super::norm::normalize;
use super::scanner::{MAX_FILE_BYTES, ScanInfo, scan};
use super::{LibraryService, log_event, now_ms};

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub(crate) enum ImportError {
    Invalid(String),
    Failed(LibraryError),
}

impl From<LibraryError> for ImportError {
    fn from(error: LibraryError) -> Self {
        Self::Failed(error)
    }
}

pub(crate) struct Outcome {
    pub(crate) song_id: i64,
    pub(crate) title: String,
    pub(crate) duplicate: bool,
    pub(crate) restored: bool,
}

impl LibraryService {
    /// 导入一个文件的内容。`source` 只用于结果展示；结果永不抛错，失败记录在 `status` 里
    pub fn import_bytes(&self, source: &str, filename: &str, bytes: &[u8]) -> ImportItem {
        let mut item = ImportItem {
            source: source.to_string(),
            status: ImportStatus::Failed,
            song_id: None,
            title: None,
            message: None,
            restored: false,
        };
        match self.try_import(filename, bytes) {
            Ok(outcome) => {
                item.status = if outcome.duplicate {
                    ImportStatus::Duplicate
                } else {
                    ImportStatus::Imported
                };
                item.song_id = Some(outcome.song_id);
                item.title = Some(outcome.title);
                item.restored = outcome.restored;
            }
            Err(ImportError::Invalid(message)) => {
                item.status = ImportStatus::Invalid;
                item.message = Some(message);
            }
            Err(ImportError::Failed(error)) => {
                log_event(&format!("import failed: {error}"));
                item.message = Some(error.to_string());
            }
        }
        item
    }

    /// 按路径批量导入。每个文件独立处理，一个坏文件不影响其他文件；只读取源文件，永不修改或删除它
    pub fn import_paths(&self, paths: &[String]) -> ImportSummary {
        let mut summary = ImportSummary::default();
        for source in paths {
            summary.push(self.import_path(source));
        }
        summary
    }

    fn import_path(&self, source: &str) -> ImportItem {
        let path = std::path::Path::new(source);
        let filename = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let failed = |status: ImportStatus, message: String| ImportItem {
            source: source.to_string(),
            status,
            song_id: None,
            title: None,
            message: Some(message),
            restored: false,
        };
        let metadata = match std::fs::metadata(path) {
            Ok(metadata) if metadata.is_file() => metadata,
            Ok(_) => return failed(ImportStatus::Invalid, "Not a file".to_string()),
            Err(error) => {
                return failed(
                    ImportStatus::Failed,
                    format!("Unable to read the file: {error}"),
                );
            }
        };
        if metadata.len() > MAX_FILE_BYTES {
            return failed(ImportStatus::Invalid, "The file is too large".to_string());
        }
        match std::fs::read(path) {
            Ok(bytes) => self.import_bytes(source, &filename, &bytes),
            Err(error) => failed(
                ImportStatus::Failed,
                format!("Unable to read the file: {error}"),
            ),
        }
    }

    pub(crate) fn try_import(&self, filename: &str, bytes: &[u8]) -> Result<Outcome, ImportError> {
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err(ImportError::Invalid("The file is too large".to_string()));
        }
        let info = scan(filename, bytes).map_err(ImportError::Invalid)?;
        let sha = sha256_hex(bytes);
        if let Some(outcome) = self.reuse_existing(&sha, bytes)? {
            return Ok(outcome);
        }
        let managed_name = format!("{sha}.{}", info.format.managed_extension());
        let final_path = self.managed_path(&managed_name);
        let staged = self.next_staging_name("import", &sha);
        self.fs
            .write_new(&staged, bytes)
            .map_err(LibraryError::from)?;
        let placed = Cell::new(false);
        let result = self.with_tx(|tx| {
            if let Some(id) = find_by_sha(tx, &sha)? {
                return Ok((id, true));
            }
            let id = insert_song(tx, &info, &sha, &managed_name, filename, bytes.len() as i64)?;
            self.fs.rename(&staged, &final_path)?;
            placed.set(true);
            Ok((id, false))
        });
        let _ = self.fs.remove(&staged);
        match result {
            Ok((song_id, duplicate)) => {
                log_event(&format!(
                    "{} sha256={sha} song_id={song_id}",
                    if duplicate { "duplicate" } else { "imported" }
                ));
                Ok(Outcome {
                    song_id,
                    title: info.title,
                    duplicate,
                    restored: false,
                })
            }
            Err(error) => {
                if placed.get() {
                    let _ = self.fs.remove(&final_path);
                }
                Err(error.into())
            }
        }
    }

    /// 同哈希已存在：返回已有条目；原受管文件缺失 / 大小不符 / 状态异常时，用这次的内容恢复文件
    fn reuse_existing(&self, sha: &str, bytes: &[u8]) -> Result<Option<Outcome>, ImportError> {
        type Row = (i64, String, String, String, i64);
        let found: Option<Row> = self
            .lock()
            .query_row(
                "SELECT s.id, s.title, s.status, f.managed_name, f.file_size
                 FROM song_files f JOIN songs s ON s.id = f.song_id WHERE f.sha256 = ?1",
                [sha],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .optional()
            .map_err(LibraryError::from)?;
        let Some((song_id, title, status, managed_name, size)) = found else {
            return Ok(None);
        };
        let path = self.managed_path(&managed_name);
        let healthy =
            status == "ready" && std::fs::metadata(&path).is_ok_and(|m| m.len() as i64 == size);
        if !healthy {
            self.restore_file(song_id, &managed_name, sha, bytes)?;
            log_event(&format!(
                "restored managed file sha256={sha} song_id={song_id}"
            ));
        }
        Ok(Some(Outcome {
            song_id,
            title,
            duplicate: true,
            restored: !healthy,
        }))
    }

    pub(crate) fn restore_file(
        &self,
        song_id: i64,
        managed_name: &str,
        sha: &str,
        bytes: &[u8],
    ) -> Result<(), LibraryError> {
        let staged = self.next_staging_name("restore", sha);
        self.fs.write_new(&staged, bytes)?;
        let result = self.with_tx(|tx| {
            self.fs.rename(&staged, &self.managed_path(managed_name))?;
            tx.execute(
                "UPDATE songs SET status = 'ready', status_detail = NULL, updated_at = ?2 WHERE id = ?1",
                params![song_id, now_ms()],
            )?;
            Ok(())
        });
        let _ = self.fs.remove(&staged);
        result
    }
}

pub(crate) fn find_by_sha(tx: &Transaction<'_>, sha: &str) -> Result<Option<i64>, LibraryError> {
    Ok(tx
        .query_row(
            "SELECT song_id FROM song_files WHERE sha256 = ?1",
            [sha],
            |row| row.get(0),
        )
        .optional()?)
}

pub(crate) fn insert_song(
    tx: &Transaction<'_>,
    info: &ScanInfo,
    sha: &str,
    managed_name: &str,
    filename: &str,
    size: i64,
) -> Result<i64, LibraryError> {
    let now = now_ms();
    tx.execute(
        "INSERT INTO songs (title, title_norm, duration_ms, track_count, note_count, bpm, imported_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![info.title, normalize(&info.title), info.duration_ms, info.track_count, info.note_count, info.bpm, now],
    )?;
    let id = tx.last_insert_rowid();
    let original: String = filename.chars().take(255).collect();
    tx.execute(
        "INSERT INTO song_files (song_id, sha256, managed_name, file_size, original_filename, filename_norm, format)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![id, sha, managed_name, size, original, normalize(&original), info.format.as_str()],
    )?;
    Ok(id)
}
