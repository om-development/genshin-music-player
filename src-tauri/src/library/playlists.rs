//! 歌单：显式顺序（`position` 从 0 连续编号），同一首歌在一个歌单中最多出现一次。
//! 所有改动在事务内完成；删除歌单只删除关联，不删除歌曲。

use rusqlite::{Transaction, params};

use super::error::{LibraryError, LibraryResult};
use super::model::PlaylistInfo;
use super::norm::{normalize, validated_name};
use super::tags::require_song;
use super::{LibraryService, now_ms};

pub const MAX_PLAYLIST_CHARS: usize = 60;

fn require_playlist(tx: &Transaction<'_>, playlist_id: i64) -> LibraryResult<()> {
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM playlists WHERE id = ?1)",
        [playlist_id],
        |row| row.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(LibraryError::not_found(format!("Playlist {playlist_id}")))
    }
}

fn touch(tx: &Transaction<'_>, playlist_id: i64) -> LibraryResult<()> {
    tx.execute(
        "UPDATE playlists SET updated_at = ?2 WHERE id = ?1",
        params![playlist_id, now_ms()],
    )?;
    Ok(())
}

fn name_taken(tx: &Transaction<'_>, norm: &str, except: Option<i64>) -> LibraryResult<bool> {
    Ok(tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM playlists WHERE name_norm = ?1 AND id != ?2)",
        params![norm, except.unwrap_or(-1)],
        |row| row.get(0),
    )?)
}

impl LibraryService {
    pub fn create_playlist(&self, name: &str) -> LibraryResult<PlaylistInfo> {
        let name = validated_name(name, "Playlist name", MAX_PLAYLIST_CHARS)?;
        let norm = normalize(&name);
        let id = self.with_tx(|tx| {
            if name_taken(tx, &norm, None)? {
                return Err(LibraryError::Conflict(format!("A playlist named “{name}” already exists")));
            }
            let now = now_ms();
            tx.execute(
                "INSERT INTO playlists (name, name_norm, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
                params![name, norm, now],
            )?;
            Ok(tx.last_insert_rowid())
        })?;
        self.get_playlist(id)
    }

    pub fn rename_playlist(&self, playlist_id: i64, name: &str) -> LibraryResult<()> {
        let name = validated_name(name, "Playlist name", MAX_PLAYLIST_CHARS)?;
        let norm = normalize(&name);
        self.with_tx(|tx| {
            require_playlist(tx, playlist_id)?;
            if name_taken(tx, &norm, Some(playlist_id))? {
                return Err(LibraryError::Conflict(format!(
                    "A playlist named “{name}” already exists"
                )));
            }
            tx.execute(
                "UPDATE playlists SET name = ?2, name_norm = ?3, updated_at = ?4 WHERE id = ?1",
                params![playlist_id, name, norm, now_ms()],
            )?;
            Ok(())
        })
    }

    /// 删除歌单及其条目；歌曲保留
    pub fn delete_playlist(&self, playlist_id: i64) -> LibraryResult<()> {
        self.with_tx(|tx| {
            require_playlist(tx, playlist_id)?;
            tx.execute("DELETE FROM playlists WHERE id = ?1", [playlist_id])?;
            Ok(())
        })
    }

    pub fn get_playlist(&self, playlist_id: i64) -> LibraryResult<PlaylistInfo> {
        self.list_playlists()?
            .into_iter()
            .find(|playlist| playlist.id == playlist_id)
            .ok_or_else(|| LibraryError::not_found(format!("Playlist {playlist_id}")))
    }

