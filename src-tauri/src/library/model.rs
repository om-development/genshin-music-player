//! 曲库的数据传输对象。全部以 camelCase 序列化，与前端 `src/ipc/library.ts` 的类型逐字段对应。

use serde::{Deserialize, Serialize};

/// 受管文件的状态。`missing` / `invalid` 的条目仍然保留元数据，用户可以修复或删除
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SongStatus {
    Ready,
    Missing,
    Invalid,
}

impl SongStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Missing => "missing",
            Self::Invalid => "invalid",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "missing" => Self::Missing,
            "invalid" => Self::Invalid,
            _ => Self::Ready,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SongFormat {
    Midi,
    Json,
    Text,
}

impl SongFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Midi => "midi",
            Self::Json => "json",
            Self::Text => "text",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "json" => Self::Json,
            "text" => Self::Text,
            _ => Self::Midi,
        }
    }

    /// 受管文件使用的固定扩展名，不信任用户文件名
    pub fn managed_extension(self) -> &'static str {
        match self {
            Self::Midi => "mid",
            Self::Json => "json",
            Self::Text => "txt",
        }
    }

    /// 按（小写）扩展名识别格式；不支持的扩展名返回 None
    pub fn from_extension(ext: &str) -> Option<Self> {
        match ext {
            "mid" | "midi" => Some(Self::Midi),
            "json" => Some(Self::Json),
            "txt" => Some(Self::Text),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagRef {
    pub id: i64,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongSummary {
    pub id: i64,
    pub title: String,
    pub original_filename: String,
    pub format: SongFormat,
    pub status: SongStatus,
    pub status_detail: Option<String>,
    pub duration_ms: Option<i64>,
    pub track_count: Option<i64>,
    pub note_count: Option<i64>,
    pub bpm: Option<f64>,
    pub file_size: i64,
    pub sha256: String,
    pub imported_at: i64,
    pub last_played_at: Option<i64>,
    pub play_count: i64,
    pub favorite: bool,
    pub tags: Vec<TagRef>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SortKey {
    Title,
    #[default]
    ImportedAt,
    LastPlayedAt,
    PlayCount,
    DurationMs,
    /// 仅在按歌单筛选时有效：歌单内的显式顺序
    PlaylistOrder,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SongQuery {
    /// 空白分隔的多个词，每个词都必须命中标题、原文件名或标签之一
    pub search: Option<String>,
    /// 为 true 时只看收藏
    pub favorite: bool,
    pub tag_id: Option<i64>,
    pub playlist_id: Option<i64>,
    pub status: Option<SongStatus>,
    /// 为 true 时只看播放过的歌曲
    pub recently_played: bool,
    pub sort: SortKey,
    pub descending: bool,
    pub limit: u32,
    pub offset: u32,
}

impl Default for SongQuery {
    fn default() -> Self {
        Self {
            search: None,
            favorite: false,
            tag_id: None,
            playlist_id: None,
            status: None,
            recently_played: false,
            sort: SortKey::ImportedAt,
            descending: true,
            limit: DEFAULT_PAGE_SIZE,
            offset: 0,
        }
    }
}

pub const DEFAULT_PAGE_SIZE: u32 = 100;
pub const MAX_PAGE_SIZE: u32 = 500;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongPage {
    pub items: Vec<SongSummary>,
    /// 满足筛选条件的总数（不受分页影响）
    pub total: i64,
    pub offset: u32,
    pub limit: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagInfo {
    pub id: i64,
    pub name: String,
    pub song_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistInfo {
    pub id: i64,
    pub name: String,
    pub song_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportStatus {
    Imported,
    Duplicate,
    Invalid,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportItem {
    /// 来源路径（展示用）
    pub source: String,
    pub status: ImportStatus,
    pub song_id: Option<i64>,
    pub title: Option<String>,
    pub message: Option<String>,
    /// 重复导入时，原来缺失 / 损坏的受管文件被这次的内容恢复
    pub restored: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub items: Vec<ImportItem>,
    pub imported: u32,
    pub duplicates: u32,
    pub invalid: u32,
    pub failed: u32,
}

impl ImportSummary {
    pub fn push(&mut self, item: ImportItem) {
        match item.status {
            ImportStatus::Imported => self.imported += 1,
            ImportStatus::Duplicate => self.duplicates += 1,
            ImportStatus::Invalid => self.invalid += 1,
            ImportStatus::Failed => self.failed += 1,
        }
        self.items.push(item);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemFailure {
    pub id: i64,
    pub message: String,
}

/// 删除结果：`leftovers` 是数据库已删除但磁盘文件未能清除的条目（下次启动会清理暂存目录）
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteReport {
    pub deleted: Vec<i64>,
    pub failed: Vec<ItemFailure>,
    pub leftovers: Vec<ItemFailure>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyReport {
    pub checked: u32,
    pub ready: u32,
    pub missing: u32,
    pub invalid: u32,
    /// 受管目录中没有数据库记录的文件数（只报告，不删除）
    pub orphan_files: u32,
}
