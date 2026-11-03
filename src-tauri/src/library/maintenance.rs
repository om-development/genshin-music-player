//! 维护：读取受管文件（并识别缺失 / 损坏）、删除、校验、启动时恢复暂存目录。

use std::collections::HashSet;
use std::io::ErrorKind;

use rusqlite::{OptionalExtension, params};

use super::error::{LibraryError, LibraryResult};
use super::import::sha256_hex;
use super::model::{DeleteReport, ItemFailure, SongFormat, SongStatus, VerifyReport};
use super::scanner::scan;
use super::{LibraryService, log_event, now_ms};

/// 打开歌曲所需的内容与原文件名（解析仍由前端现有解析器完成）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SongContent {
    pub bytes: Vec<u8>,
    pub filename: String,
    pub format: SongFormat,
    pub title: String,
}

struct FileRow {
    managed_name: String,
    sha256: String,
    size: i64,
    filename: String,
    format: SongFormat,
    title: String,
}

enum FileCheck {
    Ok(Vec<u8>),
    Missing,
    Invalid(String),
}

impl LibraryService {
    fn file_row(&self, song_id: i64) -> LibraryResult<FileRow> {
        self.lock()
            .query_row(
                "SELECT f.managed_name, f.sha256, f.file_size, f.original_filename, f.format, s.title
                 FROM song_files f JOIN songs s ON s.id = f.song_id WHERE f.song_id = ?1",
                [song_id],
                |row| {
                    Ok(FileRow {
                        managed_name: row.get(0)?,
                        sha256: row.get(1)?,
                        size: row.get(2)?,
                        filename: row.get(3)?,
                        format: SongFormat::parse(&row.get::<_, String>(4)?),
                        title: row.get(5)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| LibraryError::not_found(format!("Song {song_id}")))
    }

    /// 读取受管文件并完整校验：存在、非空、大小与哈希一致、内容仍可被识别
    fn check_file(&self, row: &FileRow) -> FileCheck {
        let bytes = match std::fs::read(self.managed_path(&row.managed_name)) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == ErrorKind::NotFound => return FileCheck::Missing,
            Err(error) => return FileCheck::Invalid(format!("Unable to read the file: {error}")),
        };
        if bytes.is_empty() {
            return FileCheck::Invalid("The managed file is empty".to_string());
        }
        if bytes.len() as i64 != row.size || sha256_hex(&bytes) != row.sha256 {
            return FileCheck::Invalid("The managed file was modified or is corrupted".to_string());
        }
        match scan(&row.filename, &bytes) {
            Ok(_) => FileCheck::Ok(bytes),
            Err(message) => FileCheck::Invalid(message),
        }
    }

    fn set_status(
        &self,
        song_id: i64,
        status: SongStatus,
        detail: Option<&str>,
    ) -> LibraryResult<()> {
        self.lock().execute(
            "UPDATE songs SET status = ?2, status_detail = ?3, updated_at = ?4 WHERE id = ?1",
            params![song_id, status.as_str(), detail, now_ms()],
        )?;
        Ok(())
    }

    /// 读取歌曲内容用于打开。文件缺失 / 损坏时更新状态并返回 `File` 错误，元数据保留
    pub fn read_song(&self, song_id: i64) -> LibraryResult<SongContent> {
        let row = self.file_row(song_id)?;
        match self.check_file(&row) {
            FileCheck::Ok(bytes) => {
                self.set_status(song_id, SongStatus::Ready, None)?;
                Ok(SongContent {
                    bytes,
                    filename: row.filename,
                    format: row.format,
                    title: row.title,
                })
            }
            FileCheck::Missing => {
                log_event(&format!("missing managed file song_id={song_id}"));
                self.set_status(
                    song_id,
                    SongStatus::Missing,
                    Some("The managed file is missing"),
                )?;
                Err(LibraryError::File("The managed file is missing. Re-import the original file to repair it, or remove this entry".to_string()))
            }
            FileCheck::Invalid(message) => {
                log_event(&format!("invalid managed file song_id={song_id}"));
                self.set_status(song_id, SongStatus::Invalid, Some(&message))?;
                Err(LibraryError::File(format!(
                    "{message}. Re-import the original file to repair it, or remove this entry"
                )))
            }
        }
    }

    /// 重新校验所有条目的状态。`deep` 为 false 时只检查存在性与大小（5000 首也很快）
    pub fn verify(&self, deep: bool) -> LibraryResult<VerifyReport> {
        let rows: Vec<(i64, String, i64)> = {
            let conn = self.lock();
            let mut stmt =
                conn.prepare("SELECT song_id, managed_name, file_size FROM song_files")?;
            stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
                .collect::<Result<Vec<_>, _>>()?
        };
        let mut report = VerifyReport::default();
        let mut known: HashSet<String> = HashSet::new();
        for (song_id, managed_name, size) in rows {
            report.checked += 1;
            known.insert(managed_name.clone());
            let outcome = if deep {
                match self.check_file(&self.file_row(song_id)?) {
                    FileCheck::Ok(_) => (SongStatus::Ready, None),
                    FileCheck::Missing => (
                        SongStatus::Missing,
                        Some("The managed file is missing".to_string()),
                    ),
                    FileCheck::Invalid(message) => (SongStatus::Invalid, Some(message)),
                }
            } else {
                match std::fs::metadata(self.managed_path(&managed_name)) {
                    Ok(meta) if meta.len() as i64 == size && size > 0 => (SongStatus::Ready, None),
                    Ok(_) => (
                        SongStatus::Invalid,
                        Some("The managed file size does not match".to_string()),
                    ),
                    Err(error) if error.kind() == ErrorKind::NotFound => (
                        SongStatus::Missing,
                        Some("The managed file is missing".to_string()),
                    ),
                    Err(error) => (
                        SongStatus::Invalid,
                        Some(format!("Unable to read the file: {error}")),
                    ),
                }
            };
            match outcome.0 {
                SongStatus::Ready => report.ready += 1,
                SongStatus::Missing => report.missing += 1,
                SongStatus::Invalid => report.invalid += 1,
            }
            self.set_status(song_id, outcome.0, outcome.1.as_deref())?;
        }
        if let Ok(entries) = std::fs::read_dir(&self.paths.files_dir) {
            report.orphan_files = entries
                .filter_map(Result::ok)
                .filter(|entry| !known.contains(entry.file_name().to_string_lossy().as_ref()))
                .count() as u32;
        }
        log_event(&format!(
            "verify checked={} ready={} missing={} invalid={} orphans={}",
            report.checked, report.ready, report.missing, report.invalid, report.orphan_files
        ));
        Ok(report)
    }

    /// 删除歌曲：先把受管文件移到暂存区 → 事务删除记录 → 清除暂存文件。
    /// 事务失败则把文件移回，状态不分叉；文件最终清除失败会单独报告（`leftovers`），不谎报完全成功。
    pub fn delete_songs(&self, song_ids: &[i64]) -> DeleteReport {
        let mut report = DeleteReport::default();
        for &song_id in song_ids {
            match self.delete_one(song_id) {
                Ok(None) => report.deleted.push(song_id),
                Ok(Some(message)) => {
                    report.deleted.push(song_id);
                    report.leftovers.push(ItemFailure {
                        id: song_id,
                        message,
                    });
                }
                Err(error) => report.failed.push(ItemFailure {
                    id: song_id,
                    message: error.to_string(),
                }),
            }
        }
        report
    }

    fn delete_one(&self, song_id: i64) -> LibraryResult<Option<String>> {
        let row = self.file_row(song_id)?;
        let path = self.managed_path(&row.managed_name);
        let trash = self.next_staging_name("trash", &row.sha256);
        let moved = match self.fs.rename(&path, &trash) {
            Ok(()) => true,
            Err(error) if error.kind() == ErrorKind::NotFound => false,
            Err(error) => return Err(error.into()),
        };
        let deleted = self.with_tx(|tx| {
            // 级联删除会删掉歌单条目并留下序号空洞，同一事务内重新连续编号
            let playlists: Vec<i64> = tx
                .prepare("SELECT playlist_id FROM playlist_items WHERE song_id = ?1")?
                .query_map([song_id], |row| row.get(0))?
                .collect::<Result<_, _>>()?;
            tx.execute("DELETE FROM songs WHERE id = ?1", [song_id])?;
            for playlist_id in playlists {
                super::playlists::renumber(tx, playlist_id)?;
            }
            Ok(())
        });
        if let Err(error) = deleted {
            if moved {
                let _ = self.fs.rename(&trash, &path);
            }
            return Err(error);
        }
        if self.active_song() == Some(song_id) {
            self.set_active_song(None);
        }
        log_event(&format!("deleted song_id={song_id} sha256={}", row.sha256));
        if moved && let Err(error) = self.fs.remove(&trash) {
            log_event(&format!("leftover trash for song_id={song_id}: {error}"));
            return Ok(Some(format!(
                "The record was removed but the file could not be deleted: {error}"
            )));
        }
        Ok(None)
    }

    /// 启动时处理暂存目录：`import` / `restore` 的残留是未完成的临时文件，直接清除；
    /// `trash` 残留（删除途中崩溃）若数据库里仍有对应哈希的记录，就移回原位，否则清除
    pub(crate) fn recover_staging(&self) {
        let Ok(entries) = std::fs::read_dir(&self.paths.staging_dir) else {
            return;
        };
        for entry in entries.filter_map(Result::ok) {
            let name = entry.file_name().to_string_lossy().into_owned();
            let mut parts = name.splitn(3, '-');
            let (prefix, sha) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
            if prefix == "trash" {
                let managed: Option<String> = self
                    .lock()
                    .query_row(
                        "SELECT managed_name FROM song_files WHERE sha256 = ?1",
                        [sha],
                        |row| row.get(0),
                    )
                    .optional()
                    .ok()
                    .flatten();
                if let Some(managed) = managed {
                    let target = self.managed_path(&managed);
                    if !target.exists() && self.fs.rename(&entry.path(), &target).is_ok() {
                        log_event(&format!("recovered interrupted delete sha256={sha}"));
                        continue;
                    }
                }
            }
            let _ = self.fs.remove(&entry.path());
        }
    }
}
