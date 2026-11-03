//! 收藏、标签与歌曲元数据（标题）。收藏的唯一事实来源是 `favorites` 表中是否存在该行。

use rusqlite::{OptionalExtension, Transaction, params};

use super::error::{LibraryError, LibraryResult};
use super::model::{TagInfo, TagRef};
use super::norm::{normalize, validated_name};
use super::{LibraryService, now_ms};

pub const MAX_TAG_CHARS: usize = 40;
pub const MAX_TITLE_CHARS: usize = 200;

pub(crate) fn require_song(tx: &Transaction<'_>, song_id: i64) -> LibraryResult<()> {
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM songs WHERE id = ?1)",
        [song_id],
        |row| row.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(LibraryError::not_found(format!("Song {song_id}")))
    }
}

impl LibraryService {
    /// 设置收藏状态（幂等）。返回设置后的状态
    pub fn set_favorite(&self, song_id: i64, favorite: bool) -> LibraryResult<bool> {
        self.with_tx(|tx| {
            require_song(tx, song_id)?;
            if favorite {
                tx.execute(
                    "INSERT OR IGNORE INTO favorites (song_id, created_at) VALUES (?1, ?2)",
                    params![song_id, now_ms()],
                )?;
            } else {
                tx.execute("DELETE FROM favorites WHERE song_id = ?1", [song_id])?;
            }
            Ok(favorite)
        })
    }

    /// 切换收藏状态，在同一事务内读取并写入。返回切换后的状态
    pub fn toggle_favorite(&self, song_id: i64) -> LibraryResult<bool> {
        self.with_tx(|tx| {
            require_song(tx, song_id)?;
            let removed = tx.execute("DELETE FROM favorites WHERE song_id = ?1", [song_id])?;
            if removed > 0 {
                return Ok(false);
            }
            tx.execute(
                "INSERT INTO favorites (song_id, created_at) VALUES (?1, ?2)",
                params![song_id, now_ms()],
            )?;
            Ok(true)
        })
    }

    /// 修改显示标题（不改变内容哈希与受管文件）
    pub fn rename_song(&self, song_id: i64, title: &str) -> LibraryResult<()> {
        let title = validated_name(title, "Title", MAX_TITLE_CHARS)?;
        self.with_tx(|tx| {
            require_song(tx, song_id)?;
            tx.execute(
                "UPDATE songs SET title = ?2, title_norm = ?3, updated_at = ?4 WHERE id = ?1",
                params![song_id, title, normalize(&title), now_ms()],
            )?;
            Ok(())
        })
    }

    /// 给歌曲加标签；标签按归一化名称唯一，已存在则复用。重复添加是空操作
    pub fn add_tag(&self, song_id: i64, name: &str) -> LibraryResult<TagRef> {
        let name = validated_name(name, "Tag", MAX_TAG_CHARS)?;
        self.with_tx(|tx| {
            require_song(tx, song_id)?;
            let norm = normalize(&name);
            let existing: Option<TagRef> = tx
                .query_row(
                    "SELECT id, name FROM tags WHERE name_norm = ?1",
                    [&norm],
                    |row| {
                        Ok(TagRef {
                            id: row.get(0)?,
                            name: row.get(1)?,
                        })
                    },
                )
                .optional()?;
            let tag = match existing {
                Some(tag) => tag,
                None => {
                    tx.execute(
                        "INSERT INTO tags (name, name_norm) VALUES (?1, ?2)",
                        params![name, norm],
                    )?;
                    TagRef {
                        id: tx.last_insert_rowid(),
                        name,
                    }
                }
            };
            tx.execute(
                "INSERT OR IGNORE INTO song_tags (song_id, tag_id) VALUES (?1, ?2)",
                params![song_id, tag.id],
            )?;
            Ok(tag)
        })
    }

    /// 取消歌曲的某个标签；标签本身保留（即使不再有歌曲使用）
    pub fn remove_tag(&self, song_id: i64, tag_id: i64) -> LibraryResult<()> {
        self.with_tx(|tx| {
            require_song(tx, song_id)?;
            tx.execute(
                "DELETE FROM song_tags WHERE song_id = ?1 AND tag_id = ?2",
                params![song_id, tag_id],
            )?;
            Ok(())
        })
    }

    /// 删除标签本身及其所有关联；歌曲不受影响
    pub fn delete_tag(&self, tag_id: i64) -> LibraryResult<()> {
        self.with_tx(|tx| {
            let removed = tx.execute("DELETE FROM tags WHERE id = ?1", [tag_id])?;
            if removed == 0 {
                return Err(LibraryError::not_found(format!("Tag {tag_id}")));
            }
            Ok(())
        })
    }

    pub fn list_tags(&self) -> LibraryResult<Vec<TagInfo>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT t.id, t.name, COUNT(st.song_id) FROM tags t
             LEFT JOIN song_tags st ON st.tag_id = t.id
             GROUP BY t.id ORDER BY t.name_norm",
        )?;
        let tags = stmt
            .query_map([], |row| {
                Ok(TagInfo {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    song_count: row.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(tags)
    }
}
