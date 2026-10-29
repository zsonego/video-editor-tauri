//! Read-only inventory and dependency-aware cleanup of downloaded templates and projects.
//! Custom templates are dependency sources only and are never deletion candidates.
use quick_xml::{events::Event, Reader};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::UNIX_EPOCH,
};

pub(super) const LOW_SPACE_THRESHOLD: u64 = 20 * 1024 * 1024 * 1024;
static CLEANUP_LOCK: Mutex<()> = Mutex::new(());
const MAX_XML_BYTES: u64 = 64 * 1024 * 1024;
const INTENT_NAME: &str = ".storage-cleanup-intent.json";
static NEXT_INTENT: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StorageSpace {
    storage_path: String,
    total_bytes: u64,
    available_bytes: u64,
    threshold_bytes: u64,
    low_space: bool,
}

#[derive(Clone, Deserialize, Serialize, Eq, PartialEq, Ord, PartialOrd)]
#[serde(rename_all = "camelCase")]
pub(super) struct CleanupSelection {
    kind: String,
    id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReferenceSource {
    kind: String,
    id: String,
    name: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CleanupItem {
    kind: String,
    id: String,
    name: String,
    path: String,
    size_bytes: u64,
    modified_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    template_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_used_at_ms: Option<u64>,
    referenced_by: Vec<ReferenceSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked_reason: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CleanupSnapshot {
    space: StorageSpace,
    projects: Vec<CleanupItem>,
    templates: Vec<CleanupItem>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeletedItem {
    kind: String,
    id: String,
    name: String,
    deleted_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FailedItem {
    kind: String,
    id: String,
    message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CleanupResult {
    snapshot: CleanupSnapshot,
    deleted: Vec<DeletedItem>,
    failed: Vec<FailedItem>,
    deleted_bytes: u64,
    freed_bytes: i64,
}

fn available_delta(after: u64, before: u64) -> i64 {
    ((after as i128) - (before as i128)).clamp(i64::MIN as i128, i64::MAX as i128) as i64
}

#[cfg(unix)]
fn disk_bytes(path: &Path) -> Result<(u64, u64), String> {
    use std::{ffi::CString, mem::MaybeUninit, os::unix::ffi::OsStrExt};
    let path = CString::new(path.as_os_str().as_bytes()).map_err(|_| "磁盘路径无效")?;
    let mut info = MaybeUninit::<libc::statvfs>::uninit();
    // statvfs writes the complete structure on success and accepts a NUL-terminated path.
    if unsafe { libc::statvfs(path.as_ptr(), info.as_mut_ptr()) } != 0 {
        return Err(format!(
            "读取磁盘空间失败: {}",
            std::io::Error::last_os_error()
        ));
    }
    let info = unsafe { info.assume_init() };
    let block = if info.f_frsize > 0 {
        info.f_frsize
    } else {
        info.f_bsize
    } as u64;
    Ok((
        (info.f_blocks as u64).saturating_mul(block),
        (info.f_bavail as u64).saturating_mul(block),
    ))
}

#[cfg(windows)]
fn disk_bytes(path: &Path) -> Result<(u64, u64), String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDiskFreeSpaceExW(
            path: *const u16,
            available: *mut u64,
            total: *mut u64,
            free: *mut u64,
        ) -> i32;
    }
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let (mut available, mut total, mut free) = (0, 0, 0);
    if unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut available, &mut total, &mut free) } == 0 {
        return Err(format!(
            "读取磁盘空间失败: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok((total, available))
}

#[cfg(not(any(unix, windows)))]
fn disk_bytes(_: &Path) -> Result<(u64, u64), String> {
    Err("当前系统不支持磁盘空间检查".into())
}

pub(super) fn check_space(template_root: &Path) -> Result<StorageSpace, String> {
    let path = fs::canonicalize(template_root).map_err(|error| error.to_string())?;
    let (total_bytes, available_bytes) = disk_bytes(&path)?;
    Ok(StorageSpace {
        storage_path: path.to_string_lossy().into_owned(),
        total_bytes,
        available_bytes,
        threshold_bytes: LOW_SPACE_THRESHOLD,
        low_space: available_bytes < LOW_SPACE_THRESHOLD,
    })
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|time| time.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

fn valid_id(id: &str) -> bool {
    !id.trim().is_empty()
        && !id.contains(['/', '\\', ':', '\0'])
        && matches!(
            Path::new(id).components().collect::<Vec<_>>().as_slice(),
            [Component::Normal(_)]
        )
}

fn read_intent(root: &Path) -> Result<Option<CleanupSelection>, String> {
    let path = root.join(INTENT_NAME);
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("读取未完成清理标记失败: {error}")),
    };
    if is_link(&meta) || !meta.is_file() || meta.len() > 4096 {
        return Err("未完成清理标记不是安全的普通文件，已阻止清理".into());
    }
    let value: CleanupSelection =
        serde_json::from_slice(&fs::read(&path).map_err(|error| error.to_string())?)
            .map_err(|_| "未完成清理标记损坏，无法确认依赖")?;
    if !valid_id(&value.id) || !matches!(value.kind.as_str(), "project" | "template") {
        return Err("未完成清理标记包含无效目录 ID".into());
    }
    Ok(Some(value))
}

fn journal_root(root: &Path) -> Result<PathBuf, String> {
    let meta = fs::symlink_metadata(root).map_err(|error| error.to_string())?;
    if is_link(&meta) || !meta.is_dir() {
        return Err("清理标记根目录无效或为符号链接".into());
    }
    fs::canonicalize(root).map_err(|error| error.to_string())
}

#[cfg(unix)]
fn sync_journal_dir(root: &Path) -> Result<(), String> {
    fs::File::open(root)
        .and_then(|file| file.sync_all())
        .map_err(|error| format!("同步清理标记失败: {error}"))
}
#[cfg(not(unix))]
fn sync_journal_dir(_: &Path) -> Result<(), String> {
    Ok(())
}

// Write only kind/id outside the directory being removed. A failed or interrupted
// recursive deletion can remove its XML first; this intent then preserves its
// unknown dependency constraint across another API call or an app restart.
fn write_intent(root: &Path, key: &CleanupSelection) -> Result<(), String> {
    if !valid_id(&key.id) || !matches!(key.kind.as_str(), "project" | "template") {
        return Err("清理标记目录 ID 无效".into());
    }
    let root = journal_root(root)?;
    if let Some(previous) = read_intent(&root)? {
        if previous != *key {
            match fs::symlink_metadata(root.join(&previous.kind).join(&previous.id)) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                _ => return Err("另有未完成清理或状态未知的目录，请先重试该目录".into()),
            }
        }
    }
    let temp = root.join(format!(
        ".storage-cleanup-intent-{}-{}.tmp",
        std::process::id(),
        NEXT_INTENT.fetch_add(1, Ordering::SeqCst)
    ));
    let mut created_temp = false;
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|error| error.to_string())?;
        created_temp = true;
        let data = serde_json::to_vec(key).map_err(|error| error.to_string())?;
        file.write_all(&data)
            .and_then(|_| file.sync_all())
            .map_err(|error| error.to_string())?;
        drop(file);
        fs::rename(&temp, root.join(INTENT_NAME)).map_err(|error| error.to_string())?;
        sync_journal_dir(&root)
    })();
    if result.is_err() && created_temp {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(|error| format!("无法安全保存清理标记，本次未继续删除: {error}"))
}

fn clear_intent(root: &Path, key: &CleanupSelection) -> Result<(), String> {
    let root = journal_root(root)?;
    match read_intent(&root)? {
        None => return Ok(()),
        Some(previous) if previous == *key => {}
        Some(_) => return Err("清理标记已变化，未移除其它任务的标记".into()),
    }
    fs::remove_file(root.join(INTENT_NAME)).map_err(|error| error.to_string())?;
    sync_journal_dir(&root)
}

fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_type().is_symlink() || meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

fn within(path: &Path, root: &Path) -> bool {
    #[cfg(windows)]
    {
        let path = path.to_string_lossy().replace('/', "\\").to_lowercase();
        let root = root
            .to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase();
        path == root || path.starts_with(&format!("{root}\\"))
    }
    #[cfg(not(windows))]
    {
        path.starts_with(root)
    }
}

fn lexical(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                result.pop();
            }
            other => result.push(other.as_os_str()),
        }
    }
    result
}

