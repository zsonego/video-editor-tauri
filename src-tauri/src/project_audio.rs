//! Only edits audio tracks in a validated project copy of template.xml.
use super::{escape_xml_text, path_to_xml_filepath, replace_or_insert_xml_attribute};
use quick_xml::{events::Event, Reader};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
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

#[derive(Debug)]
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

fn download_audio(
    client: &reqwest::blocking::Client,
    media: &Path,
    url: &str,
) -> Result<PathBuf, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "音频下载地址无效")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("音频下载仅支持 HTTP(S)".into());
    }
    let extension = Path::new(parsed.path())
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("mp3")
        .to_ascii_lowercase();
    let extension = if [
        "mp3", "m4a", "aac", "wav", "ogg", "flac", "opus", "mp4", "webm",
    ]
    .contains(&extension.as_str())
    {
        extension.as_str()
    } else {
        "mp3"
    };
    let filename = format!("audio-{:x}.{extension}", Sha256::digest(url.as_bytes()));
    let target = media.join(filename);
    if let Ok(metadata) = fs::symlink_metadata(&target) {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err("音频缓存路径无效".into());
        }
        if metadata.len() > 0 {
            return Ok(target);
        }
    }
    let response = client
        .get(url)
        .send()
        .and_then(|response| response.error_for_status())
        .map_err(|error| format!("下载工程音频失败: {}", error.without_url()))?;
    const MAX_SIZE: u64 = 256 * 1024 * 1024;
    if response
        .content_length()
        .is_some_and(|length| length > MAX_SIZE)
    {
        return Err("音频文件超过 256 MB".into());
    }
    if response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.contains("text/html") || value.contains("application/json"))
    {
        return Err("音频下载返回了错误页面".into());
    }
    let temp = media.join(format!(
        ".audio-{}-{}.part",
        std::process::id(),
        TEMP_ID.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)
            .map_err(|error| error.to_string())?;
        let bytes = std::io::copy(&mut response.take(MAX_SIZE + 1), &mut file)
            .map_err(|_| "音频下载中断，请重试")?;
        if bytes == 0 || bytes > MAX_SIZE {
            return Err("音频文件为空或超过 256 MB".into());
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
    let _download_guard = DOWNLOAD_LOCK.lock().map_err(|error| error.to_string())?;
    let path = project_template(project_root, project_dir)?;
    let xml = {
        let _guard = TEMPLATE_LOCK.lock().map_err(|error| error.to_string())?;
        fs::read_to_string(&path).map_err(|error| error.to_string())?
    };
    let online: Vec<_> = audio_filepaths(&xml)?
        .into_iter()
        .filter(|(_, path)| path.starts_with("https://") || path.starts_with("http://"))
        .collect();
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
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|error| error.to_string())?;
    let mut downloaded = HashMap::new();
    for (_, url) in online {
        if !downloaded.contains_key(&url) {
            downloaded.insert(
                url.clone(),
                path_to_xml_filepath(download_audio(&client, &media, &url)?),
            );
        }
    }
    // Re-read after I/O: keep any changes made while downloading, and only replace
    // URLs still selected. No changes to the downloaded/original template directory.
    let _guard = TEMPLATE_LOCK.lock().map_err(|error| error.to_string())?;
    project_template(project_root, dir)?;
    let latest = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    let edits = audio_filepaths(&latest)?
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
    let updated = replace_ranges(&latest, edits);
    if updated != latest {
        fs::write(path, &updated).map_err(|error| format!("保存本地音频路径失败: {error}"))?;
    }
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
