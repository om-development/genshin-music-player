use crate::{
    error::{AppError, AppErrorCode},
    library::{
        LibraryService,
        error::LibraryError,
        handle::LibraryHandle,
        import::{find_by_sha, insert_song, sha256_hex},
    },
};
use argon2::Argon2;
use chacha20poly1305::{
    XChaCha20Poly1305, XNonce,
    aead::{Aead, KeyInit, Payload},
};
use rand::TryRng;
use reqwest::header::RANGE;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Component, Path},
    time::Duration,
};
use tauri::State;
const MAGIC: &[u8; 8] = b"GMLIB\0\x01\0";
const HEADER: usize = 52;
const MEMORY: u32 = 65536;
const ITER: u32 = 3;
const LANES: u32 = 1;
const MAX_PACKAGE: u64 = 512 * 1024 * 1024;
const MAX_ENTRIES: usize = 10000;
const MAX_TOTAL: u64 = 256 * 1024 * 1024;
const MAX_MANIFEST: usize = 4 * 1024 * 1024;
const MAX_SONG: usize = 32 * 1024 * 1024;
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RepositoryManifest {
    pub schema_version: u32,
    pub repository_id: String,
    pub name: String,
    pub version: String,
    pub package_url: String,
    pub package_size: u64,
    pub package_sha256: String,
    pub song_count: u32,
    pub updated_at: String,
    pub minimum_app_version: String,
}
impl RepositoryManifest {
    pub fn validate(&self) -> Result<(), RepositoryError> {
        let Ok(minimum_version) = semver::Version::parse(&self.minimum_app_version) else {
            return Err(RepositoryError::Invalid(
                "Invalid minimum app version".into(),
            ));
        };
        let current_version = semver::Version::parse(env!("CARGO_PKG_VERSION"))
            .expect("crate package version must be valid");
        if self.schema_version != 1
            || minimum_version > current_version
            || !valid_id(&self.repository_id)
            || self.name.trim().is_empty()
            || self.name.len() > 256
            || self.version.is_empty()
            || self.version.len() > 64
            || self.updated_at.len() > 64
            || !valid_sha(&self.package_sha256)
            || self.song_count as usize > MAX_ENTRIES
            || !(HEADER as u64 + 16..=MAX_PACKAGE).contains(&self.package_size)
        {
            return Err(RepositoryError::Invalid("Invalid manifest fields".into()));
        }
        parse_source(&self.package_url)?;
        Ok(())
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageManifest {
    pub schema_version: u32,
    pub repository_id: String,
    pub version: String,
    pub songs: Vec<PackageSong>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PackageSong {
    pub path: String,
    pub sha256: String,
    pub size: u64,
}
type PackageContents = (PackageManifest, Vec<(String, Vec<u8>)>);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryInfo {
    pub repository_id: String,
    pub name: String,
    pub version: String,
    pub package_sha256: String,
    pub last_checked_at: Option<i64>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryImportReport {
    pub repository_id: String,
    pub imported: u32,
    pub duplicates: u32,
    pub song_ids: Vec<i64>,
}
#[derive(Debug, thiserror::Error)]
pub enum RepositoryError {
    #[error("Invalid repository manifest or package: {0}")]
    Invalid(String),
    #[error("Package SHA-256 does not match the manifest")]
    HashMismatch,
    #[error("Wrong password or package authentication failed")]
    Authentication,
    #[error("Repository transport failed: {0}")]
    Transport(String),
    #[error("Repository I/O failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("Repository database failed: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("Library storage failed: {0}")]
    LibraryStorage(#[from] LibraryError),
}
enum Source {
    Http(url::Url),
    Drive(String),
}
fn parse_source(s: &str) -> Result<Source, RepositoryError> {
    if s.len() > 8192 || s.chars().any(char::is_control) {
        return Err(RepositoryError::Invalid("Invalid URL".into()));
    }
    if let Some(id) = s.strip_prefix("gdrive:") {
        return valid_drive(id)
            .then(|| Source::Drive(id.into()))
            .ok_or_else(|| RepositoryError::Invalid("Invalid Drive file ID".into()));
    }
    let u = url::Url::parse(s).map_err(|_| RepositoryError::Invalid("Invalid URL".into()))?;
    if !matches!(u.scheme(), "http" | "https")
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err(RepositoryError::Invalid(
            "Only credential-free HTTP(S) URLs are supported".into(),
        ));
    }
    if matches!(u.host_str(), Some("drive.google.com" | "docs.google.com")) {
        let parts: Vec<_> = u
            .path_segments()
            .ok_or_else(|| RepositoryError::Invalid("Invalid Drive URL".into()))?
            .collect();
        let id = parts
            .iter()
            .position(|x| *x == "d")
            .and_then(|i| parts.get(i + 1))
            .copied()
            .filter(|x| valid_drive(x))
            .ok_or_else(|| {
                RepositoryError::Invalid("Drive URL must identify a shared file".into())
            })?;
        Ok(Source::Drive(id.into()))
    } else {
        Ok(Source::Http(u))
    }
}
fn valid_drive(s: &str) -> bool {
    (10..=256).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
fn valid_sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn argon(mem: u32) -> Result<argon2::Params, RepositoryError> {
    argon2::Params::new(mem, ITER, LANES, Some(32))
        .map_err(|e| RepositoryError::Invalid(e.to_string()))
}
fn safe_path(s: &str) -> Result<(), RepositoryError> {
    if s.len() > 512
        || s.contains('\\')
        || s.chars().any(char::is_control)
        || !s.starts_with("songs/")
        || Path::new(s)
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(RepositoryError::Invalid("Unsafe package path".into()));
    }
    Ok(())
}
pub fn create_package(
    id: &str,
    version: &str,
    songs: &[(String, Vec<u8>)],
    password: &[u8],
) -> Result<Vec<u8>, RepositoryError> {
    if !valid_id(id)
        || version.is_empty()
        || version.len() > 64
        || songs.len() > MAX_ENTRIES
        || password.is_empty()
    {
        return Err(RepositoryError::Invalid(
            "Invalid package parameters".into(),
        ));
    }
    let mut seen = std::collections::HashSet::new();
    let mut total = 0u64;
    let mut entries = Vec::new();
    for (n, b) in songs {
        let p = format!("songs/{n}");
        safe_path(&p)?;
        if n.len() > 255
            || b.is_empty()
            || b.len() > MAX_SONG
            || total.saturating_add(b.len() as u64) > MAX_TOTAL
            || !seen.insert(p.clone())
        {
            return Err(RepositoryError::Invalid(
                "Duplicate path or package limits exceeded".into(),
            ));
        }
        total += b.len() as u64;
        entries.push(PackageSong {
            path: p,
            sha256: sha256_hex(b),
            size: b.len() as u64,
        });
    }
    let m = serde_json::to_vec(&PackageManifest {
        schema_version: 1,
        repository_id: id.into(),
        version: version.into(),
        songs: entries,
    })
    .map_err(|e| RepositoryError::Invalid(e.to_string()))?;
    if m.len() > MAX_MANIFEST {
        return Err(RepositoryError::Invalid("Manifest too large".into()));
    }
    let mut plain = Vec::new();
    plain.extend_from_slice(&(m.len() as u32).to_le_bytes());
    plain.extend_from_slice(&m);
    for (n, b) in songs {
        plain.extend_from_slice(&(n.len() as u16).to_le_bytes());
        plain.extend_from_slice(n.as_bytes());
        plain.extend_from_slice(&(b.len() as u64).to_le_bytes());
        plain.extend_from_slice(b);
    }
    let mut salt = [0; 16];
    let mut nonce = [0; 24];
    rand::rng()
        .try_fill_bytes(&mut salt)
        .map_err(|e| RepositoryError::Invalid(e.to_string()))?;
    rand::rng()
        .try_fill_bytes(&mut nonce)
        .map_err(|e| RepositoryError::Invalid(e.to_string()))?;
    let mut key = [0; 32];
    Argon2::new(
        argon2::Algorithm::Argon2id,
        argon2::Version::V0x13,
        argon(MEMORY)?,
    )
    .hash_password_into(password, &salt, &mut key)
    .map_err(|e| RepositoryError::Invalid(e.to_string()))?;
    let cipher = XChaCha20Poly1305::new_from_slice(&key)
        .map_err(|_| RepositoryError::Invalid("Invalid encryption key".into()))?;
    key.fill(0);
    let nonce = XNonce::try_from(&nonce[..])
        .map_err(|_| RepositoryError::Invalid("Invalid nonce".into()))?;
    let enc = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: &plain,
                aad: MAGIC,
            },
        )
        .map_err(|_| RepositoryError::Authentication)?;
    let mut out = Vec::new();
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&MEMORY.to_le_bytes());
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&enc);
    if out.len() as u64 > MAX_PACKAGE {
        return Err(RepositoryError::Invalid("Package too large".into()));
    }
    Ok(out)
}
fn take<'a>(b: &'a [u8], p: &mut usize, n: usize) -> Result<&'a [u8], RepositoryError> {
    let e = p
        .checked_add(n)
        .ok_or_else(|| RepositoryError::Invalid("Offset overflow".into()))?;
    let x = b
        .get(*p..e)
        .ok_or_else(|| RepositoryError::Invalid("Truncated package".into()))?;
    *p = e;
    Ok(x)
}
pub fn decrypt_package(
    b: &[u8],
    expected: &str,
    password: &[u8],
) -> Result<PackageContents, RepositoryError> {
    if !valid_sha(expected) || sha256_hex(b) != expected.to_ascii_lowercase() {
        return Err(RepositoryError::HashMismatch);
    }
    if b.len() < HEADER + 16 || b.len() as u64 > MAX_PACKAGE || &b[..8] != MAGIC {
        return Err(RepositoryError::Invalid(
            "Invalid package header or size".into(),
        ));
    }
    let mem = u32::from_le_bytes(
        b[8..12]
            .try_into()
            .map_err(|_| RepositoryError::Invalid("Bad KDF params".into()))?,
    );
    if !(32768..=131072).contains(&mem) {
        return Err(RepositoryError::Invalid(
            "KDF parameters out of bounds".into(),
        ));
    }
    let mut key = [0; 32];
    Argon2::new(
        argon2::Algorithm::Argon2id,
        argon2::Version::V0x13,
        argon(mem)?,
    )
    .hash_password_into(password, &b[12..28], &mut key)
    .map_err(|_| RepositoryError::Authentication)?;
    let cipher = XChaCha20Poly1305::new_from_slice(&key)
        .map_err(|_| RepositoryError::Invalid("Invalid decryption key".into()))?;
    key.fill(0);
    let nonce = XNonce::try_from(&b[28..52])
        .map_err(|_| RepositoryError::Invalid("Invalid nonce".into()))?;
    let plain = cipher
        .decrypt(
            &nonce,
            Payload {
                msg: &b[HEADER..],
                aad: MAGIC,
            },
        )
        .map_err(|_| RepositoryError::Authentication)?;
    parse_payload(&plain)
}
fn parse_payload(b: &[u8]) -> Result<PackageContents, RepositoryError> {
    let mut p = 0;
    let n = u32::from_le_bytes(
        take(b, &mut p, 4)?
            .try_into()
            .map_err(|_| RepositoryError::Invalid("Bad manifest length".into()))?,
    ) as usize;
    if n == 0 || n > MAX_MANIFEST {
        return Err(RepositoryError::Invalid(
            "Invalid internal manifest size".into(),
        ));
    }
    let m: PackageManifest = serde_json::from_slice(take(b, &mut p, n)?)
        .map_err(|e| RepositoryError::Invalid(e.to_string()))?;
    if m.schema_version != 1
        || !valid_id(&m.repository_id)
        || m.version.is_empty()
        || m.songs.len() > MAX_ENTRIES
    {
        return Err(RepositoryError::Invalid("Invalid internal manifest".into()));
    }
    let mut expected = std::collections::HashMap::new();
    let mut total = 0u64;
    for x in &m.songs {
        safe_path(&x.path)?;
        if !valid_sha(&x.sha256)
            || x.size == 0
            || x.size > MAX_SONG as u64
            || total.saturating_add(x.size) > MAX_TOTAL
            || expected.insert(x.path.clone(), x).is_some()
        {
            return Err(RepositoryError::Invalid(
                "Invalid song manifest entry".into(),
            ));
        }
        total += x.size;
    }
    let mut songs = Vec::new();
    let count = expected.len();
    for _ in 0..count {
        let n = u16::from_le_bytes(
            take(b, &mut p, 2)?
                .try_into()
                .map_err(|_| RepositoryError::Invalid("Bad filename length".into()))?,
        ) as usize;
        if n == 0 || n > 255 {
            return Err(RepositoryError::Invalid("Invalid filename length".into()));
        }
        let name = std::str::from_utf8(take(b, &mut p, n)?)
            .map_err(|_| RepositoryError::Invalid("Filename is not UTF-8".into()))?
            .to_owned();
        let path = format!("songs/{name}");
        safe_path(&path)?;
        let size = u64::from_le_bytes(
            take(b, &mut p, 8)?
                .try_into()
                .map_err(|_| RepositoryError::Invalid("Bad size".into()))?,
        );
        let len =
            usize::try_from(size).map_err(|_| RepositoryError::Invalid("Size overflow".into()))?;
        if len > MAX_SONG {
            return Err(RepositoryError::Invalid("Song too large".into()));
        }
        let data = take(b, &mut p, len)?.to_vec();
        let item = expected
            .remove(&path)
            .ok_or_else(|| RepositoryError::Invalid("Unexpected/duplicate song".into()))?;
        if item.size != size || item.sha256 != sha256_hex(&data) {
            return Err(RepositoryError::HashMismatch);
        }
        songs.push((name, data));
    }
    if p != b.len() || !expected.is_empty() {
        return Err(RepositoryError::Invalid(
            "Trailing or missing content".into(),
        ));
    }
    Ok((m, songs))
}
impl LibraryService {
    pub fn import_repository_package(
        &self,
        m: &RepositoryManifest,
        pkg: &[u8],
        password: &[u8],
    ) -> Result<RepositoryImportReport, RepositoryError> {
        m.validate()?;
        if pkg.len() as u64 != m.package_size {
            return Err(RepositoryError::Invalid("Package size mismatch".into()));
        }
        let (inner, songs) = decrypt_package(pkg, &m.package_sha256, password)?;
        if inner.repository_id != m.repository_id
            || inner.version != m.version
            || inner.songs.len() != m.song_count as usize
        {
            return Err(RepositoryError::Invalid("Package identity mismatch".into()));
        }
        let scans = songs
            .iter()
            .map(|(n, b)| {
                crate::library::scanner::scan(n, b)
                    .map(|i| (i, sha256_hex(b), n.clone(), b.clone()))
                    .map_err(RepositoryError::Invalid)
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut conn = self.lock();
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let mut placed = Vec::<(std::path::PathBuf, std::path::PathBuf)>::new();
        let mut report = RepositoryImportReport {
            repository_id: m.repository_id.clone(),
            imported: 0,
            duplicates: 0,
            song_ids: Vec::new(),
        };
        let work: Result<(), RepositoryError> = (|| {
            for (info, sha, name, data) in scans {
                if let Some(id) = find_by_sha(&tx, &sha)? {
                    report.duplicates += 1;
                    report.song_ids.push(id);
                    continue;
                }
                let managed = format!("{sha}.{}", info.format.managed_extension());
                let stage = self.stage_bytes("repository", &sha, &data)?;
                let dest = self.managed_path(&managed);
                placed.push((stage.clone(), dest.clone()));
                let id = insert_song(&tx, &info, &sha, &managed, &name, data.len() as i64)?;
                self.move_managed(&stage, &dest)?;
                report.imported += 1;
                report.song_ids.push(id);
            }
            Ok(())
        })();
        if let Err(e) = work {
            drop(tx);
            for (s, d) in placed {
                self.remove_staged(&s);
                self.remove_staged(&d);
            }
            return Err(e);
        }
        tx.execute("INSERT INTO repositories(repository_id,name,version,package_sha256,last_checked_at) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(repository_id) DO UPDATE SET name=excluded.name,version=excluded.version,package_sha256=excluded.package_sha256,last_checked_at=excluded.last_checked_at",params![m.repository_id,m.name,m.version,m.package_sha256,crate::library::now_ms()])?;
        if let Err(e) = tx.commit() {
            for (s, d) in placed {
                self.remove_staged(&s);
                self.remove_staged(&d);
            }
            return Err(e.into());
        }
        for (s, _) in placed {
            self.remove_staged(&s);
        }
        Ok(report)
    }
}
pub async fn fetch_manifest(u: &str) -> Result<RepositoryManifest, RepositoryError> {
    match parse_source(u)? {
        Source::Http(url) => fetch_json_manifest(url).await,
        Source::Drive(id) => {
            let url = url::Url::parse(&format!(
                "https://drive.google.com/uc?export=download&id={id}"
            ))
            .map_err(|e| RepositoryError::Invalid(e.to_string()))?;
            fetch_json_manifest(url).await
        }
    }
}
async fn fetch_json_manifest(url: url::Url) -> Result<RepositoryManifest, RepositoryError> {
    let r = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| RepositoryError::Transport(e.to_string()))?
        .get(url)
        .send()
        .await
        .map_err(|e| RepositoryError::Transport(e.to_string()))?;
    if !r.status().is_success() {
        return Err(RepositoryError::Transport(format!("HTTP {}", r.status())));
    }
    let b = r
        .bytes()
        .await
        .map_err(|e| RepositoryError::Transport(e.to_string()))?;
    if b.len() > 65536 {
        return Err(RepositoryError::Invalid("Manifest too large".into()));
    }
    let m: RepositoryManifest = serde_json::from_slice(&b).map_err(|_| {
        RepositoryError::Invalid("Shared URL must return public repository manifest JSON".into())
    })?;
    m.validate()?;
    Ok(m)
}
pub async fn download_package(
    m: &RepositoryManifest,
    dst: &Path,
    part: &Path,
) -> Result<(), RepositoryError> {
    m.validate()?;
    let url = match parse_source(&m.package_url)? {
        Source::Http(u) => u,
        Source::Drive(id) => url::Url::parse(&format!(
            "https://drive.google.com/uc?export=download&id={id}"
        ))
        .map_err(|e| RepositoryError::Invalid(e.to_string()))?,
    };
    if let Some(p) = part.parent() {
        fs::create_dir_all(p)?;
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| RepositoryError::Transport(e.to_string()))?;
    let mut offset = fs::metadata(part).map(|x| x.len()).unwrap_or(0);
    if offset > m.package_size {
        fs::remove_file(part)?;
        offset = 0;
    }
    let mut req = client.get(url);
    if offset > 0 {
        req = req.header(RANGE, format!("bytes={offset}-"));
    }
    let r = req
        .send()
        .await
        .map_err(|e| RepositoryError::Transport(e.to_string()))?;
    let append = offset > 0 && r.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    if append {
        let start = r
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("bytes "))
            .and_then(|v| v.split_once('-'))
            .and_then(|(v, _)| v.parse::<u64>().ok());
        if start != Some(offset) {
            return Err(RepositoryError::Transport("Invalid Range response".into()));
        }
    } else if !r.status().is_success() {
        return Err(RepositoryError::Transport(format!("HTTP {}", r.status())));
    }
    let mut f = OpenOptions::new()
        .create(true)
        .write(true)
        .append(append)
        .truncate(!append)
        .open(part)?;
    let mut stream = r.bytes_stream();
    use futures_util::StreamExt;
    while let Some(c) = stream.next().await {
        let c = c.map_err(|e| RepositoryError::Transport(e.to_string()))?;
        if f.metadata()?.len().saturating_add(c.len() as u64) > m.package_size {
            return Err(RepositoryError::Invalid(
                "Download exceeds declared size".into(),
            ));
        }
        f.write_all(&c)?;
    }
    f.flush()?;
    if f.metadata()?.len() != m.package_size {
        return Err(RepositoryError::Transport(
            "Incomplete download; .part retained".into(),
        ));
    }
    if hash_file(part)? != m.package_sha256.to_ascii_lowercase() {
        return Err(RepositoryError::HashMismatch);
    }
    fs::rename(part, dst)?;
    Ok(())
}
fn hash_file(p: &Path) -> Result<String, RepositoryError> {
    let mut f = File::open(p)?;
    let mut h = Sha256::new();
    let mut b = [0; 65536];
    loop {
        let n = f.read(&mut b)?;
        if n == 0 {
            break;
        }
        h.update(&b[..n]);
    }
    Ok(h.finalize().iter().map(|v| format!("{v:02x}")).collect())
}
pub fn list_repositories(s: &LibraryService) -> Result<Vec<RepositoryInfo>, RepositoryError> {
    let c = s.lock();
    let mut q=c.prepare("SELECT repository_id,name,version,package_sha256,last_checked_at FROM repositories ORDER BY name COLLATE NOCASE")?;
    Ok(q.query_map([], |r| {
        Ok(RepositoryInfo {
            repository_id: r.get(0)?,
            name: r.get(1)?,
            version: r.get(2)?,
            package_sha256: r.get(3)?,
            last_checked_at: r.get(4)?,
        })
    })?
    .collect::<Result<Vec<_>, _>>()?)
}
fn ipc(e: RepositoryError) -> AppError {
    AppError::new(AppErrorCode::LibraryInvalid, e.to_string())
}
#[tauri::command]
pub async fn repository_fetch_manifest(source: String) -> Result<RepositoryManifest, AppError> {
    fetch_manifest(&source).await.map_err(ipc)
}
#[tauri::command]
pub async fn repository_import(
    library: State<'_, LibraryHandle>,
    manifest: RepositoryManifest,
    password: String,
) -> Result<RepositoryImportReport, AppError> {
    manifest.validate().map_err(ipc)?;
    let service = library.service()?;
    let dst = service.repository_temp_path();
    let part = service.repository_part_path(&manifest.repository_id);
    let dl_dst = dst.clone();
    let dl_part = part.clone();
    let result = async {
        download_package(&manifest, &dl_dst, &dl_part)
            .await
            .map_err(ipc)?;
        let bytes = std::fs::read(&dl_dst)
            .map_err(|e| AppError::new(AppErrorCode::StorageIo, e.to_string()))?;
        let _ = std::fs::remove_file(&dl_dst);
        let m = manifest.clone();
        tauri::async_runtime::spawn_blocking(move || {
            service.import_repository_package(&m, &bytes, password.as_bytes())
        })
        .await
        .map_err(|e| AppError::new(AppErrorCode::LibraryDb, e.to_string()))?
        .map_err(ipc)
    }
    .await;
    if result.is_err() {
        let _ = std::fs::remove_file(&dl_dst);
    }
    let _ = std::fs::remove_file(&part);
    result
}
#[tauri::command]
pub async fn repository_list(
    library: State<'_, LibraryHandle>,
) -> Result<Vec<RepositoryInfo>, AppError> {
    let s = library.service()?;
    tauri::async_runtime::spawn_blocking(move || list_repositories(&s).map_err(ipc))
        .await
        .map_err(|e| AppError::new(AppErrorCode::LibraryDb, e.to_string()))?
}