// Keep the lexical path too: deleting a cache can break a reference through one
// of its symlinks even if that symlink currently resolves outside the cache.
fn reference_paths(value: &str, xml_dir: &Path, owner_dir: &Path) -> Vec<PathBuf> {
    let value = value.trim();
    if value.is_empty() {
        return Vec::new();
    }
    let path = if value.starts_with("file://") {
        match reqwest::Url::parse(value)
            .ok()
            .and_then(|url| url.to_file_path().ok())
        {
            Some(path) => path,
            None => return Vec::new(),
        }
    } else {
        if value.contains("://") || value.starts_with("data:") {
            return Vec::new();
        }
        PathBuf::from(value.replace('\\', "/"))
    };
    let candidates = if path.is_absolute() {
        vec![path]
    } else {
        vec![
            xml_dir.join(&path),
            PathBuf::from(super::resolve_template_resource_filepath(
                owner_dir,
                &owner_dir.join("assets"),
                value,
            )),
        ]
    };
    let mut paths = Vec::new();
    for candidate in candidates {
        paths.push(lexical(&candidate));
        // Missing media still refers to its owning cache. Resolve the longest
        // existing prefix so symlinked parents are recognized in that case too.
        let mut prefix = candidate.as_path();
        let mut suffix = Vec::new();
        loop {
            if let Ok(mut resolved) = fs::canonicalize(prefix) {
                for component in suffix.iter().rev() {
                    resolved.push(component);
                }
                paths.push(lexical(&resolved));
                break;
            }
            let Some(name) = prefix.file_name() else {
                break;
            };
            suffix.push(name.to_os_string());
            let Some(parent) = prefix.parent() else {
                break;
            };
            prefix = parent;
        }
    }
    paths.sort();
    paths.dedup();
    paths
}

fn path_field(name: &[u8]) -> bool {
    let name = String::from_utf8_lossy(name).to_ascii_lowercase();
    matches!(
        name.as_str(),
        "filepath" | "generatepath" | "demo-path" | "backup" | "src" | "path"
    ) || name.ends_with("path")
        || name.ends_with("_file")
}

#[derive(Default)]
struct XmlInfo {
    name: Option<String>,
    paths: Vec<String>,
}

fn parse_xml(xml: &str) -> Result<XmlInfo, String> {
    let mut reader = Reader::from_str(xml);
    let mut stack = Vec::<Vec<u8>>::new();
    let mut texts = Vec::<String>::new();
    let mut roots = 0;
    let mut info = XmlInfo::default();
    loop {
        match reader.read_event().map_err(|error| error.to_string())? {
            Event::Start(tag) | Event::Empty(tag) => {
                let empty =
                    xml.as_bytes().get(reader.buffer_position() as usize - 2) == Some(&b'/');
                if stack.is_empty() {
                    roots += 1;
                }
                for attr in tag.attributes() {
                    let attr = attr.map_err(|error| error.to_string())?;
                    let value = attr
                        .decode_and_unescape_value(reader.decoder())
                        .map_err(|error| error.to_string())?
                        .into_owned();
                    if tag.name().as_ref() == b"template"
                        && attr.key.as_ref() == b"name"
                        && info.name.is_none()
                    {
                        info.name = Some(value.clone());
                    }
                    if path_field(attr.key.as_ref()) || Path::new(&value).is_absolute() {
                        info.paths.push(value);
                    }
                }
                if !empty {
                    stack.push(tag.name().as_ref().to_vec());
                    texts.push(String::new());
                }
            }
            Event::End(_) => {
                let name = stack.pop().ok_or("XML 标签不匹配")?;
                let value = texts.pop().ok_or("XML 标签不匹配")?;
                if path_field(&name) || Path::new(value.trim()).is_absolute() {
                    info.paths.push(value);
                }
            }
            Event::Text(text) => {
                let text = text.decode().map_err(|error| error.to_string())?;
                if let Some(value) = texts.last_mut() {
                    value.push_str(&text);
                } else if !text.trim().is_empty() {
                    return Err("XML 根节点外存在正文".into());
                }
            }
            Event::CData(text) => {
                let value = text
                    .decode()
                    .map_err(|error| error.to_string())?
                    .into_owned();
                texts
                    .last_mut()
                    .ok_or("XML 根节点外存在 CDATA")?
                    .push_str(&value);
            }
            Event::GeneralRef(reference) => {
                let reference = reference.decode().map_err(|error| error.to_string())?;
                let entity = format!("&{reference};");
                let value = quick_xml::escape::unescape(&entity)
                    .map_err(|error| format!("XML 包含无法确认的实体引用: {error}"))?;
                texts
                    .last_mut()
                    .ok_or("XML 根节点外存在实体")?
                    .push_str(&value);
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if !stack.is_empty() || roots != 1 {
        return Err("XML 根节点或闭合标签无效".into());
    }
    Ok(info)
}

struct Source {
    reference: ReferenceSource,
    paths: Vec<PathBuf>,
    incomplete: bool,
}

#[derive(Default)]
struct Walk {
    bytes: u64,
    xml_files: Vec<PathBuf>,
    links: Vec<PathBuf>,
    incomplete: bool,
    partial: bool,
    linked_directories: bool,
}

fn dependency_xml(name: &str) -> bool {
    name.eq_ignore_ascii_case("template.xml") || name.eq_ignore_ascii_case("projectFile.xml")
}

fn walk(path: &Path, result: &mut Walk, warnings: &mut Vec<String>) {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) => {
            warnings.push(format!("无法读取 {}: {error}", path.display()));
            result.incomplete = true;
            return;
        }
    };
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    if name.ends_with(".part") || name.ends_with(".part.json") || name == ".assets.tmp" {
        result.partial = true;
    }
    if is_link(&meta) {
        result.bytes = result.bytes.saturating_add(meta.len());
        result.links.push(path.to_path_buf());
        if fs::metadata(path).is_ok_and(|target| target.is_dir()) {
            result.linked_directories = true;
        }
        if dependency_xml(name) {
            result.incomplete = true;
            warnings.push(format!(
                "依赖 XML 为符号链接，未跟随读取: {}",
                path.display()
            ));
        }
    } else if meta.is_dir() {
        match fs::read_dir(path) {
            Ok(entries) => {
                for entry in entries {
                    match entry {
                        Ok(entry) => walk(&entry.path(), result, warnings),
                        Err(error) => {
                            result.incomplete = true;
                            warnings.push(format!("目录遍历不完整 {}: {error}", path.display()));
                        }
                    }
                }
            }
            Err(error) => {
                result.incomplete = true;
                warnings.push(format!("无法遍历 {}: {error}", path.display()));
            }
        }
    } else if meta.is_file() {
        result.bytes = result.bytes.saturating_add(meta.len());
        if dependency_xml(name) {
            result.xml_files.push(path.to_path_buf());
        }
    }
}

fn source_for(
    kind: &str,
    id: &str,
    path: &Path,
    warnings: &mut Vec<String>,
) -> (Source, Walk, Option<String>) {
    let mut walked = Walk::default();
    walk(path, &mut walked, warnings);
    let mut source = Source {
        reference: ReferenceSource {
            kind: kind.into(),
            id: id.into(),
            name: id.into(),
        },
        paths: Vec::new(),
        incomplete: walked.incomplete || (kind == "custom" && walked.linked_directories),
    };
    if kind == "custom" && walked.linked_directories {
        warnings.push("我的模板包含未跟随的目录链接，无法完整确认依赖".into());
    }
    let mut template_xml = None;
    for file in &walked.xml_files {
        let parsed = (|| {
            if fs::metadata(file).map_err(|error| error.to_string())?.len() > MAX_XML_BYTES {
                return Err("XML 文件过大，无法安全检查依赖".to_string());
            }
            let xml = fs::read_to_string(file).map_err(|error| error.to_string())?;
            let info = parse_xml(&xml)?;
            Ok((xml, info))
        })();
        match parsed {
            Ok((xml, info)) => {
                if file.parent() == Some(path)
                    && file
                        .file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| name.eq_ignore_ascii_case("template.xml"))
                {
                    if let Some(name) = info.name.filter(|name| !name.trim().is_empty()) {
                        source.reference.name = name;
                    }
                    template_xml = Some(xml);
                }
                for value in info.paths {
                    source.paths.extend(reference_paths(
                        &value,
                        file.parent().unwrap_or(path),
                        path,
                    ));
                }
            }
            Err(error) => {
                source.incomplete = true;
                warnings.push(format!("无法完整检查依赖 {}: {error}", file.display()));
            }
        }
    }
    for link in &walked.links {
        if let Ok(target) = fs::canonicalize(link) {
            source.paths.push(target);
        }
    }
    (source, walked, template_xml)
}