    pub fn list_playlists(&self) -> LibraryResult<Vec<PlaylistInfo>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT p.id, p.name, COUNT(pi.song_id), p.created_at, p.updated_at FROM playlists p
             LEFT JOIN playlist_items pi ON pi.playlist_id = p.id
             GROUP BY p.id ORDER BY p.name_norm",
        )?;
        let playlists = stmt
            .query_map([], |row| {
                Ok(PlaylistInfo {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    song_count: row.get(2)?,
                    created_at: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(playlists)
    }

    /// 把歌曲追加到歌单末尾，已在歌单中的歌曲跳过。返回实际新增的数量
    pub fn add_to_playlist(&self, playlist_id: i64, song_ids: &[i64]) -> LibraryResult<u32> {
        self.with_tx(|tx| {
            require_playlist(tx, playlist_id)?;
            let mut next: i64 = tx.query_row(
                "SELECT COALESCE(MAX(position) + 1, 0) FROM playlist_items WHERE playlist_id = ?1",
                [playlist_id],
                |row| row.get(0),
            )?;
            let mut added = 0;
            for &song_id in song_ids {
                require_song(tx, song_id)?;
                let inserted = tx.execute(
                    "INSERT OR IGNORE INTO playlist_items (playlist_id, song_id, position) VALUES (?1, ?2, ?3)",
                    params![playlist_id, song_id, next],
                )?;
                if inserted > 0 {
                    next += 1;
                    added += 1;
                }
            }
            if added > 0 {
                touch(tx, playlist_id)?;
            }
            Ok(added)
        })
    }

    /// 从歌单移除歌曲并把剩余条目重新连续编号
    pub fn remove_from_playlist(&self, playlist_id: i64, song_ids: &[i64]) -> LibraryResult<()> {
        self.with_tx(|tx| {
            require_playlist(tx, playlist_id)?;
            for &song_id in song_ids {
                tx.execute(
                    "DELETE FROM playlist_items WHERE playlist_id = ?1 AND song_id = ?2",
                    params![playlist_id, song_id],
                )?;
            }
            renumber(tx, playlist_id)?;
            touch(tx, playlist_id)
        })
    }

    /// 把一首歌移到新位置（0 起，超出范围按末尾处理）
    pub fn move_in_playlist(
        &self,
        playlist_id: i64,
        song_id: i64,
        new_position: u32,
    ) -> LibraryResult<()> {
        self.with_tx(|tx| {
            require_playlist(tx, playlist_id)?;
            let mut ids = playlist_song_ids(tx, playlist_id)?;
            let Some(index) = ids.iter().position(|&id| id == song_id) else {
                return Err(LibraryError::not_found(format!(
                    "Song {song_id} in playlist {playlist_id}"
                )));
            };
            ids.remove(index);
            ids.insert((new_position as usize).min(ids.len()), song_id);
            write_order(tx, playlist_id, &ids)?;
            touch(tx, playlist_id)
        })
    }

    /// 按给定顺序整体重排；必须恰好包含歌单现有的全部歌曲
    pub fn reorder_playlist(
        &self,
        playlist_id: i64,
        ordered_song_ids: &[i64],
    ) -> LibraryResult<()> {
        self.with_tx(|tx| {
            require_playlist(tx, playlist_id)?;
            let mut current = playlist_song_ids(tx, playlist_id)?;
            let mut requested = ordered_song_ids.to_vec();
            current.sort_unstable();
            requested.sort_unstable();
            if current != requested {
                return Err(LibraryError::Invalid(
                    "The new order must contain exactly the songs currently in the playlist"
                        .to_string(),
                ));
            }
            write_order(tx, playlist_id, ordered_song_ids)?;
            touch(tx, playlist_id)
        })
    }
}

fn playlist_song_ids(tx: &Transaction<'_>, playlist_id: i64) -> LibraryResult<Vec<i64>> {
    let mut stmt =
        tx.prepare("SELECT song_id FROM playlist_items WHERE playlist_id = ?1 ORDER BY position")?;
    let ids = stmt
        .query_map([playlist_id], |row| row.get(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ids)
}

fn write_order(tx: &Transaction<'_>, playlist_id: i64, ordered: &[i64]) -> LibraryResult<()> {
    let mut stmt = tx.prepare(
        "UPDATE playlist_items SET position = ?3 WHERE playlist_id = ?1 AND song_id = ?2",
    )?;
    for (position, song_id) in ordered.iter().enumerate() {
        stmt.execute(params![playlist_id, song_id, position as i64])?;
    }
    Ok(())
}

pub(crate) fn renumber(tx: &Transaction<'_>, playlist_id: i64) -> LibraryResult<()> {
    let ids = playlist_song_ids(tx, playlist_id)?;
    write_order(tx, playlist_id, &ids)
}
