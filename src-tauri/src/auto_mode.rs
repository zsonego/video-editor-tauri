use super::{
    adapt_template_asset_speeds, aicut_root_dir, cached_template_paths,
    clear_project_generatepaths, generate_project_file_xml, normalize_template_resource_paths,
    path_to_xml_filepath, prepare_beauty_frame_params, project_audio,
    update_project_asset_filepath, update_project_clip_area_offsets, update_project_clip_offsets,
    update_project_output_xml, update_template_asset_non_transform_properties,
    update_template_asset_properties, ComposerBeautyFrameParams, ComposerState, ExportWakeGuard,
    ProjectAreaOffsetUpdate, ProjectAssetProperties,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};

const ROOT_NAME: &str = "autoModeProject";
const BITRATE: u64 = 8_000_000;
static OPEN: AtomicBool = AtomicBool::new(false);

pub(super) fn is_open() -> bool {
    OPEN.load(Ordering::Acquire)
}

#[tauri::command]
pub(super) fn set_auto_mode_open(open: bool) {
    OPEN.store(open, Ordering::Release);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AutoModeWorkspace {
    timestamp: String,
    material_paths: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AutoModeAssignment {
    asset_id: String,
    file_index: usize,
    source_duration_ms: u64,
    start_ms: i64,
    length_ms: i64,
    keep_offsets: bool,
    area_offsets: Vec<ProjectAreaOffsetUpdate>,
    params: ComposerBeautyFrameParams,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AutoModeOutput {
    preview_path: String,
    output_path: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AutoModeProgress<'a> {
    export_id: &'a str,
    step: AutoModeStep,
    status: &'a str,
    progress: u8,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum AutoModeStep {
    Download,
    Preprocess,
    Preview,
    Export,
}

#[derive(Serialize)]
pub(super) struct AutoModeRenderError {
    step: AutoModeStep,
    message: String,
}

impl AutoModeRenderError {
    fn new(step: AutoModeStep, message: impl Into<String>) -> Self {
        Self {
            step,
            message: message.into(),
        }
    }
}

impl From<String> for AutoModeRenderError {
    fn from(message: String) -> Self {
        Self::new(AutoModeStep::Preprocess, message)
    }
}

fn emit_progress(app: &AppHandle, run_id: &str, step: AutoModeStep, status: &str, progress: u8) {
    let _ = app.emit(
        "auto-mode-progress",
        AutoModeProgress {
            export_id: run_id,
            step,
            status,
            progress,
        },
    );
}

#[tauri::command]
pub(super) fn read_auto_mode_sample() -> Result<serde_json::Value, String> {
    // 开发时读取仓库样例，避免把带签名的素材链接编进安装包。
    #[cfg(debug_assertions)]
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../result.json");
    #[cfg(not(debug_assertions))]
    let path = std::env::current_dir()
        .map_err(|error| error.to_string())?
        .join("result.json");
    let sample = fs::read_to_string(&path)
        .map_err(|error| format!("无法读取自动处理样例 result.json：{error}"))?;
    serde_json::from_str(&sample).map_err(|error| format!("result.json 格式无效：{error}"))
}

fn validate_template_id(id: &str) -> Result<(), String> {
    if id.parse::<u64>().ok().filter(|value| *value > 0).is_none()
        || !id.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err("自动处理模板 ID 无效".into());
    }
    Ok(())
}

fn validate_auto_mode_root(root: &Path) -> Result<(), String> {
    match fs::symlink_metadata(root) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink()
                || !metadata.is_dir()
                || fs::canonicalize(root).map_err(|error| error.to_string())? != root
            {
                return Err("自动处理目录必须是 custom 下的普通目录".into());
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    Ok(())
}

fn auto_mode_root() -> Result<PathBuf, String> {
    let custom = aicut_root_dir()?.join("custom");
    fs::create_dir_all(&custom).map_err(|error| error.to_string())?;
    Ok(fs::canonicalize(custom)
        .map_err(|error| error.to_string())?
        .join(ROOT_NAME))
}

fn reset_auto_mode_root(root: &Path) -> Result<(), String> {
    validate_auto_mode_root(root)?;
    match fs::remove_dir_all(root) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("清理上次自动处理文件失败：{error}")),
    }
}

fn material_path(workspace: &Path, index: usize) -> PathBuf {
    workspace
        .join("assets")
        .join(format!("material-{index}.mp4"))
}

fn download_material(
    client: &reqwest::blocking::Client,
    url: reqwest::Url,
    path: &Path,
    index: usize,
) -> Result<(), String> {
    let number = index + 1;
    let mut response = client
        .get(url)
        .send()
        .map_err(|error| format!("第 {number} 条素材下载失败：{}", error.without_url()))?;
    if !response.status().is_success() {
        return Err(format!(
            "第 {number} 条素材下载失败（HTTP {}）",
            response.status().as_u16()
        ));
    }
    let partial = path.with_extension("part");
    let expected_length = response.content_length();
    let result = (|| {
        let mut file = fs::File::create(&partial).map_err(|error| error.to_string())?;
        let bytes = io::copy(&mut response, &mut file).map_err(|error| error.to_string())?;
        if bytes == 0 || expected_length.is_some_and(|expected| bytes != expected) {
            return Err("素材为空或下载不完整".to_string());
        }
        drop(file);
        fs::rename(&partial, path).map_err(|error| error.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&partial);
    }
    result.map_err(|error| format!("第 {number} 条素材保存失败：{error}"))
}

#[tauri::command]
pub(super) async fn prepare_auto_mode_project(
    app: AppHandle,
    template_id: String,
    material_list: Vec<String>,
    run_id: String,
) -> Result<AutoModeWorkspace, String> {
    tauri::async_runtime::spawn_blocking(move || {
        validate_template_id(&template_id)?;
        if material_list.is_empty() {
            return Err("自动处理素材列表为空".into());
        }
        let urls = material_list
            .iter()
            .enumerate()
            .map(|(index, value)| {
                reqwest::Url::parse(value)
                    .ok()
                    .filter(|url| {
                        url.scheme() == "https"
                            && url.host_str().is_some()
                            && url.username().is_empty()
                            && url.password().is_none()
                    })
                    .ok_or_else(|| format!("第 {} 条素材的 HTTPS 地址无效", index + 1))
            })
            .collect::<Result<Vec<_>, _>>()?;
        let client = reqwest::blocking::Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(900))
            .build()
            .map_err(|error| error.to_string())?;
        let (template_dir, template_path, assets_dir) = cached_template_paths(&template_id)?;
        let template_xml = fs::read_to_string(&template_path)
            .map_err(|error| format!("读取已下载模板失败：{error}"))?;
        let template_xml =
            normalize_template_resource_paths(&template_xml, &template_dir, &assets_dir);
        let template_xml = clear_project_generatepaths(&template_xml)?;
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_millis();
        let project_xml = generate_project_file_xml(
            &template_xml,
            &format!("{template_id}-{timestamp}"),
            timestamp,
        )?;

        let root = auto_mode_root()?;
        reset_auto_mode_root(&root)?;
        let workspace = root.join(template_id).join(timestamp.to_string());
        fs::create_dir_all(workspace.join("assets")).map_err(|error| error.to_string())?;
        fs::create_dir(workspace.join("generated")).map_err(|error| error.to_string())?;
        fs::create_dir(workspace.join("output")).map_err(|error| error.to_string())?;
        fs::write(workspace.join("template.xml"), template_xml)
            .map_err(|error| error.to_string())?;
        fs::write(workspace.join("projectFile.xml"), project_xml)
            .map_err(|error| error.to_string())?;

        let total = urls.len();
        let mut material_paths = Vec::with_capacity(total);
        for (index, url) in urls.into_iter().enumerate() {
            emit_progress(
                &app,
                &run_id,
                AutoModeStep::Download,
                &format!("正在下载素材（{}/{total}）", index + 1),
                20 + (index * 20 / total) as u8,
            );
            let path = material_path(&workspace, index);
            download_material(&client, url, &path, index)?;
            app.asset_protocol_scope()
                .allow_file(&path)
                .map_err(|error| error.to_string())?;
            material_paths.push(path_to_xml_filepath(path));
        }
        Ok(AutoModeWorkspace {
            timestamp: timestamp.to_string(),
            material_paths,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

fn project_asset_properties(
    params: ComposerBeautyFrameParams,
    generated: String,
) -> ProjectAssetProperties {
    ProjectAssetProperties {
        whiteness: params.whiteness,
        smoothing: params.smoothing,
        saturation: params.saturation,
        skin_tone: params.skin_tone,
        face_detect: params.face_detect,
        rotation: params.rotation,
        lut_style: if params.lut_file.is_empty() {
            "none".into()
        } else {
            params.lut_file
        },
        lut_intensity: params.lut_intensity,
        position_x: params.position_x,
        position_y: params.position_y,
        scale: params.scale,
        canvas_width: params.canvas_width,
        canvas_height: params.canvas_height,
        transform_origin: params.transform_origin,
        stabilization: params.stabilization,
        one_click_beauty: params.one_click_beauty,
        generatepath: Some(generated),
    }
}

struct AutoModeRender<'a> {
    app: &'a AppHandle,
    composer: &'a ComposerState,
    workspace: &'a Path,
    template_xml: String,
    project_xml: String,
}

impl AutoModeRender<'_> {
    fn import_and_preprocess(
        &mut self,
        index: usize,
        assignment: AutoModeAssignment,
    ) -> Result<(), String> {
        let AutoModeAssignment {
            asset_id,
            file_index,
            source_duration_ms,
            start_ms,
            length_ms,
            keep_offsets,
            area_offsets,
            params,
        } = assignment;
        let source = material_path(self.workspace, file_index);
        let source = fs::canonicalize(&source).map_err(|_| "已下载素材不存在".to_string())?;
        if source.parent() != Some(self.workspace.join("assets").as_path()) || !source.is_file() {
            return Err("已下载素材路径无效".into());
        }
        if start_ms < 0
            || length_ms <= 0
            || start_ms.saturating_add(length_ms) as u64 > source_duration_ms
        {
            return Err("素材剪裁时间无效".into());
        }
        let input = path_to_xml_filepath(source);
        self.template_xml = update_project_asset_filepath(&self.template_xml, &asset_id, &input)?;
        self.project_xml = update_project_asset_filepath(&self.project_xml, &asset_id, &input)?;
        if !area_offsets.is_empty() {
            self.project_xml =
                update_project_clip_area_offsets(&self.project_xml, &asset_id, &area_offsets)?;
        } else if !keep_offsets {
            self.project_xml =
                update_project_clip_offsets(&self.project_xml, &asset_id, start_ms as u64)?;
        }
        let generated_path = self
            .workspace
            .join("generated")
            .join(format!("slot-{}.mp4", index + 1));
        let generated = path_to_xml_filepath(generated_path.clone());
        let params = prepare_beauty_frame_params(self.app, params)?;
        let json = serde_json::to_string(&params).map_err(|error| error.to_string())?;
        self.composer
            .lock()
            .map_err(|error| error.to_string())?
            .beauty_process_file(&input, &generated, start_ms, length_ms, &json)?;
        if !generated_path.is_file() {
            return Err("预处理未生成素材文件".into());
        }
        let properties = project_asset_properties(params, generated);
        self.template_xml = update_template_asset_non_transform_properties(
            &self.template_xml,
            &asset_id,
            &properties,
        )?;
        self.project_xml =
            update_template_asset_properties(&self.project_xml, &asset_id, &properties)?;
        self.template_xml =
            adapt_template_asset_speeds(&self.template_xml, &asset_id, source_duration_ms)?.0;
        Ok(())
    }
}

#[tauri::command]
pub(super) async fn render_auto_mode_project(
    app: AppHandle,
    composer: State<'_, ComposerState>,
    template_id: String,
    timestamp: String,
    assignments: Vec<AutoModeAssignment>,
    resolution: String,
    run_id: String,
) -> Result<AutoModeOutput, AutoModeRenderError> {
    let composer = composer.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        validate_template_id(&template_id)?;
        if timestamp.parse::<u128>().is_err()
            || !timestamp.bytes().all(|byte| byte.is_ascii_digit())
        {
            return Err(AutoModeRenderError::new(
                AutoModeStep::Preprocess,
                "自动处理时间戳无效",
            ));
        }
        if assignments.is_empty() || !matches!(resolution.as_str(), "1920*1080" | "1080*1920") {
            return Err(AutoModeRenderError::new(
                AutoModeStep::Preprocess,
                "自动处理素材或输出分辨率无效",
            ));
        }
        let root = auto_mode_root()?;
        validate_auto_mode_root(&root)?;
        let workspace = root.join(template_id).join(timestamp);
        if fs::canonicalize(&workspace).map_err(|error| error.to_string())? != workspace {
            return Err(AutoModeRenderError::new(
                AutoModeStep::Preprocess,
                "自动处理工程路径无效",
            ));
        }
        let template_path = project_audio::project_template(&root, &workspace)?;
        let project_path = workspace.join("projectFile.xml");
        let template_xml = fs::read_to_string(&template_path).map_err(|error| error.to_string())?;
        let project_xml = fs::read_to_string(&project_path).map_err(|error| error.to_string())?;
        let mut render = AutoModeRender {
            app: &app,
            composer: &composer,
            workspace: &workspace,
            template_xml,
            project_xml,
        };
        let total = assignments.len();
        let mut unique = HashSet::new();
        let _wake_guard = ExportWakeGuard::acquire().ok();
        for (index, assignment) in assignments.into_iter().enumerate() {
            if assignment.asset_id.trim().is_empty() || !unique.insert(assignment.asset_id.clone())
            {
                return Err(AutoModeRenderError::new(
                    AutoModeStep::Preprocess,
                    "自动处理素材槽位为空或重复",
                ));
            }
            emit_progress(
                &app,
                &run_id,
                AutoModeStep::Preprocess,
                &format!("正在导入并预处理素材（{}/{total}）", index + 1),
                40 + (index * 20 / total) as u8,
            );
            render
                .import_and_preprocess(index, assignment)
                .map_err(|error| format!("第 {} 个素材槽位处理失败：{error}", index + 1))?;
        }
        fs::write(&template_path, render.template_xml).map_err(|error| error.to_string())?;
        fs::write(
            &project_path,
            update_project_output_xml(&render.project_xml, &resolution, BITRATE)?,
        )
        .map_err(|error| error.to_string())?;
        project_audio::prepare(&root, &workspace)?;

        let template = path_to_xml_filepath(template_path);
        let project = path_to_xml_filepath(project_path);
        let preview_path = path_to_xml_filepath(workspace.join("output").join("preview.mp4"));
        let output_path = path_to_xml_filepath(workspace.join("output").join("final.mp4"));
        emit_progress(
            &app,
            &run_id,
            AutoModeStep::Preview,
            "正在生成成片预览…",
            60,
        );
        let composer = composer
            .lock()
            .map_err(|error| AutoModeRenderError::new(AutoModeStep::Preview, error.to_string()))?;
        composer
            .compose_video(
                &template,
                &project,
                &preview_path,
                r#"{"watermark":true,"watermark_bounce":true}"#,
                false,
                app.clone(),
                format!("{run_id}-preview"),
            )
            .map_err(|error| AutoModeRenderError::new(AutoModeStep::Preview, error))?;
        emit_progress(&app, &run_id, AutoModeStep::Export, "正在导出成片…", 80);
        composer
            .compose_video(
                &template,
                &project,
                &output_path,
                r#"{"watermark":false}"#,
                true,
                app.clone(),
                format!("{run_id}-final"),
            )
            .map_err(|error| AutoModeRenderError::new(AutoModeStep::Export, error))?;
        Ok(AutoModeOutput {
            preview_path,
            output_path,
        })
    })
    .await
    .map_err(|error| AutoModeRenderError::from(error.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resets_only_the_auto_mode_directory() {
        let parent = std::env::temp_dir().join(format!(
            "aicut-auto-mode-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&parent).unwrap();
        let parent = fs::canonicalize(parent).unwrap();
        let root = parent.join(ROOT_NAME);
        let ordinary = parent.join("project");
        fs::create_dir(&ordinary).unwrap();
        fs::write(ordinary.join("keep.txt"), "ordinary project").unwrap();
        let output = root.join("26").join("1000").join("output");
        fs::create_dir_all(&output).unwrap();
        fs::write(output.join("final.mp4"), "old render").unwrap();

        #[cfg(unix)]
        std::os::unix::fs::symlink(&ordinary, output.join("an-external-link")).unwrap();
        reset_auto_mode_root(&root).unwrap();
        assert!(!root.exists());
        assert!(ordinary.join("keep.txt").is_file());

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&ordinary, &root).unwrap();
            assert!(reset_auto_mode_root(&root).is_err());
            assert!(ordinary.join("keep.txt").is_file());
        }
        fs::remove_dir_all(parent).unwrap();
    }
}