fn cache_complete(path: &Path, xml: &str, partial: bool) -> bool {
    if partial || !path.join("assets").is_dir() {
        return false;
    }
    let manifest_path = path.join(super::TEMPLATE_CACHE_MANIFEST_NAME);
    if manifest_path.exists() {
        let Some(manifest) = super::read_template_cache_manifest(path) else {
            return false;
        };
        if manifest.schema_version != super::TEMPLATE_CACHE_SCHEMA_VERSION
            || !manifest.completed
            || !super::xml_matches_template_version(xml, &manifest.template_version)
        {
            return false;
        }
        match manifest.mode.as_str() {
            super::TEMPLATE_CACHE_MODE_LEGACY_FULL => {
                super::legacy_template_files_complete(xml, path, &path.join("assets"))
            }
            super::TEMPLATE_CACHE_MODE_ROW_ONLINE | super::TEMPLATE_CACHE_MODE_ASSETS_ONLINE => {
                super::assets_template_files_complete(&path.join("assets"))
            }
            _ => false,
        }
    } else {
        super::legacy_template_files_complete(xml, path, &path.join("assets"))
    }
}

struct Scan {
    snapshot: CleanupSnapshot,
    roots: BTreeMap<String, PathBuf>,
    candidates: BTreeMap<CleanupSelection, CleanupItem>,
}

fn scan(root: &Path) -> Result<Scan, String> {
    let root_meta = fs::symlink_metadata(root).map_err(|error| error.to_string())?;
    if is_link(&root_meta) || !root_meta.is_dir() {
        return Err("aicut 清理根目录不是普通目录或包含符号链接，已拒绝清理".into());
    }
    let root = fs::canonicalize(root).map_err(|error| error.to_string())?;
    let mut warnings = Vec::new();
    let mut roots = BTreeMap::new();
    for kind in ["project", "template"] {
        let path = root.join(kind);
        let meta = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
        if is_link(&meta) || !meta.is_dir() {
            return Err(format!(
                "{kind} 清理根目录不是普通目录或包含符号链接，已拒绝清理"
            ));
        }
        let resolved = fs::canonicalize(&path).map_err(|error| error.to_string())?;
        if resolved.parent() != Some(root.as_path()) || resolved == root {
            return Err(format!("{kind} 清理根目录已越出 aicut 数据目录"));
        }
        roots.insert(kind.to_string(), resolved);
    }
    if within(&roots["project"], &roots["template"])
        || within(&roots["template"], &roots["project"])
    {
        return Err("工程与模板清理根目录重叠，已拒绝清理".into());
    }
    let mut candidates = BTreeMap::new();
    let mut sources = Vec::new();
    let mut unknown_root_entries = false;
    let intent = match read_intent(&root) {
        Ok(Some(key)) => match fs::symlink_metadata(roots[&key.kind].join(&key.id)) {
            Ok(meta) if meta.is_dir() && !is_link(&meta) => {
                warnings.push(format!(
                    "{} 有未完成的清理，其依赖信息可能不完整；请先重试清理该目录",
                    key.id
                ));
                Some(key)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            _ => {
                unknown_root_entries = true;
                warnings.push("未完成清理目录的状态无法安全确认，已阻止其它清理".into());
                None
            }
        },
        Ok(None) => None,
        Err(error) => {
            unknown_root_entries = true;
            warnings.push(error);
            None
        }
    };
    for kind in ["project", "template"] {
        let kind_root = roots[kind].clone();
        for entry in fs::read_dir(&kind_root).map_err(|error| error.to_string())? {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    unknown_root_entries = true;
                    warnings.push(format!("读取 {kind} 目录项失败: {error}"));
                    continue;
                }
            };
            let path = entry.path();
            let meta = match fs::symlink_metadata(&path) {
                Ok(meta) => meta,
                Err(error) => {
                    unknown_root_entries = true;
                    warnings.push(format!("读取目录 {} 失败: {error}", path.display()));
                    continue;
                }
            };
            if is_link(&meta) {
                unknown_root_entries = true;
                warnings.push(format!(
                    "已跳过符号链接目录，无法确认其依赖: {}",
                    path.display()
                ));
                continue;
            }
            if !meta.is_dir() {
                continue;
            }
            let Some(id) = entry
                .file_name()
                .to_str()
                .map(str::to_owned)
                .filter(|id| valid_id(id))
            else {
                unknown_root_entries = true;
                warnings.push(format!("已跳过名称无效的目录: {}", path.display()));
                continue;
            };
            // Capture the directory timestamp before reading its contents.
            let modified_at_ms = modified_ms(&meta);
            let (mut source, walked, xml) = source_for(kind, &id, &path, &mut warnings);
            let retrying = intent
                .as_ref()
                .is_some_and(|key| key.kind == kind && key.id == id);
            if retrying {
                source.incomplete = true;
            }
            if kind == "project"
                || retrying
                || xml
                    .as_ref()
                    .is_some_and(|xml| cache_complete(&path, xml, walked.partial))
            {
                candidates.insert(
                    CleanupSelection {
                        kind: kind.into(),
                        id: id.clone(),
                    },
                    CleanupItem {
                        kind: kind.into(),
                        id: id.clone(),
                        name: source.reference.name.clone(),
                        path: path.to_string_lossy().into_owned(),
                        size_bytes: walked.bytes,
                        modified_at_ms,
                        template_id: if kind == "project" {
                            id.rsplit_once('-')
                                .map(|(template, _)| template.to_string())
                                .filter(|id| !id.is_empty())
                        } else {
                            None
                        },
                        last_used_at_ms: if kind == "template" { Some(0) } else { None },
                        referenced_by: Vec::new(),
                        blocked_reason: if walked.incomplete {
                            Some("目录无法完整遍历，暂不能安全清理".into())
                        } else {
                            None
                        },
                    },
                );
            }
            sources.push(source);
        }
    }
    let custom = root.join("custom");
    match fs::symlink_metadata(&custom) {
        Ok(custom_meta) => {
            // One source encompasses the entire custom tree, including old layouts.
            let (mut source, _, _) = source_for("custom", "custom", &custom, &mut warnings);
            if is_link(&custom_meta) {
                source.incomplete = true;
            }
            sources.push(Source {
                reference: ReferenceSource {
                    name: "我的模板（custom）".into(),
                    ..source.reference
                },
                ..source
            });
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            unknown_root_entries = true;
            warnings.push(format!(
                "无法检查我的模板依赖 {}: {error}",
                custom.display()
            ));
        }
    }
    for (key, item) in &mut candidates {
        let target = Path::new(&item.path);
        for source in &sources {
            let same = source.reference.kind == key.kind && source.reference.id == key.id;
            if same {
                continue;
            }
            if source.paths.iter().any(|path| within(path, target)) {
                item.referenced_by.push(source.reference.clone());
                if source.reference.kind == "custom" {
                    item.blocked_reason = Some("我的模板仍引用此目录中的文件".into());
                }
            }
            if source.incomplete {
                item.blocked_reason = Some(format!(
                    "{} 的依赖信息无法完整检查，暂不能安全清理",
                    source.reference.name
                ));
            }
        }
        item.referenced_by
            .sort_by(|a, b| (&a.kind, &a.id).cmp(&(&b.kind, &b.id)));
        item.referenced_by
            .dedup_by(|a, b| a.kind == b.kind && a.id == b.id);
        if unknown_root_entries {
            item.blocked_reason =
                Some("本地目录清单或符号链接依赖无法完整检查，暂不能安全清理".into());
        }
    }
    // Template association uses cache directory IDs, never the random XML template ID.
    let templates: Vec<_> = candidates
        .iter()
        .filter(|(key, _)| key.kind == "template")
        .map(|(key, item)| (key.id.clone(), PathBuf::from(&item.path)))
        .collect();
    let mut usage = BTreeMap::<String, u64>::new();
    for (key, item) in &mut candidates {
        if key.kind != "project" {
            continue;
        }
        let source = sources
            .iter()
            .find(|source| source.reference.kind == "project" && source.reference.id == key.id);
        let referenced: Vec<_> = templates
            .iter()
            .filter(|(_, path)| {
                source.is_some_and(|source| {
                    source.paths.iter().any(|reference| within(reference, path))
                })
            })
            .map(|(id, _)| id.clone())
            .collect();
        if item.template_id.is_none() {
            item.template_id = referenced.first().cloned();
        }
        for id in item.template_id.iter().chain(referenced.iter()) {
            usage
                .entry(id.clone())
                .and_modify(|time| *time = (*time).max(item.modified_at_ms))
                .or_insert(item.modified_at_ms);
        }
    }
    for (key, item) in &mut candidates {
        if key.kind == "template" {
            item.last_used_at_ms = Some(usage.get(&key.id).copied().unwrap_or(0));
        }
    }
    let mut projects: Vec<_> = candidates
        .values()
        .filter(|item| item.kind == "project")
        .cloned()
        .collect();
    let mut templates: Vec<_> = candidates
        .values()
        .filter(|item| item.kind == "template")
        .cloned()
        .collect();
    projects.sort_by(|a, b| (a.modified_at_ms, &a.id).cmp(&(b.modified_at_ms, &b.id)));
    templates.sort_by(|a, b| {
        (a.last_used_at_ms, a.modified_at_ms, &a.id).cmp(&(
            b.last_used_at_ms,
            b.modified_at_ms,
            &b.id,
        ))
    });
    Ok(Scan {
        snapshot: CleanupSnapshot {
            space: check_space(&root.join("template"))?,
            projects,
            templates,
            warnings,
        },
        roots,
        candidates,
    })
}

