//! Audio tracks and generated interview media in a validated project copy of template.xml.
use super::{escape_xml_text, path_to_xml_filepath, replace_or_insert_xml_attribute};
use quick_xml::{events::Event, Reader};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    ops::Range,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};

// Shared with the other project-template writers. Never hold this during a download.
pub(super) static TEMPLATE_LOCK: Mutex<()> = Mutex::new(());
static DOWNLOAD_LOCK: Mutex<()> = Mutex::new(());
static TEMP_ID: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct AudioPatch {
    background_volume: Option<u8>,
    recording_volume: Option<u8>,
    clips: Option<Vec<RecordingClip>>,
    #[serde(default)]
    clip_updates: Vec<ClipUpdate>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordingClip {
    start_time_ms: u64,
    end_time_ms: u64,
    volume: u8,
    filepath: String,
    option_id: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClipUpdate {
    index: usize,
    start_time_ms: u64,
    end_time_ms: u64,
    volume: Option<u8>,
    filepath: Option<String>,
    option_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct InterviewMediaPatch {
    media_asset_id: String,
    updates: Vec<InterviewMediaUpdate>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InterviewMediaUpdate {
    segment_index: usize,
    sub_segment_index: usize,
    asset_id: String,
    start: u64,
    end: u64,
    voice_only: bool,
    media_url: String,
}

#[derive(Clone, Debug)]
struct Element {
    name: String,
    range: Range<usize>,
    inner: Range<usize>,
    attrs: HashMap<String, String>,
    children: Vec<Element>,
}

impl Element {
    fn child(&self, name: &str) -> Option<&Element> {
        self.children.iter().find(|node| node.name == name)
    }
    fn attr(&self, name: &str) -> &str {
        self.attrs.get(name).map(String::as_str).unwrap_or("")
    }
}

// Record byte spans so unrelated XML (including comments and video settings) is unchanged.
fn parse(xml: &str) -> Result<Element, String> {
    let mut reader = Reader::from_str(xml);
    let mut stack: Vec<Element> = Vec::new();
    let mut root = None;
    loop {
        let start = reader.buffer_position() as usize;
        let event = reader
            .read_event()
            .map_err(|error| format!("工程 XML 无效: {error}"))?;
        let end = reader.buffer_position() as usize;
        match event {
            Event::Start(ref tag) | Event::Empty(ref tag) => {
                let attrs = tag
                    .attributes()
                    .map(|attr| {
                        let attr = attr.map_err(|error| error.to_string())?;
                        Ok((
                            String::from_utf8_lossy(attr.key.as_ref()).into_owned(),
                            attr.decode_and_unescape_value(reader.decoder())
                                .map_err(|error| error.to_string())?
                                .into_owned(),
                        ))
                    })
                    .collect::<Result<HashMap<_, _>, String>>()?;
                let node = Element {
                    name: String::from_utf8_lossy(tag.name().as_ref()).into_owned(),
                    range: start..end,
                    inner: end..end,
                    attrs,
                    children: Vec::new(),
                };
                if matches!(event, Event::Start(_)) {
                    stack.push(node);
                } else if let Some(parent) = stack.last_mut() {
                    parent.children.push(node);
                } else if root.replace(node).is_some() {
                    return Err("工程 XML 存在多个根节点".into());
                }
            }
            Event::End(_) => {
                let mut node = stack.pop().ok_or("工程 XML 标签不匹配")?;
                node.inner.end = start;
                node.range.end = end;
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(node);
                } else if root.replace(node).is_some() {
                    return Err("工程 XML 存在多个根节点".into());
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if !stack.is_empty() {
        return Err("工程 XML 标签未闭合".into());
    }
    let mut root = root.ok_or("工程 XML 为空")?;
    if root.name == "xmeml" {
        root = root
            .children
            .into_iter()
            .find(|node| node.name == "template")
            .ok_or("工程缺少 template 节点")?;
    }
    if root.name != "template" {
        return Err("工程缺少 template 根节点".into());
    }
    Ok(root)
}

fn replace_ranges(xml: &str, mut edits: Vec<(Range<usize>, String)>) -> String {
    // At the same offset, replace the existing element before inserting a new sibling.
    edits.sort_by_key(|(range, _)| (range.start, range.end));
    let mut output = xml.to_string();
    for (range, value) in edits.into_iter().rev() {
        output.replace_range(range, &value);
    }
    output
}

fn with_attrs(xml: &str, node: &Element, attrs: &[(&str, String)]) -> String {
    let tag_end = node.inner.start;
    let mut tag = xml[node.range.start..tag_end].to_string();
    for (name, value) in attrs {
        tag = replace_or_insert_xml_attribute(&tag, name, value);
    }
    format!("{tag}{}", &xml[tag_end..node.range.end])
}

fn replace_children(xml: &str, node: &Element, child_name: &str, replacement: &str) -> String {
    if xml[node.range.clone()].trim_end().ends_with("/>") {
        let tag = xml[node.range.clone()].trim_end().trim_end_matches("/>");
        return format!("{tag}>{replacement}</{}>", node.name);
    }
    let mut first = true;
    let mut edits = Vec::new();
    for child in node
        .children
        .iter()
        .filter(|child| child.name == child_name)
    {
        edits.push((
            child.range.clone(),
            if first {
                replacement.to_string()
            } else {
                String::new()
            },
        ));
        first = false;
    }
    if first {
        edits.push((node.inner.start..node.inner.start, replacement.to_string()));
    }
    let local_edits = edits
        .into_iter()
        .map(|(r, v)| (r.start - node.range.start..r.end - node.range.start, v))
        .collect();
    replace_ranges(&xml[node.range.clone()], local_edits)
}

fn volume(value: u8) -> Result<String, String> {
    if value > 100 {
        return Err("音量必须在 0 到 100 之间".into());
    }
    Ok(value.to_string())
}

fn write_clip(clip: &RecordingClip) -> Result<String, String> {
    if clip.end_time_ms <= clip.start_time_ms || clip.filepath.trim().is_empty() {
        return Err("旁白片段时间或音频地址无效".into());
    }
    let option = clip
        .option_id
        .as_ref()
        .map(|id| format!(" data-audio-option=\"{}\"", super::escape_xml_attribute(id)))
        .unwrap_or_default();
    Ok(format!("<clip starttime=\"{}\" endtime=\"{}\" volumn=\"{}\"{option}><filepath>{}</filepath></clip>\n", clip.start_time_ms, clip.end_time_ms, volume(clip.volume)?, escape_xml_text(clip.filepath.trim())))
}

pub(super) fn patch_xml(xml: &str, patch: &AudioPatch) -> Result<String, String> {
    let root = parse(xml)?;
    let tracks = root.child("tracks");
    let mut edits = Vec::new();
    if let Some(v) = patch.background_volume {
        let bg = tracks
            .and_then(|tracks| {
                tracks
                    .children
                    .iter()
                    .find(|node| node.name == "track" && node.attr("id") == "audio-bg")
            })
            .ok_or("当前工程没有背景音频轨道")?;
        edits.push((
            bg.range.clone(),
            with_attrs(xml, bg, &[("volumn", volume(v)?)]),
        ));
    }
    if patch.recording_volume.is_some() || patch.clips.is_some() || !patch.clip_updates.is_empty() {
        let recording = tracks.and_then(|tracks| {
            tracks
                .children
                .iter()
                .find(|node| node.name == "track" && node.attr("id") == "recording")
        });
        let default = "<track id=\"recording\" z-index=\"4\" volumn=\"100\"><ducking depth=\"0.5\" mode=\"1\" /></track>";
        let track_xml = recording
            .map(|node| &xml[node.range.clone()])
            .unwrap_or(default);
        let wrapper = format!("<template>{track_xml}</template>");
        let track_root = parse(&wrapper)?;
        let track = track_root.child("track").unwrap();
        let mut updated = if let Some(clips) = &patch.clips {
            let clips_xml = clips
                .iter()
                .map(write_clip)
                .collect::<Result<Vec<_>, _>>()?
                .join("");
            replace_children(&wrapper, track, "clip", &clips_xml)
        } else {
            let clips: Vec<_> = track
                .children
                .iter()
                .filter(|node| node.name == "clip")
                .collect();
            let mut clip_edits = Vec::new();
            for update in &patch.clip_updates {
                let clip = clips
                    .get(update.index)
                    .ok_or("旁白片段不存在，请重新加载工程")?;
                if clip.attr("starttime").parse::<u64>().ok() != Some(update.start_time_ms)
                    || clip.attr("endtime").parse::<u64>().ok() != Some(update.end_time_ms)
                {
                    return Err("旁白片段时间已变化，请重新加载工程".into());
                }
                let mut clip_xml = if let Some(filepath) = &update.filepath {
                    if filepath.trim().is_empty() {
                        return Err("旁白音频地址不能为空".into());
                    }
                    replace_children(
                        &wrapper,
                        clip,
                        "filepath",
                        &format!("<filepath>{}</filepath>", escape_xml_text(filepath)),
                    )
                } else {
                    wrapper[clip.range.clone()].to_string()
                };
                let inner_wrapper = format!("<template>{clip_xml}</template>");
                let clip_root = parse(&inner_wrapper)?;
                let mut attrs = Vec::new();
                if let Some(v) = update.volume {
                    attrs.push(("volumn", volume(v)?));
                }
                if let Some(id) = &update.option_id {
                    attrs.push(("data-audio-option", id.clone()));
                }
                clip_xml = with_attrs(&inner_wrapper, clip_root.child("clip").unwrap(), &attrs);
                clip_edits.push((
                    clip.range.start - track.range.start..clip.range.end - track.range.start,
                    clip_xml,
                ));
            }
            replace_ranges(track_xml, clip_edits)
        };
        let wrapper = format!("<template>{updated}</template>");
        let track_root = parse(&wrapper)?;
        let mut attrs = vec![("z-index", "4".to_string())];
        if let Some(v) = patch.recording_volume {
            attrs.push(("volumn", volume(v)?));
        }
        updated = with_attrs(&wrapper, track_root.child("track").unwrap(), &attrs);
        let wrapper = format!("<template>{updated}</template>");
        let track_root = parse(&wrapper)?;
        let track = track_root.child("track").unwrap();
        if track.child("ducking").is_none() {
            updated = replace_children(
                &wrapper,
                track,
                "ducking",
                "<ducking depth=\"0.5\" mode=\"1\" />",
            );
        }
        if let Some(track) = recording {
            edits.push((track.range.clone(), updated));
        } else if let Some(tracks) = tracks {
            if xml[tracks.range.clone()].trim_end().ends_with("/>") {
                edits.push((
                    tracks.range.clone(),
                    replace_children(xml, tracks, "__new_track__", &updated),
                ));
            } else {
                edits.push((tracks.inner.start..tracks.inner.start, updated));
            }
        } else {
            edits.push((
                root.inner.end..root.inner.end,
                format!("<tracks>{updated}</tracks>"),
            ));
        }
    }
    Ok(replace_ranges(xml, edits))
}

pub(super) fn project_template(project_root: &Path, project_dir: &Path) -> Result<PathBuf, String> {
    let root = fs::canonicalize(project_root).map_err(|error| error.to_string())?;
    let dir = fs::canonicalize(project_dir).map_err(|error| error.to_string())?;
    if dir == root || !dir.starts_with(&root) {
        return Err("项目目录无效".into());
    }
    let template = fs::canonicalize(dir.join("template.xml")).map_err(|error| error.to_string())?;
    if template.parent() != Some(dir.as_path()) || !template.is_file() {
        return Err("工程模板路径无效".into());
    }
    Ok(template)
}

pub(super) fn save_patch(
    project_root: &Path,
    project_dir: &Path,
    patch: &AudioPatch,
) -> Result<String, String> {
    let _guard = TEMPLATE_LOCK.lock().map_err(|error| error.to_string())?;
    let path = project_template(project_root, project_dir)?;
    let xml = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    let updated = patch_xml(&xml, patch)?;
    if updated != xml {
        fs::write(path, &updated).map_err(|error| format!("保存工程音频设置失败: {error}"))?;
    }
    Ok(updated)
}

fn special_media_assets(root: &Element) -> Vec<&Element> {
    root.children
        .iter()
        .flat_map(|node| {
            if node.name == "media-assets" {
                node.children.iter().collect::<Vec<_>>()
            } else {
                vec![node]
            }
        })
        .filter(|node| {
            node.name == "media-asset" && node.attr("special").trim().eq_ignore_ascii_case("true")
        })
        .collect()
}

fn patch_interview_xml(xml: &str, patch: &InterviewMediaPatch) -> Result<String, String> {
    let root = parse(xml)?;
    let groups: Vec<_> = special_media_assets(&root)
        .into_iter()
        .filter(|node| node.attr("id") == patch.media_asset_id)
        .collect();
    if groups.len() != 1 {
        return Err("当前工程未找到唯一的 special 采访分类".into());
    }
    let group = groups[0];
    let segments: Vec<_> = group
        .children
        .iter()
        .filter(|node| node.name == "segments")
        .collect();
    let expected = segments
        .iter()
        .map(|segment| {
            segment
                .children
                .iter()
                .filter(|node| node.name == "subSegments")
                .count()
        })
        .sum::<usize>();
    if expected == 0 || patch.updates.len() != expected {
        return Err("采访结果子片段数量与工程模板不一致".into());
    }
    let recording = root.child("tracks").and_then(|tracks| {
        tracks
            .children
            .iter()
            .find(|node| node.name == "track" && node.attr("id") == "recording")
    });
    let mut seen = HashSet::new();
    let mut targets = HashSet::new();
    let mut edits = Vec::new();
    for update in &patch.updates {
        if !seen.insert((update.segment_index, update.sub_segment_index)) {
            return Err("采访结果包含重复子片段".into());
        }
        let sub = segments
            .get(update.segment_index)
            .and_then(|segment| {
                segment
                    .children
                    .iter()
                    .filter(|node| node.name == "subSegments")
                    .nth(update.sub_segment_index)
            })
            .ok_or("采访子片段已变化，请重新导入")?;
        let voice_only = sub.attr("voiceOnly").trim().eq_ignore_ascii_case("true");
        if update.asset_id.is_empty()
            || sub.attr("asset-id") != update.asset_id
            || sub.attr("start").parse::<u64>().ok() != Some(update.start)
            || sub.attr("end").parse::<u64>().ok() != Some(update.end)
            || update.end <= update.start
            || voice_only != update.voice_only
        {
            return Err("采访子片段的 ID、时间或类型已变化，请重新导入".into());
        }
        let url = reqwest::Url::parse(update.media_url.trim()).map_err(|_| "采访媒体地址无效")?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err("采访媒体仅支持 HTTP(S) 地址".into());
        }
        let candidates: Vec<_> = if voice_only {
            recording
                .into_iter()
                .flat_map(|track| &track.children)
                .filter(|node| node.name == "clip" && node.attr("id") == update.asset_id)
                .collect()
        } else {
            group
                .child("default-asset")
                .into_iter()
                .flat_map(|node| &node.children)
                .filter(|node| node.name == "asset" && node.attr("id") == update.asset_id)
                .collect()
        };
        if candidates.len() != 1 || !targets.insert((voice_only, update.asset_id.as_str())) {
            return Err("采访 asset-id 没有唯一对应的录音 clip 或当前分类视频 asset".into());
        }
        let target = candidates[0];
        let updated = if voice_only {
            replace_children(
                xml,
                target,
                "filepath",
                &format!(
                    "<filepath>{}</filepath>",
                    escape_xml_text(update.media_url.trim())
                ),
            )
        } else {
            with_attrs(
                xml,
                target,
                &[("filepath", update.media_url.trim().to_string())],
            )
        };
        edits.push((target.range.clone(), updated));
    }
    Ok(replace_ranges(xml, edits))
}

pub(super) fn save_interview_result(
    project_root: &Path,
    project_dir: &Path,
    patch: &InterviewMediaPatch,
) -> Result<String, String> {
    let _guard = TEMPLATE_LOCK.lock().map_err(|error| error.to_string())?;
    let path = project_template(project_root, project_dir)?;
    let xml = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    let updated = patch_interview_xml(&xml, patch)?;
    save_media_xml(&path, &xml, &updated)?;
    Ok(updated)
}

// The composer also reads projectFile.xml asset overrides. Never regenerate it:
// only update generated video paths, preserving offsets and edited properties.
fn save_media_xml(path: &Path, previous: &str, updated: &str) -> Result<(), String> {
    let dir = path.parent().ok_or("工程目录无效")?;
    let videos = interview_video_assets(updated)?;
    let videos: Vec<_> = videos
        .into_iter()
        .filter(|(_, filepath)| !filepath.is_empty())
        .collect();
    let mut project_change = None;
    if !videos.is_empty() {
        let project_path =
            fs::canonicalize(dir.join("projectFile.xml")).map_err(|error| error.to_string())?;
        if project_path.parent() != Some(dir) || !project_path.is_file() {
            return Err("工程 projectFile.xml 路径无效".into());
        }
        let original = fs::read_to_string(&project_path).map_err(|error| error.to_string())?;
        let mut project = original.clone();
        for (asset, filepath) in videos {
            project = super::update_project_asset_filepath(&project, asset.attr("id"), &filepath)?;
        }
        if project != original {
            fs::write(&project_path, &project)
                .map_err(|error| format!("保存工程视频映射失败: {error}"))?;
            project_change = Some((project_path, original));
        }
    }
    if updated != previous {
        if let Err(error) = fs::write(path, updated) {
            if let Some((project_path, original)) = project_change {
                fs::write(project_path, original).map_err(|rollback| {
                    format!("保存模板失败: {error}；恢复工程映射失败: {rollback}")
                })?;
            }
            return Err(format!("保存工程媒体地址失败: {error}"));
        }
    }
    Ok(())
}

fn interview_video_assets(xml: &str) -> Result<Vec<(Element, String)>, String> {
    let root = parse(xml)?;
    Ok(special_media_assets(&root)
        .into_iter()
        .filter_map(|group| group.child("default-asset"))
        .flat_map(|node| &node.children)
        .filter(|asset| asset.name == "asset")
        .map(|asset| (asset.clone(), asset.attr("filepath").trim().to_string()))
        .collect())
}

fn audio_filepaths(xml: &str) -> Result<Vec<(Range<usize>, String)>, String> {
    let root = parse(xml)?;
    let mut paths = Vec::new();
    if let Some(tracks) = root.child("tracks") {
        for track in &tracks.children {
            if track.name != "track" {
                continue;
            }
            let nodes: Vec<_> = match track.attr("id") {
                "audio-bg" => track.child("filepath").into_iter().collect(),
                "recording" => track
                    .children
                    .iter()
                    .filter(|node| node.name == "clip")
                    .filter_map(|clip| clip.child("filepath"))
                    .collect(),
                _ => continue,
            };
            for node in nodes {
                let text = &xml[node.inner.clone()];
                let value = if let Some(cdata) = text
                    .trim()
                    .strip_prefix("<![CDATA[")
                    .and_then(|text| text.strip_suffix("]]>"))
                {
                    cdata.to_string()
                } else {
                    quick_xml::escape::unescape(text)
                        .map_err(|error| error.to_string())?
                        .trim()
                        .to_string()
                };
                paths.push((node.range.clone(), value));
            }
        }
    }
    Ok(paths)
}

fn download_media(
    client: &reqwest::blocking::Client,
    media: &Path,
    url: &str,
    video: bool,
) -> Result<PathBuf, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "媒体下载地址无效")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("媒体下载仅支持 HTTP(S)".into());
    }
    let extension = Path::new(parsed.path())
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or(if video { "mp4" } else { "mp3" })
        .to_ascii_lowercase();
    let extension = if [
        "mp3", "m4a", "aac", "wav", "ogg", "flac", "opus", "mp4", "webm", "mov", "m4v",
    ]
    .contains(&extension.as_str())
    {
        extension.as_str()
    } else {
        if video {
            "mp4"
        } else {
            "mp3"
        }
    };
    let kind = if video { "interview-video" } else { "audio" };
    let filename = format!("{kind}-{:x}.{extension}", Sha256::digest(url.as_bytes()));
    let target = media.join(filename);
    if let Ok(metadata) = fs::symlink_metadata(&target) {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err("媒体缓存路径无效".into());
        }
        if metadata.len() > 0 {
            return Ok(target);
        }
    }
    let response = client
        .get(url)
        .send()
        .and_then(|response| response.error_for_status())
        .map_err(|error| format!("下载工程媒体失败: {}", error.without_url()))?;
    let max_size: u64 = if video {
        2 * 1024 * 1024 * 1024
    } else {
        256 * 1024 * 1024
    };
    let expected_length = response.content_length();
    if response
        .content_length()
        .is_some_and(|length| length > max_size)
    {
        return Err("媒体文件超过允许大小（音频 256 MB，视频 2 GB）".into());
    }
    if response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.contains("text/html") || value.contains("application/json"))
    {
        return Err("媒体下载返回了错误页面".into());
    }
    let temp = media.join(format!(
        ".media-{}-{}.part",
        std::process::id(),
        TEMP_ID.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)
            .map_err(|error| error.to_string())?;
        let bytes = std::io::copy(&mut response.take(max_size + 1), &mut file)
            .map_err(|_| "媒体下载中断，请重试")?;
        if bytes == 0 || bytes > max_size || expected_length.is_some_and(|length| bytes != length) {
            return Err("媒体文件为空、下载不完整或超过允许大小".into());
        }
        file.sync_all().map_err(|error| error.to_string())?;
        fs::rename(&temp, &target).map_err(|error| error.to_string())?;
        Ok(target)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub(super) fn prepare(project_root: &Path, project_dir: &Path) -> Result<String, String> {
    prepare_media(project_root, project_dir, None, true)
}

pub(super) fn prepare_interview_video(
    project_root: &Path,
    project_dir: &Path,
    asset_id: &str,
) -> Result<String, String> {
    if asset_id.trim().is_empty() {
        return Err("采访视频 asset-id 不能为空".into());
    }
    prepare_media(project_root, project_dir, Some(asset_id), false)
}

fn prepare_media(
    project_root: &Path,
    project_dir: &Path,
    video_asset_id: Option<&str>,
    include_audio: bool,
) -> Result<String, String> {
    let _download_guard = DOWNLOAD_LOCK.lock().map_err(|error| error.to_string())?;
    let path = project_template(project_root, project_dir)?;
    let xml = {
        let _guard = TEMPLATE_LOCK.lock().map_err(|error| error.to_string())?;
        fs::read_to_string(&path).map_err(|error| error.to_string())?
    };
    let videos = interview_video_assets(&xml)?;
    if video_asset_id.is_some_and(|id| {
        videos
            .iter()
            .filter(|(asset, _)| asset.attr("id") == id)
            .count()
            != 1
    }) {
        return Err("当前工程未找到唯一的采访视频".into());
    }
    let mut online: HashMap<String, bool> = HashMap::new();
    if include_audio {
        for (_, url) in audio_filepaths(&xml)? {
            if url.starts_with("https://") || url.starts_with("http://") {
                online.insert(url, false);
            }
        }
    }
    for (asset, url) in videos {
        if video_asset_id.is_none_or(|id| asset.attr("id") == id)
            && (url.starts_with("https://") || url.starts_with("http://"))
        {
            online.insert(url, true);
        }
    }
    if online.is_empty() {
        return Ok(xml);
    }
    let dir = path.parent().unwrap();
    let media = dir.join("media");
    fs::create_dir_all(&media).map_err(|error| error.to_string())?;
    let media = fs::canonicalize(media).map_err(|error| error.to_string())?;
    if media.parent() != Some(dir) {
        return Err("工程 media 目录无效".into());
    }
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(1800))
        .build()
        .map_err(|error| error.to_string())?;
    let mut downloaded = HashMap::new();
    for (url, video) in online {
        downloaded.insert(
            url.clone(),
            path_to_xml_filepath(download_media(&client, &media, &url, video)?),
        );
    }
    // Re-read after I/O: keep any changes made while downloading, and only replace
    // URLs still selected. No changes to the downloaded/original template directory.
    let _guard = TEMPLATE_LOCK.lock().map_err(|error| error.to_string())?;
    project_template(project_root, dir)?;
    let latest = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    let mut edits: Vec<_> = if include_audio {
        audio_filepaths(&latest)?
    } else {
        Vec::new()
    }
    .into_iter()
    .filter_map(|(range, url)| {
        downloaded.get(&url).map(|local| {
            (
                range,
                format!("<filepath>{}</filepath>", escape_xml_text(local)),
            )
        })
    })
    .collect();
    for (asset, url) in interview_video_assets(&latest)? {
        if video_asset_id.is_none_or(|id| asset.attr("id") == id) {
            if let Some(local) = downloaded.get(&url) {
                edits.push((
                    asset.range.clone(),
                    with_attrs(&latest, &asset, &[("filepath", local.clone())]),
                ));
            }
        }
    }
    let updated = replace_ranges(&latest, edits);
    let is_online = |url: &str| url.starts_with("https://") || url.starts_with("http://");
    if (include_audio
        && audio_filepaths(&updated)?
            .iter()
            .any(|(_, url)| is_online(url)))
        || interview_video_assets(&updated)?
            .iter()
            .any(|(asset, url)| {
                video_asset_id.is_none_or(|id| asset.attr("id") == id) && is_online(url)
            })
    {
        return Err("下载期间工程媒体地址发生变化，请重试".into());
    }
    save_media_xml(&path, &latest, &updated)?;
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const XML: &str = r#"<?xml version="1.0"?><xmeml version="5"><template id="demo"><video><duration>177480</duration></video><tracks>
<!-- <track id="audio-bg"><filepath>not-real.mp3</filepath></track> -->
<track id="bg" z-index="0"><filepath>video.mp4</filepath></track>
<track id="audio-bg" z-index="3" volumn="80"><filepath>bg.mp3</filepath></track>
<track id="recording" z-index="8" volumn="70"><clip starttime="0" endtime="11000" volumn="60"><filepath>old.mp3</filepath></clip><ducking depth="0.3" mode="2" /></track>
</tracks><clips><clip><area><property><scale>0.8</scale></property></area></clip></clips></template></xmeml>"#;

    fn patch(value: serde_json::Value) -> AudioPatch {
        serde_json::from_value(value).unwrap()
    }

    const INTERVIEW_XML: &str = r#"<xmeml><template id="interview"><video><duration>10000</duration></video>
<tracks><track id="recording" z-index="4" volumn="75">
<clip id="audio-1" starttime="1000" endtime="2000" volumn="30"><narration>第一条旁白</narration><prompt>保留</prompt><filepath /></clip>
<clip id="audio-2" starttime="8000" endtime="10000" volumn="40"><filepath /></clip><ducking depth="0.2" mode="2" /></track></tracks>
<media-asset id="group"><default-asset><asset id="ordinary" filepath="ordinary.mp4" /></default-asset></media-asset>
<media-asset id="group" special="true"><segments duration="3000" offset="1000" prompt="问题一">
<subSegments asset-id="audio-1" start="0" end="1000" voiceOnly="true" />
<subSegments asset-id="video-1" start="1000" end="3000" voiceOnly="false" /></segments>
<segments duration="4000" offset="6000" prompt="问题二"><subSegments asset-id="video-2" start="0" end="2000" voiceOnly="false" />
<subSegments asset-id="audio-2" start="2000" end="4000" voiceOnly="true" /></segments>
<default-asset><asset id="video-1" filepath="" /><asset id="video-2" filepath="" /></default-asset></media-asset>
<clips id="clips"><clip id="c"><area id="a" asset-id="video-1"><property><scale>1</scale></property></area></clip></clips>
</template></xmeml>"#;

    fn interview_patch(origin: &str) -> InterviewMediaPatch {
        serde_json::from_value(serde_json::json!({ "mediaAssetId": "group", "updates": [
            {"segmentIndex":0,"subSegmentIndex":0,"assetId":"audio-1","start":0,"end":1000,"voiceOnly":true,"mediaUrl":format!("{origin}/a.wav?a=1&b=2")},
            {"segmentIndex":0,"subSegmentIndex":1,"assetId":"video-1","start":1000,"end":3000,"voiceOnly":false,"mediaUrl":format!("{origin}/v1.mp4?a=1&b=2")},
            {"segmentIndex":1,"subSegmentIndex":0,"assetId":"video-2","start":0,"end":2000,"voiceOnly":false,"mediaUrl":format!("{origin}/v2.mp4")},
            {"segmentIndex":1,"subSegmentIndex":1,"assetId":"audio-2","start":2000,"end":4000,"voiceOnly":true,"mediaUrl":format!("{origin}/a.wav?a=1&b=2")}
        ]})).unwrap()
    }

    fn interview_fixture(xml: &str) -> Fixture {
        let fixture = Fixture::new(xml);
        let project = super::super::generate_project_file_xml(xml, "project-test", 0).unwrap();
        fs::write(
            fixture.project.join("projectFile.xml"),
            project.replace("offset=\"0\"", "offset=\"7\""),
        )
        .unwrap();
        fixture
    }

    #[test]
    fn fills_interview_by_asset_id_without_changing_timing_volumes_or_ordinary_assets() {
        let updated = patch_interview_xml(
            INTERVIEW_XML,
            &interview_patch("https://media.example.test"),
        )
        .unwrap();
        let paths = audio_filepaths(&updated).unwrap();
        assert_eq!(paths.len(), 2);
        assert_eq!(paths[0].1, "https://media.example.test/a.wav?a=1&b=2");
        assert!(updated.contains(r#"id="audio-1" starttime="1000" endtime="2000" volumn="30""#));
        assert!(updated.contains("<narration>第一条旁白</narration><prompt>保留</prompt>"));
        assert!(updated.contains(r#"<ducking depth="0.2" mode="2" />"#));
        assert!(updated.contains(r#"id="ordinary" filepath="ordinary.mp4""#));
        assert!(updated.contains("v1.mp4?a=1&amp;b=2"));
        assert!(updated.contains(r#"offset="6000""#));
        assert_eq!(
            parse(&updated)
                .unwrap()
                .child("video")
                .unwrap()
                .children
                .len(),
            1
        );
    }

    #[test]
    fn rejects_stale_missing_duplicate_or_wrong_type_interview_targets_atomically() {
        for kind in 0..6 {
            let mut patch = interview_patch("https://media.example.test");
            match kind {
                0 => patch.updates[0].asset_id = "not-a-clip".into(),
                1 => patch.updates[1].voice_only = true,
                2 => patch.updates[1].start = 123,
                3 => patch.updates[1].media_url = "file:///outside.mp4".into(),
                4 => {
                    patch.updates.pop();
                }
                _ => patch.updates[1].sub_segment_index = 0,
            }
            let fixture = interview_fixture(INTERVIEW_XML);
            let before_project =
                fs::read_to_string(fixture.project.join("projectFile.xml")).unwrap();
            assert!(save_interview_result(&fixture.root, &fixture.project, &patch).is_err());
            assert_eq!(
                fs::read_to_string(fixture.project.join("template.xml")).unwrap(),
                INTERVIEW_XML
            );
            assert_eq!(
                fs::read_to_string(fixture.project.join("projectFile.xml")).unwrap(),
                before_project
            );
        }
    }

    #[test]
    fn interview_save_only_updates_project_copy_and_keeps_project_asset_overrides_in_sync() {
        let fixture = interview_fixture(INTERVIEW_XML);
        let patch = interview_patch("https://media.example.test");
        let updated = save_interview_result(&fixture.root, &fixture.project, &patch).unwrap();
        assert!(updated.contains("media.example.test"));
        assert_eq!(
            fs::read_to_string(fixture.base.join("template/122/template.xml")).unwrap(),
            INTERVIEW_XML
        );
        let project = fs::read_to_string(fixture.project.join("projectFile.xml")).unwrap();
        assert!(project.contains("v1.mp4?a=1&amp;b=2"));
        assert!(project.contains(r#"offset="7""#));
        assert!(project.contains("<scale>1</scale>"));
        assert!(
            save_interview_result(&fixture.root, &fixture.base.join("template/122"), &patch)
                .is_err()
        );
    }

    #[test]
    fn manual_interview_download_fetches_one_video_then_prepare_fetches_remaining_media_once() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let xml = patch_interview_xml(INTERVIEW_XML, &interview_patch(&origin)).unwrap();
        let fixture = interview_fixture(&xml);
        let server = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            let mut paths = Vec::new();
            while paths.len() < 3 && std::time::Instant::now() < deadline {
                if let Ok((mut stream, _)) = listener.accept() {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let mut buffer = [0; 4096];
                    let length = stream.read(&mut buffer).unwrap();
                    paths.push(
                        String::from_utf8_lossy(&buffer[..length])
                            .lines()
                            .next()
                            .unwrap()
                            .to_string(),
                    );
                    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 9\r\nConnection: close\r\n\r\nmediatest").unwrap();
                } else {
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
            paths
        });
        let one = prepare_interview_video(&fixture.root, &fixture.project, "video-1").unwrap();
        let videos = interview_video_assets(&one).unwrap();
        assert!(Path::new(&videos[0].1).is_file());
        assert_eq!(videos[1].1, format!("{origin}/v2.mp4"));
        assert!(audio_filepaths(&one).unwrap()[0].1.starts_with("http://"));
        let all = prepare(&fixture.root, &fixture.project).unwrap();
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 3);
        assert!(requests[0].starts_with("GET /v1.mp4?"));
        let media = fs::canonicalize(fixture.project.join("media")).unwrap();
        let paths = interview_video_assets(&all)
            .unwrap()
            .into_iter()
            .map(|(_, path)| path)
            .chain(
                audio_filepaths(&all)
                    .unwrap()
                    .into_iter()
                    .map(|(_, path)| path),
            );
        for path in paths {
            assert!(Path::new(&path).starts_with(&media));
            assert_eq!(fs::read(path).unwrap(), b"mediatest");
        }
        assert_eq!(fs::read_dir(&media).unwrap().count(), 3);
        assert_eq!(prepare(&fixture.root, &fixture.project).unwrap(), all);
        assert!(fs::read_to_string(fixture.project.join("projectFile.xml"))
            .unwrap()
            .contains("interview-video-"));
        assert_eq!(
            fs::read_to_string(fixture.base.join("template/122/template.xml")).unwrap(),
            xml
        );
    }

    #[test]
    fn failed_video_download_does_not_mutate_either_xml_or_leave_partial_files() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let xml = patch_interview_xml(
            INTERVIEW_XML,
            &interview_patch(&format!("http://{}", listener.local_addr().unwrap())),
        )
        .unwrap();
        let fixture = interview_fixture(&xml);
        let project_before = fs::read_to_string(fixture.project.join("projectFile.xml")).unwrap();
        let server = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            while std::time::Instant::now() < deadline {
                if let Ok((mut stream, _)) = listener.accept() {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let mut buffer = [0; 4096];
                    stream.read(&mut buffer).unwrap();
                    stream.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            panic!("video request did not arrive");
        });
        assert!(prepare_interview_video(&fixture.root, &fixture.project, "video-1").is_err());
        server.join().unwrap();
        assert_eq!(
            fs::read_to_string(fixture.project.join("template.xml")).unwrap(),
            xml
        );
        assert_eq!(
            fs::read_to_string(fixture.project.join("projectFile.xml")).unwrap(),
            project_before
        );
        assert_eq!(
            fs::read_dir(fixture.project.join("media")).unwrap().count(),
            0
        );
    }

    #[test]
    fn replaces_only_recording_clips_and_keeps_other_settings() {
        let updated = patch_xml(XML, &patch(serde_json::json!({
            "backgroundVolume": 0, "recordingVolume": 45,
            "clips": [{ "startTimeMs": 79520, "endTimeMs": 99680, "volume": 23, "filepath": "https://example.test/voice.mp3?a=1&b=2", "optionId": "option-1" }]
        }))).unwrap();
        assert!(updated.contains(r#"id="audio-bg" z-index="3" volumn="0""#));
        assert!(updated.contains(r#"id="recording" z-index="4" volumn="45""#));
        assert!(updated.contains(
            r#"starttime="79520" endtime="99680" volumn="23" data-audio-option="option-1""#
        ));
        assert!(updated.contains("voice.mp3?a=1&amp;b=2"));
        assert!(updated.contains(r#"<ducking depth="0.3" mode="2" />"#));
        assert!(updated.contains("<scale>0.8</scale>"));
        assert!(updated.contains("<duration>177480</duration>"));
        assert!(updated
            .contains("<!-- <track id=\"audio-bg\"><filepath>not-real.mp3</filepath></track> -->"));
        assert!(!updated.contains("old.mp3"));
        assert!(updated.ends_with("</template></xmeml>"));
    }

    #[test]
    fn volume_only_patch_preserves_local_path_and_dropdown_patch_preserves_volume() {
        let updated = patch_xml(XML, &patch(serde_json::json!({ "clipUpdates": [{ "index": 0, "startTimeMs": 0, "endTimeMs": 11000, "volume": 0 }] }))).unwrap();
        assert!(updated.contains("<filepath>old.mp3</filepath>"));
        assert!(updated.contains(r#"endtime="11000" volumn="0""#));
        let updated = patch_xml(&updated, &patch(serde_json::json!({ "clipUpdates": [{ "index": 0, "startTimeMs": 0, "endTimeMs": 11000, "filepath": "https://example.test/new.mp3", "optionId": "option-2" }] }))).unwrap();
        assert!(updated.contains("<filepath>https://example.test/new.mp3</filepath>"));
        assert!(updated.contains(r#"volumn="0" data-audio-option="option-2""#));
        assert_eq!(updated.matches("<ducking").count(), 1);
    }

    #[test]
    fn creates_recording_in_missing_or_empty_tracks_and_accepts_completed_empty_plan() {
        for xml in [
            "<template><video /></template>",
            "<xmeml><template><tracks /></template></xmeml>",
            "<template><tracks><track id=\"bg\" /></tracks></template>",
        ] {
            let updated = patch_xml(
                xml,
                &patch(serde_json::json!({ "clips": [], "recordingVolume": 100 })),
            )
            .unwrap();
            assert!(updated.contains(r#"id="recording" z-index="4" volumn="100""#));
            assert!(updated.contains(r#"<ducking depth="0.5" mode="1" />"#));
            parse(&updated).unwrap();
        }
        let updated = patch_xml(XML, &patch(serde_json::json!({ "clips": [] }))).unwrap();
        assert!(!updated.contains("old.mp3"));
    }

    #[test]
    fn rejects_missing_background_invalid_times_volume_and_stale_clip_updates() {
        assert!(patch_xml(
            "<template><tracks /></template>",
            &patch(serde_json::json!({"backgroundVolume": 50}))
        )
        .is_err());
        assert!(patch_xml(XML, &patch(serde_json::json!({"recordingVolume": 101}))).is_err());
        assert!(patch_xml(XML, &patch(serde_json::json!({"clips": [{"startTimeMs": 10, "endTimeMs": 10, "volume": 100, "filepath": "a.mp3"}]}))).is_err());
        assert!(patch_xml(XML, &patch(serde_json::json!({"clipUpdates": [{"index": 0, "startTimeMs": 5, "endTimeMs": 11000, "volume": 0}]}))).is_err());
        assert!(patch_xml("<template><tracks></template>", &AudioPatch::default()).is_err());
    }

    #[test]
    fn adding_recording_and_adjusting_background_does_not_overlap_edits() {
        let xml = "<template><tracks><track id=\"audio-bg\" volumn=\"100\"><filepath>a.mp3</filepath></track></tracks></template>";
        let updated = patch_xml(
            xml,
            &patch(serde_json::json!({"backgroundVolume": 25, "recordingVolume": 75, "clips": []})),
        )
        .unwrap();
        parse(&updated).unwrap();
        assert!(updated.contains(r#"id="audio-bg" volumn="25""#));
        assert!(updated.contains(r#"id="recording" z-index="4" volumn="75""#));
    }

    struct Fixture {
        base: PathBuf,
        root: PathBuf,
        project: PathBuf,
    }
    impl Fixture {
        fn new(xml: &str) -> Self {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let base = std::env::temp_dir().join(format!(
                "aicut-project-audio-test-{}-{stamp}",
                std::process::id()
            ));
            let root = base.join("project");
            let project = root.join("122-723");
            fs::create_dir_all(&project).unwrap();
            fs::create_dir_all(base.join("template/122")).unwrap();
            fs::write(project.join("template.xml"), xml).unwrap();
            fs::write(project.join("projectFile.xml"), "<project />").unwrap();
            fs::write(base.join("template/122/template.xml"), xml).unwrap();
            Self {
                base,
                root,
                project,
            }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }

    #[test]
    fn saves_only_project_copy_and_rejects_original_template() {
        let fixture = Fixture::new(XML);
        save_patch(
            &fixture.root,
            &fixture.project,
            &patch(serde_json::json!({"backgroundVolume": 22})),
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(fixture.base.join("template/122/template.xml")).unwrap(),
            XML
        );
        assert_eq!(
            fs::read_to_string(fixture.project.join("projectFile.xml")).unwrap(),
            "<project />"
        );
        assert!(save_patch(
            &fixture.root,
            &fixture.base.join("template/122"),
            &AudioPatch::default()
        )
        .is_err());
        assert!(project_template(&fixture.root, &fixture.root).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_template_and_media_symlinks_escaping_project() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new(XML);
        let template = fixture.project.join("template.xml");
        fs::remove_file(&template).unwrap();
        symlink(fixture.base.join("template/122/template.xml"), &template).unwrap();
        assert!(project_template(&fixture.root, &fixture.project).is_err());
        fs::remove_file(&template).unwrap();
        fs::write(
            &template,
            XML.replace("bg.mp3", "http://127.0.0.1:1/bg.mp3"),
        )
        .unwrap();
        symlink(
            fixture.base.join("template/122"),
            fixture.project.join("media"),
        )
        .unwrap();
        assert!(prepare(&fixture.root, &fixture.project)
            .unwrap_err()
            .contains("media"));
        assert_eq!(
            fs::read_to_string(fixture.base.join("template/122/template.xml")).unwrap(),
            XML
        );
    }

    #[test]
    fn downloads_once_localizes_only_audio_and_keeps_changes_made_during_download() {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let xml = XML
            .replace("bg.mp3", &format!("{origin}/bg.mp3?a=1&amp;b=2"))
            .replace("old.mp3", &format!("{origin}/voice.mp3"))
            .replace("<ducking", &format!("<clip starttime=\"11000\" endtime=\"21000\" volumn=\"100\"><filepath>{origin}/voice.mp3</filepath></clip><ducking"));
        let fixture = Fixture::new(&xml);
        let root = fixture.root.clone();
        let project = fixture.project.clone();
        listener.set_nonblocking(true).unwrap();
        let server = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            let mut requests = 0;
            while requests < 2 && std::time::Instant::now() < deadline {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).unwrap();
                        stream
                            .set_read_timeout(Some(Duration::from_secs(2)))
                            .unwrap();
                        let mut bytes = [0; 4096];
                        stream.read(&mut bytes).unwrap();
                        save_patch(
                            &root,
                            &project,
                            &patch(serde_json::json!({"recordingVolume": 42})),
                        )
                        .unwrap();
                        stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nContent-Length: 9\r\nConnection: close\r\n\r\naudiotest").unwrap();
                        requests += 1;
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10))
                    }
                    Err(error) => panic!("{error}"),
                }
            }
            requests
        });
        let updated = prepare(&fixture.root, &fixture.project).unwrap();
        assert_eq!(server.join().unwrap(), 2);
        assert!(updated.contains(r#"volumn="42""#));
        assert!(updated.contains("<filepath>video.mp4</filepath>"));
        let files = audio_filepaths(&updated).unwrap();
        assert_eq!(files.len(), 3);
        let media = fs::canonicalize(fixture.project.join("media")).unwrap();
        for (_, path) in files {
            assert!(Path::new(&path).starts_with(&media));
            assert_eq!(fs::read(path).unwrap(), b"audiotest");
        }
        assert_eq!(
            fs::read_to_string(fixture.base.join("template/122/template.xml")).unwrap(),
            xml
        );
        assert_eq!(prepare(&fixture.root, &fixture.project).unwrap(), updated);
        assert_eq!(
            fs::read_dir(fixture.project.join("media")).unwrap().count(),
            2
        );
    }

    #[test]
    fn failed_or_interrupted_download_does_not_change_xml_or_leave_partial_files() {
        for response in [
            &b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"[..],
            &b"HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nContent-Length: 999\r\nConnection: close\r\n\r\nbad"[..],
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let url = format!("http://{}/expired.mp3", listener.local_addr().unwrap());
            let xml = XML.replace("bg.mp3", &url);
            let fixture = Fixture::new(&xml);
            let server = std::thread::spawn(move || {
                let deadline = std::time::Instant::now() + Duration::from_secs(10);
                while std::time::Instant::now() < deadline {
                    if let Ok((mut stream, _)) = listener.accept() {
                        stream.set_nonblocking(false).unwrap();
                        stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                        let mut bytes = [0; 4096];
                        stream.read(&mut bytes).unwrap();
                        stream.write_all(response).unwrap();
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                panic!("local audio request did not arrive");
            });
            assert!(prepare(&fixture.root, &fixture.project).is_err());
            server.join().unwrap();
            assert_eq!(fs::read_to_string(fixture.project.join("template.xml")).unwrap(), xml);
            assert_eq!(fs::read_dir(fixture.project.join("media")).unwrap().count(), 0);
        }
    }
}