pub(super) fn list_items(root: &Path) -> Result<CleanupSnapshot, String> {
    let _guard = CLEANUP_LOCK.lock().map_err(|error| error.to_string())?;
    Ok(scan(root)?.snapshot)
}

fn deletion_reason(scan: &Scan, key: &CleanupSelection) -> Option<String> {
    let item = scan.candidates.get(key)?;
    if let Some(reason) = &item.blocked_reason {
        return Some(reason.clone());
    }
    if !item.referenced_by.is_empty() {
        return Some(format!(
            "仍被 {} 引用，请先清理引用它的工程",
            item.referenced_by
                .iter()
                .map(|source| source.name.as_str())
                .collect::<Vec<_>>()
                .join("、")
        ));
    }
    None
}

fn remove_exact(scan: &Scan, key: &CleanupSelection) -> Result<u64, String> {
    let item = scan
        .candidates
        .get(key)
        .ok_or("该目录不在当前可清理列表中")?;
    if !valid_id(&key.id) {
        return Err("清理目录 ID 无效".into());
    }
    let parent = scan.roots.get(&key.kind).ok_or("清理类型无效")?;
    let path = parent.join(&key.id);
    let meta = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
    let resolved = fs::canonicalize(&path).map_err(|error| error.to_string())?;
    if is_link(&meta)
        || !meta.is_dir()
        || resolved.parent() != Some(parent)
        || resolved == *parent
        || resolved != PathBuf::from(&item.path)
    {
        return Err("清理目录路径已变化或包含越界符号链接".into());
    }
    // remove_dir_all does not follow symlinks inside the tree. The exact root was
    // just checked against a fresh native inventory; no caller-supplied paths are used.
    fs::remove_dir_all(&path).map_err(|error| format!("删除目录失败: {error}"))?;
    Ok(item.size_bytes)
}

pub(super) fn delete_items(
    root: &Path,
    items: Vec<CleanupSelection>,
) -> Result<CleanupResult, String> {
    delete_with(root, items, remove_exact)
}

fn delete_with(
    root: &Path,
    items: Vec<CleanupSelection>,
    mut remove: impl FnMut(&Scan, &CleanupSelection) -> Result<u64, String>,
) -> Result<CleanupResult, String> {
    let _guard = CLEANUP_LOCK.lock().map_err(|error| error.to_string())?;
    let _template_guard = super::project_audio::TEMPLATE_LOCK
        .lock()
        .map_err(|error| error.to_string())?;
    let mut current = scan(root)?;
    let before = current.snapshot.space.available_bytes;
    let original_volume = PathBuf::from(&current.snapshot.space.storage_path);
    let original_roots = current.roots.clone();
    let mut pending = BTreeSet::new();
    let mut failed = Vec::new();
    let mut deleted = Vec::new();
    for key in items {
        if !valid_id(&key.id)
            || !matches!(key.kind.as_str(), "project" | "template")
            || !current.candidates.contains_key(&key)
        {
            failed.push(FailedItem {
                kind: key.kind,
                id: key.id,
                message: "该目录 ID 无效或不在当前可清理列表中".into(),
            });
        } else {
            pending.insert(key);
        }
    }
    // Projects go first. A referenced project only becomes eligible after every
    // referencing project was actually deleted, not merely selected in the UI.
    let mut scan_error = None;
    let mut stopped_reason = None;
    for kind in ["project", "template"] {
        loop {
            if scan_error.is_some() || stopped_reason.is_some() {
                break;
            }
            match scan(root) {
                Ok(refreshed) if refreshed.roots == original_roots => current = refreshed,
                Ok(_) => {
                    scan_error = Some("清理根目录在操作过程中发生变化".into());
                    break;
                }
                Err(error) => {
                    scan_error = Some(error);
                    break;
                }
            }
            let next = pending
                .iter()
                .find(|key| {
                    key.kind == kind
                        && current.candidates.contains_key(*key)
                        && deletion_reason(&current, key).is_none()
                })
                .cloned();
            let Some(key) = next else {
                break;
            };
            let item = current.candidates.get(&key).unwrap();
            if let Err(message) = write_intent(root, &key) {
                stopped_reason = Some("无法安全保存未完成清理状态，已停止本次清理".into());
                failed.push(FailedItem {
                    kind: key.kind.clone(),
                    id: key.id.clone(),
                    message,
                });
                pending.remove(&key);
                break;
            }
            match remove(&current, &key) {
                Ok(deleted_bytes) => {
                    deleted.push(DeletedItem {
                        kind: key.kind.clone(),
                        id: key.id.clone(),
                        name: item.name.clone(),
                        deleted_bytes,
                    });
                    current
                        .snapshot
                        .projects
                        .retain(|item| !(item.kind == key.kind && item.id == key.id));
                    current
                        .snapshot
                        .templates
                        .retain(|item| !(item.kind == key.kind && item.id == key.id));
                    current.candidates.remove(&key);
                    if let Err(error) = clear_intent(root, &key) {
                        stopped_reason = Some(format!(
                            "目录已删除，但清理标记更新失败，已停止后续清理: {error}"
                        ));
                    }
                }
                Err(message) => {
                    // A recursive removal may have removed dependency XML before
                    // failing on a locked media file. Never infer from the next
                    // scan that this still-existing source no longer has dependencies.
                    stopped_reason = Some("有目录删除失败且可能只删除了部分文件，为保护其依赖已停止后续清理；请先检查失败项".to_string());
                    failed.push(FailedItem {
                        kind: key.kind.clone(),
                        id: key.id.clone(),
                        message,
                    });
                }
            }
            pending.remove(&key);
        }
    }
    match scan(root) {
        Ok(refreshed) if refreshed.roots == original_roots => current = refreshed,
        Ok(_) => {
            scan_error = Some("清理根目录在操作过程中发生变化".into());
        }
        Err(error) => {
            scan_error = Some(error);
        }
    }
    if let Some(error) = &scan_error {
        current
            .snapshot
            .warnings
            .push(format!("清理后重新检查失败，已停止后续清理: {error}"));
        if let Ok(space) = check_space(&original_volume) {
            current.snapshot.space = space;
        }
    }
    if let Some(reason) = &stopped_reason {
        current.snapshot.warnings.push(reason.clone());
    }
    for key in pending {
        let message = stopped_reason
            .clone()
            .or_else(|| {
                scan_error
                    .as_ref()
                    .map(|error| format!("依赖重新检查失败，已停止清理: {error}"))
            })
            .or_else(|| deletion_reason(&current, &key))
            .unwrap_or_else(|| "目录已变化或存在无法安全解除的依赖，请刷新后重试".into());
        failed.push(FailedItem {
            kind: key.kind,
            id: key.id,
            message,
        });
    }
    let deleted_bytes = deleted
        .iter()
        .fold(0u64, |sum, item| sum.saturating_add(item.deleted_bytes));
    let freed_bytes = available_delta(current.snapshot.space.available_bytes, before);
    Ok(CleanupResult {
        snapshot: current.snapshot,
        deleted,
        failed,
        deleted_bytes,
        freed_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::atomic::{AtomicU64, Ordering},
        time::Duration,
    };
    static NEXT_FIXTURE: AtomicU64 = AtomicU64::new(0);
    struct Fixture {
        base: PathBuf,
        root: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let base = std::env::temp_dir().join(format!(
                "aicut-cleanup-fixture-{}-{}",
                std::process::id(),
                NEXT_FIXTURE.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir(&base).unwrap();
            let root = base.join("aicut");
            fs::create_dir_all(root.join("template")).unwrap();
            fs::create_dir_all(root.join("project")).unwrap();
            Self { base, root }
        }
        fn project(&self, id: &str, name: &str, body: &str) -> PathBuf {
            let path = self.root.join("project").join(id);
            fs::create_dir_all(&path).unwrap();
            fs::write(path.join("template.xml"),format!(r#"<xmeml><template id="random-not-cache-id" name="{}" version="1.0">{body}</template></xmeml>"#,super::super::escape_xml_attribute(name))).unwrap();
            fs::write(path.join("media.mp4"), b"project-media").unwrap();
            path
        }
        fn cache(&self, id: &str, mode: Option<&str>) -> PathBuf {
            let path = self.root.join("template").join(id);
            fs::create_dir_all(path.join("assets")).unwrap();
            fs::write(path.join("assets/bottom.mp4"), b"bottom-video").unwrap();
            fs::write(path.join("assets/template.mp4"), b"preview-video").unwrap();
            fs::write(path.join("template.xml"),format!(r#"<xmeml><template id="random-xml-{id}" name="模板-{id}" version="1.0"><video><demo-path>assets/template.mp4</demo-path></video><default-asset><asset id="a" filepath="assets/bottom.mp4"/></default-asset></template></xmeml>"#)).unwrap();
            if let Some(mode) = mode {
                self.manifest(&path, mode, true, 1, "1.0");
            }
            path
        }
        fn manifest(&self, path: &Path, mode: &str, completed: bool, schema: u32, version: &str) {
            fs::write(path.join("cache-manifest.json"),serde_json::to_vec(&serde_json::json!({"schemaVersion":schema,"mode":mode,"completed":completed,"templateVersion":version,"bucket":"test"})).unwrap()).unwrap();
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }
    fn selection(kind: &str, id: &str) -> CleanupSelection {
        CleanupSelection {
            kind: kind.into(),
            id: id.into(),
        }
    }
    fn attr_path(path: &Path) -> String {
        super::super::escape_xml_attribute(&path.to_string_lossy())
    }
    fn text_path(path: &Path) -> String {
        super::super::escape_xml_text(&path.to_string_lossy())
    }
    fn set_mtime(path: &Path, millis: u64) {
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.custom_flags(0x02000000);
        }
        options
            .open(path)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis(millis))
            .unwrap();
    }

    #[test]
    fn reports_real_volume_camel_case_contract_and_does_not_mutate_folder_times() {
        let fixture = Fixture::new();
        let project = fixture.project("26-9", "工程名称", "");
        let cache = fixture.cache("26", Some("assets-online"));
        set_mtime(&project, 200_000);
        set_mtime(&cache, 100_000);
        let before_project = modified_ms(&fs::metadata(&project).unwrap());
        let before_cache = modified_ms(&fs::metadata(&cache).unwrap());
        let value = serde_json::to_value(list_items(&fixture.root).unwrap()).unwrap();
        assert_eq!(
            value["space"]["storagePath"],
            fs::canonicalize(fixture.root.join("template"))
                .unwrap()
                .to_string_lossy()
                .as_ref()
        );
        assert_eq!(value["space"]["thresholdBytes"], 20u64 * 1024 * 1024 * 1024);
        let available = value["space"]["availableBytes"].as_u64().unwrap();
        assert!(value["space"]["totalBytes"].as_u64().unwrap() >= available);
        assert_eq!(value["space"]["lowSpace"], available < LOW_SPACE_THRESHOLD);
        let item = &value["projects"][0];
        assert_eq!(item["name"], "工程名称");
        assert_eq!(item["id"], "26-9");
        assert_eq!(item["templateId"], "26");
        assert_eq!(item["modifiedAtMs"], before_project);
        assert!(item["sizeBytes"].as_u64().unwrap() > 0);
        assert_eq!(value["templates"][0]["lastUsedAtMs"], before_project);
        assert!(value["warnings"].as_array().unwrap().is_empty());
        assert_eq!(modified_ms(&fs::metadata(project).unwrap()), before_project);
        assert_eq!(modified_ms(&fs::metadata(cache).unwrap()), before_cache);
    }

    #[test]
    fn lists_only_complete_manifest_or_complete_legacy_caches() {
        let fixture = Fixture::new();
        for (id, mode) in [
            ("legacy", Some("legacy-full")),
            ("assets", Some("assets-online")),
            ("row", Some("row-online")),
            ("old", None),
        ] {
            fixture.cache(id, mode);
        }
        for id in [
            "pending",
            "schema",
            "version",
            "mode",
            "partial",
            "broken-manifest",
            "missing-bottom",
            "no-assets",
        ] {
            fixture.cache(id, Some("assets-online"));
        }
        fixture.manifest(
            &fixture.root.join("template/pending"),
            "assets-online",
            false,
            1,
            "1.0",
        );
        fixture.manifest(
            &fixture.root.join("template/schema"),
            "assets-online",
            true,
            99,
            "1.0",
        );
        fixture.manifest(
            &fixture.root.join("template/version"),
            "assets-online",
            true,
            1,
            "2.0",
        );
        fixture.manifest(
            &fixture.root.join("template/mode"),
            "not-a-mode",
            true,
            1,
            "1.0",
        );
        fs::write(
            fixture.root.join("template/partial/assets.zip.part"),
            b"unfinished",
        )
        .unwrap();
        fs::write(
            fixture
                .root
                .join("template/broken-manifest/cache-manifest.json"),
            b"not-json",
        )
        .unwrap();
        fixture.manifest(
            &fixture.root.join("template/missing-bottom"),
            "legacy-full",
            true,
            1,
            "1.0",
        );
        fs::remove_file(
            fixture
                .root
                .join("template/missing-bottom/assets/bottom.mp4"),
        )
        .unwrap();
        fs::remove_dir_all(fixture.root.join("template/no-assets/assets")).unwrap();
        let snapshot = list_items(&fixture.root).unwrap();
        let ids: BTreeSet<_> = snapshot
            .templates
            .iter()
            .map(|item| item.id.as_str())
            .collect();
        // Legacy caches remain complete when the optional bottom.mp4 is absent.
        assert_eq!(
            ids,
            BTreeSet::from(["assets", "legacy", "missing-bottom", "old", "row"])
        );
        assert!(snapshot
            .templates
            .iter()
            .all(|item| item.blocked_reason.is_none()));
    }

    #[test]
    fn sorts_by_project_mtime_and_template_last_usage_without_xml_random_ids() {
        let fixture = Fixture::new();
        for (id, time) in [
            ("26", 5_000),
            ("122", 6_000),
            ("unused-a", 20_000),
            ("unused-b", 10_000),
        ] {
            let path = fixture.cache(id, Some("assets-online"));
            set_mtime(&path, time);
        }
        let p1 = fixture.project("26-1", "早期工程", "");
        set_mtime(&p1, 100_000);
        let p3 = fixture.project("26-3", "最新工程", "");
        set_mtime(&p3, 300_000);
        let p2 = fixture.project(
            "unknown",
            "关联路径工程",
            &format!(
                "<filepath>{}</filepath>",
                text_path(&fixture.root.join("template/122/assets/bottom.mp4"))
            ),
        );
        set_mtime(&p2, 200_000);
        let snapshot = list_items(&fixture.root).unwrap();
        assert_eq!(
            snapshot
                .projects
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            ["26-1", "unknown", "26-3"]
        );
        assert_eq!(
            snapshot
                .templates
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            ["unused-b", "unused-a", "122", "26"]
        );
        assert_eq!(snapshot.projects[1].template_id.as_deref(), Some("122"));
        assert_eq!(snapshot.templates[2].last_used_at_ms, Some(200_000));
        assert_eq!(snapshot.templates[3].last_used_at_ms, Some(300_000));
    }

    #[test]
    fn parses_entities_cdata_signed_urls_and_all_local_path_fields() {
        let fixture = Fixture::new();
        let cache = fixture.cache("26-child", Some("assets-online"));
        let resource = cache.join("assets/a&b.mp4");
        fs::write(&resource, b"media").unwrap();
        let project=fixture.project("26-child-1","名字 & 提示",&format!(r#"<filepath>{}</filepath><prompt>普通 &amp; 文字 &#x4E2D;</prompt><backup><![CDATA[{}]]></backup><filepath>https://media.example.test/a.mp4?authorization=abc&amp;part=1</filepath>"#,text_path(&resource),resource.display()));
        fs::write(project.join("projectFile.xml"),format!(r#"<project><asset id="x" generatepath="{}" backup="{}"/><demo-path>{}</demo-path></project>"#,attr_path(&resource),attr_path(&resource),text_path(&resource))).unwrap();
        let snapshot = list_items(&fixture.root).unwrap();
        assert!(snapshot.warnings.is_empty(), "{:?}", snapshot.warnings);
        assert!(snapshot.projects[0].blocked_reason.is_none());
        assert_eq!(snapshot.templates[0].referenced_by.len(), 1);
        assert_eq!(snapshot.templates[0].referenced_by[0].id, "26-child-1");
        let parsed =
            parse_xml("<template><filepath>/tmp/a&#38;b/&#x4E2D;.mp4</filepath></template>")
                .unwrap();
        assert_eq!(parsed.paths, ["/tmp/a&b/中.mp4"]);
    }

    #[test]
    fn blocks_unselected_dependencies_and_deletes_selected_projects_before_templates() {
        let fixture = Fixture::new();
        let cache = fixture.cache("26", Some("assets-online"));
        fixture.project(
            "26-1",
            "有关联的工程",
            &format!(
                "<filepath>{}</filepath>",
                text_path(&cache.join("assets/bottom.mp4"))
            ),
        );
        let first = delete_items(&fixture.root, vec![selection("template", "26")]).unwrap();
        assert!(first.deleted.is_empty());
        assert_eq!(first.failed.len(), 1);
        assert!(cache.exists());
        let result = delete_items(
            &fixture.root,
            vec![selection("template", "26"), selection("project", "26-1")],
        )
        .unwrap();
        assert!(result.failed.is_empty());
        assert_eq!(
            result
                .deleted
                .iter()
                .map(|item| item.kind.as_str())
                .collect::<Vec<_>>(),
            ["project", "template"]
        );
        assert_eq!(
            result.deleted_bytes,
            result
                .deleted
                .iter()
                .map(|item| item.deleted_bytes)
                .sum::<u64>()
        );
        assert!(result.snapshot.projects.is_empty());
        assert!(result.snapshot.templates.is_empty());
        let json = serde_json::to_value(result).unwrap();
        assert!(json["deletedBytes"].as_u64().unwrap() > 0);
        assert!(json.get("freedBytes").is_some());
    }

    #[test]
    fn deletes_cross_project_dependencies_in_order_and_retains_cycles() {
        let fixture = Fixture::new();
        let b = fixture.project("26-b", "B", "");
        fixture.project(
            "26-a",
            "A",
            &format!(r#"<asset filepath="{}"/>"#, attr_path(&b.join("media.mp4"))),
        );
        let result = delete_items(
            &fixture.root,
            vec![selection("project", "26-b"), selection("project", "26-a")],
        )
        .unwrap();
        assert!(result.failed.is_empty());
        assert_eq!(
            result
                .deleted
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            ["26-a", "26-b"]
        );
        let a = fixture.root.join("project/cycle-a");
        let b = fixture.root.join("project/cycle-b");
        fixture.project(
            "cycle-a",
            "循环A",
            &format!("<filepath>{}</filepath>", text_path(&b.join("media.mp4"))),
        );
        fixture.project(
            "cycle-b",
            "循环B",
            &format!("<filepath>{}</filepath>", text_path(&a.join("media.mp4"))),
        );
        let cycle = delete_items(
            &fixture.root,
            vec![
                selection("project", "cycle-a"),
                selection("project", "cycle-b"),
            ],
        )
        .unwrap();
        assert!(cycle.deleted.is_empty());
        assert_eq!(cycle.failed.len(), 2);
        assert!(a.exists() && b.exists());
    }

    #[test]
    fn deletion_failure_preserves_dependencies_and_never_counts_failed_item_bytes() {
        let fixture = Fixture::new();
        let cache = fixture.cache("26", Some("assets-online"));
        let b = fixture.project(
            "26-b",
            "B",
            &format!(
                "<filepath>{}</filepath>",
                text_path(&cache.join("assets/bottom.mp4"))
            ),
        );
        fixture.project(
            "26-a",
            "A",
            &format!("<filepath>{}</filepath>", text_path(&b.join("media.mp4"))),
        );
        let mut attempts = Vec::new();
        let result = delete_with(
            &fixture.root,
            vec![
                selection("project", "26-a"),
                selection("project", "26-b"),
                selection("template", "26"),
            ],
            |scan, key| {
                attempts.push(key.id.clone());
                if key.id == "26-a" {
                    Err("模拟操作系统拒绝删除".into())
                } else {
                    remove_exact(scan, key)
                }
            },
        )
        .unwrap();
        assert_eq!(attempts, ["26-a"]);
        assert!(result.deleted.is_empty());
        assert_eq!(result.failed.len(), 3);
        assert_eq!(result.deleted_bytes, 0);
        assert!(b.exists() && cache.exists());
    }

    #[test]
    fn protects_custom_and_relative_references_without_listing_custom_for_cleanup() {
        let fixture = Fixture::new();
        let cache = fixture.cache("26", Some("assets-online"));
        let project = fixture.project("26-1", "被我的模板引用", "");
        let custom = fixture.root.join("custom/project/mine");
        fs::create_dir_all(&custom).unwrap();
        fs::write(custom.join("projectFile.xml"),format!(r#"<project><asset backup="{}"/><filepath>../../../template/26/assets/bottom.mp4</filepath></project>"#,attr_path(&project.join("media.mp4")))).unwrap();
        let snapshot = list_items(&fixture.root).unwrap();
        assert!(snapshot.projects[0].blocked_reason.is_some());
        assert!(snapshot.templates[0].blocked_reason.is_some());
        let result = delete_items(
            &fixture.root,
            vec![
                selection("project", "26-1"),
                selection("template", "26"),
                selection("custom", "mine"),
            ],
        )
        .unwrap();
        assert!(result.deleted.is_empty());
        assert_eq!(result.failed.len(), 3);
        assert!(project.exists() && cache.exists() && custom.exists());
    }

    #[test]
    fn malformed_xml_blocks_other_items_but_missing_optional_files_do_not() {
        let fixture = Fixture::new();
        let cache = fixture.cache("26", Some("assets-online"));
        let bad = fixture.project("26-bad", "坏工程", "");
        fs::write(bad.join("projectFile.xml"), b"<project><asset>").unwrap();
        let good = fixture.project("26-good", "普通工程", "");
        let snapshot = list_items(&fixture.root).unwrap();
        assert!(!snapshot.warnings.is_empty());
        assert!(snapshot.templates[0].blocked_reason.is_some());
        let result = delete_items(&fixture.root, vec![selection("template", "26")]).unwrap();
        assert_eq!(result.failed.len(), 1);
        assert!(cache.exists());
        assert_eq!(
            delete_items(&fixture.root, vec![selection("project", "26-bad")])
                .unwrap()
                .deleted
                .len(),
            1
        );
        let normal = list_items(&fixture.root).unwrap();
        assert!(normal
            .projects
            .iter()
            .find(|item| item.id == "26-good")
            .unwrap()
            .blocked_reason
            .is_none());
        assert_eq!(
            delete_items(&fixture.root, vec![selection("template", "26")])
                .unwrap()
                .deleted
                .len(),
            1
        );
        assert!(good.exists());
    }

    #[test]
    fn rejects_traversal_absolute_paths_roots_unknown_ids_and_custom_kinds() {
        let fixture = Fixture::new();
        let project = fixture.project("26-1", "安全工程", "");
        let keys = vec![
            selection("project", ""),
            selection("project", ".."),
            selection("project", "../26-1"),
            selection("project", "/"),
            selection("project", "/tmp"),
            selection("project", "26-1/.."),
            selection("project", "unknown"),
            selection("custom", "26-1"),
        ];
        let result = delete_items(&fixture.root, keys).unwrap();
        assert_eq!(result.failed.len(), 8);
        assert!(result.deleted.is_empty());
        assert!(project.exists());
    }

    #[test]
    fn recognizes_dependency_xml_names_with_different_filesystem_casing() {
        let fixture = Fixture::new();
        let cache = fixture.cache("26", Some("assets-online"));
        let project = fixture.project("26-1", "Mixed case", "");
        fs::rename(project.join("template.xml"), project.join("TEMPLATE.XML")).unwrap();
        fs::write(
            project.join("PROJECTFILE.XML"),
            format!(
                "<project><filepath>{}</filepath></project>",
                text_path(&cache.join("assets/bottom.mp4"))
            ),
        )
        .unwrap();
        let snapshot = list_items(&fixture.root).unwrap();
        assert_eq!(snapshot.projects[0].name, "Mixed case");
        assert_eq!(snapshot.templates[0].referenced_by[0].id, "26-1");
        assert!(
            delete_items(&fixture.root, vec![selection("template", "26")])
                .unwrap()
                .deleted
                .is_empty()
        );
    }

    #[test]
    fn keeps_success_statistics_when_later_inventory_fails() {
        let fixture = Fixture::new();
        fixture.project("26-a", "A", "");
        fixture.project("26-b", "B", "");
        let result = delete_with(
            &fixture.root,
            vec![selection("project", "26-a"), selection("project", "26-b")],
            |scan, key| {
                let bytes = remove_exact(scan, key)?;
                fs::rename(
                    fixture.root.join("project"),
                    fixture.root.join("project-moved-for-test"),
                )
                .unwrap();
                Ok(bytes)
            },
        )
        .unwrap();
        assert_eq!(result.deleted.len(), 1);
        assert_eq!(result.failed.len(), 1);
        assert!(result.deleted_bytes > 0);
        assert!(!result.snapshot.warnings.is_empty());
        assert!(!result
            .snapshot
            .projects
            .iter()
            .any(|item| item.id == "26-a"));
    }

    #[test]
    fn partial_delete_failure_never_releases_dependency_guards_for_later_items() {
        let fixture = Fixture::new();
        let cache = fixture.cache("26", Some("assets-online"));
        let project = fixture.project(
            "26-1",
            "Partially removed project",
            &format!(
                "<filepath>{}</filepath>",
                text_path(&cache.join("assets/bottom.mp4"))
            ),
        );
        let mut attempts = Vec::new();
        let result = delete_with(
            &fixture.root,
            vec![selection("project", "26-1"), selection("template", "26")],
            |_, key| {
                attempts.push(key.id.clone());
                fs::remove_file(project.join("template.xml")).unwrap();
                Err("模拟锁文件导致部分删除失败".into())
            },
        )
        .unwrap();
        assert_eq!(attempts, ["26-1"]);
        assert!(result.deleted.is_empty());
        assert_eq!(result.deleted_bytes, 0);
        assert_eq!(result.failed.len(), 2);
        assert!(cache.exists());
        assert!(!result.snapshot.warnings.is_empty());
    }

    #[test]
    fn actual_available_space_delta_is_signed_and_serializes_without_overflow() {
        assert_eq!(available_delta(90, 100), -10);
        assert_eq!(available_delta(100, 90), 10);
        assert_eq!(available_delta(u64::MAX, 0), i64::MAX);
        assert_eq!(available_delta(0, u64::MAX), i64::MIN);
        assert_eq!(serde_json::to_value(available_delta(90, 100)).unwrap(), -10);
    }

    #[test]
    fn unfinished_delete_intent_preserves_dependencies_across_calls_and_allows_owner_retry() {
        let fixture = Fixture::new();
        let cache = fixture.cache("26", Some("assets-online"));
        let project = fixture.project(
            "26-1",
            "Failed owner",
            &format!(
                "<filepath>{}</filepath>",
                text_path(&cache.join("assets/bottom.mp4"))
            ),
        );
        delete_with(&fixture.root, vec![selection("project", "26-1")], |_, _| {
            fs::remove_file(project.join("template.xml")).unwrap();
            Err("locked remaining file".into())
        })
        .unwrap();
        let persisted = serde_json::from_slice::<serde_json::Value>(
            &fs::read(fixture.root.join(INTENT_NAME)).unwrap(),
        )
        .unwrap();
        assert_eq!(persisted, serde_json::json!({"kind":"project","id":"26-1"}));
        let snapshot = list_items(&fixture.root).unwrap();
        assert!(snapshot.templates[0].blocked_reason.is_some());
        assert!(snapshot.projects[0].blocked_reason.is_none());
        assert!(
            delete_items(&fixture.root, vec![selection("template", "26")])
                .unwrap()
                .deleted
                .is_empty()
        );
        let retried = delete_items(
            &fixture.root,
            vec![selection("project", "26-1"), selection("template", "26")],
        )
        .unwrap();
        assert_eq!(retried.deleted.len(), 2);
        assert!(retried.failed.is_empty());
        assert!(!fixture.root.join(INTENT_NAME).exists());
        assert!(!cache.exists());
    }

    #[test]
    fn partially_deleted_template_without_manifest_or_xml_remains_a_safe_retry_candidate() {
        let fixture = Fixture::new();
        let cache = fixture.cache("26", Some("assets-online"));
        fixture.project("26-1", "Other project", "");
        delete_with(&fixture.root, vec![selection("template", "26")], |_, _| {
            fs::remove_file(cache.join("template.xml")).unwrap();
            fs::remove_file(cache.join("cache-manifest.json")).unwrap();
            Err("locked media".into())
        })
        .unwrap();
        let snapshot = list_items(&fixture.root).unwrap();
        assert_eq!(snapshot.templates.len(), 1);
        assert!(snapshot.templates[0].blocked_reason.is_none());
        assert!(snapshot.projects[0].blocked_reason.is_some());
        let retried = delete_items(&fixture.root, vec![selection("template", "26")]).unwrap();
        assert_eq!(retried.deleted.len(), 1);
        assert!(retried.failed.is_empty());
        assert!(list_items(&fixture.root).unwrap().projects[0]
            .blocked_reason
            .is_none());
    }

    #[test]
    fn invalid_intents_block_all_cleanup_and_stale_completed_intents_do_not() {
        let fixture = Fixture::new();
        fixture.cache("26", Some("assets-online"));
        fixture.project("26-1", "Project", "");
        fs::write(fixture.root.join(INTENT_NAME), b"invalid-json").unwrap();
        let snapshot = list_items(&fixture.root).unwrap();
        assert!(snapshot.templates[0].blocked_reason.is_some());
        assert!(snapshot.projects[0].blocked_reason.is_some());
        assert!(!snapshot.warnings.is_empty());
        assert!(
            delete_items(&fixture.root, vec![selection("project", "26-1")])
                .unwrap()
                .deleted
                .is_empty()
        );
        fs::write(
            fixture.root.join(INTENT_NAME),
            br#"{"kind":"project","id":"already-gone"}"#,
        )
        .unwrap();
        let snapshot = list_items(&fixture.root).unwrap();
        assert!(snapshot.projects[0].blocked_reason.is_none());
        assert!(snapshot.templates[0].blocked_reason.is_none());
        assert_eq!(
            delete_items(&fixture.root, vec![selection("project", "26-1")])
                .unwrap()
                .deleted
                .len(),
            1
        );
        assert!(!fixture.root.join(INTENT_NAME).exists());
    }

    #[test]
    fn failed_intent_temp_creation_does_not_remove_a_preexisting_file() {
        let fixture = Fixture::new();
        fixture.project("26-1", "Project", "");
        let _guard = CLEANUP_LOCK.lock().unwrap();
        let temp = fixture.root.join(format!(
            ".storage-cleanup-intent-{}-{}.tmp",
            std::process::id(),
            NEXT_INTENT.load(Ordering::SeqCst)
        ));
        fs::write(&temp, b"preexisting-file-must-not-be-removed").unwrap();
        assert!(write_intent(&fixture.root, &selection("project", "26-1")).is_err());
        assert_eq!(
            fs::read(temp).unwrap(),
            b"preexisting-file-must-not-be-removed"
        );
        assert!(fixture.root.join("project/26-1").is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_top_level_links_and_never_deletes_through_nested_links() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let project = fixture.project("26-safe", "有外部软链接", "");
        let external = fixture.base.join("outside");
        fs::create_dir(&external).unwrap();
        fs::write(external.join("keep.txt"), b"must-not-delete").unwrap();
        symlink(&external, project.join("external-media")).unwrap();
        let result = delete_items(&fixture.root, vec![selection("project", "26-safe")]).unwrap();
        assert_eq!(result.deleted.len(), 1);
        assert_eq!(
            fs::read(external.join("keep.txt")).unwrap(),
            b"must-not-delete"
        );
        fixture.project("26-other", "正常工程", "");
        symlink(&external, fixture.root.join("project/26-link")).unwrap();
        let result = delete_items(
            &fixture.root,
            vec![
                selection("project", "26-link"),
                selection("project", "26-other"),
            ],
        )
        .unwrap();
        assert!(result.deleted.is_empty());
        assert_eq!(result.failed.len(), 2);
        assert!(external.join("keep.txt").exists());
    }

    #[cfg(unix)]
    #[test]
    fn checks_actual_volume_when_template_root_is_redirected() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let actual = fixture.base.join("actual-cache-volume");
        fs::create_dir(&actual).unwrap();
        fs::remove_dir(fixture.root.join("template")).unwrap();
        symlink(&actual, fixture.root.join("template")).unwrap();
        assert_eq!(
            PathBuf::from(
                check_space(&fixture.root.join("template"))
                    .unwrap()
                    .storage_path
            ),
            fs::canonicalize(actual).unwrap()
        );
    }

    #[cfg(unix)]
    #[test]
    fn custom_directory_links_are_unknown_dependency_sources_without_following_them() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        fixture.cache("26", Some("assets-online"));
        let outside = fixture.base.join("external-custom-data");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("template.xml"), b"must-not-read-or-delete").unwrap();
        fs::create_dir_all(fixture.root.join("custom/project")).unwrap();
        symlink(
            &outside,
            fixture.root.join("custom/project/linked-template"),
        )
        .unwrap();
        let snapshot = list_items(&fixture.root).unwrap();
        assert!(snapshot.templates[0].blocked_reason.is_some());
        assert!(
            delete_items(&fixture.root, vec![selection("template", "26")])
                .unwrap()
                .deleted
                .is_empty()
        );
        assert_eq!(
            fs::read(outside.join("template.xml")).unwrap(),
            b"must-not-read-or-delete"
        );
    }

    #[cfg(unix)]
    #[test]
    fn refuses_cleanup_if_either_cleanup_root_redirects_outside_aicut() {
        use std::os::unix::fs::symlink;
        for kind in ["project", "template"] {
            let fixture = Fixture::new();
            let outside = fixture.base.join("outside-data");
            fs::create_dir_all(outside.join("important-folder")).unwrap();
            let sentinel = outside.join("important-folder/template.xml");
            fs::write(&sentinel, b"<template name=\"must keep\"/>").unwrap();
            fs::remove_dir(fixture.root.join(kind)).unwrap();
            symlink(&outside, fixture.root.join(kind)).unwrap();
            assert!(list_items(&fixture.root).is_err());
            assert!(
                delete_items(&fixture.root, vec![selection(kind, "important-folder")]).is_err()
            );
            assert_eq!(
                fs::read(&sentinel).unwrap(),
                b"<template name=\"must keep\"/>"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn refuses_cleanup_when_aicut_root_itself_is_an_external_link() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        fixture.project("26-1", "Keep project", "");
        let outside = fixture.base.join("external-app-data");
        fs::rename(&fixture.root, &outside).unwrap();
        symlink(&outside, &fixture.root).unwrap();
        assert!(list_items(&fixture.root).is_err());
        assert!(delete_items(&fixture.root, vec![selection("project", "26-1")]).is_err());
        assert!(outside.join("project/26-1/template.xml").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn intent_file_links_cannot_overwrite_external_data_or_allow_cleanup() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        fixture.project("26-1", "Project", "");
        let external = fixture.base.join("external-intent.json");
        fs::write(&external, b"external-data-must-not-change").unwrap();
        symlink(&external, fixture.root.join(INTENT_NAME)).unwrap();
        let snapshot = list_items(&fixture.root).unwrap();
        assert!(snapshot.projects[0].blocked_reason.is_some());
        assert!(
            delete_items(&fixture.root, vec![selection("project", "26-1")])
                .unwrap()
                .deleted
                .is_empty()
        );
        assert_eq!(
            fs::read(external).unwrap(),
            b"external-data-must-not-change"
        );
    }
}
