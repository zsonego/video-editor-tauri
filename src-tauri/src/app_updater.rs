//! 升级包磁盘缓存。
//!
//! 官方 updater 插件把下载到的字节保存在内存里（JS 侧的 `Update` 对象），
//! 退出进程后缓存就没了。这里在 Rust 侧重新实现“下载到磁盘 + 从磁盘安装”，
//! 让用户点过「稍后」之后重启客户端仍然可以直接安装已下载的包。

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{ipc::Channel, AppHandle};
use tauri_plugin_updater::UpdaterExt;

/// 与 tauri.conf.json 中 plugins.updater.pubkey 保持一致。
const UPDATE_PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDdEMDYwNjM4ODIzQTU4QUEKUldTcVdEcUNPQVlHZmFlZHg2UWVsN1RZYjY3Q0ZlVTNUTENUbmhxbDgwN2tPQWtsVVFCMm1BcC8K";
const UPDATE_CACHE_DIR: &str = "updater-cache";
const UPDATE_CACHE_MANIFEST: &str = "manifest.json";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadEvent {
    /// started | progress | finished
    event: &'static str,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedUpdateManifest {
    version: String,
    file_name: String,
    signature: String,
    downloaded_at: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedUpdateInfo {
    version: String,
    path: String,
    size: u64,
    downloaded_at: String,
}

fn cache_dir() -> Result<PathBuf, String> {
    let dir = crate::aicut_root_dir()?.join(UPDATE_CACHE_DIR);
    fs::create_dir_all(&dir).map_err(|error| format!("创建升级包缓存目录失败：{error}"))?;
    Ok(dir)
}

fn installer_file_name(version: &str) -> String {
    // macOS 的更新产物是 Tauri 生成的 aicut.app.tar.gz
    #[cfg(target_os = "macos")]
    {
        format!("aicut_{version}_aarch64.app.tar.gz")
    }
    #[cfg(not(target_os = "macos"))]
    {
        format!("aicut_{version}_x64-setup.exe")
    }
}

fn read_manifest(dir: &Path) -> Option<CachedUpdateManifest> {
    let data = fs::read(dir.join(UPDATE_CACHE_MANIFEST)).ok()?;
    serde_json::from_slice(&data).ok()
}

fn cached_info_for(dir: &Path, version: &str) -> Option<CachedUpdateInfo> {
    let manifest = read_manifest(dir)?;
    if manifest.version != version {
        return None;
    }
    let path = dir.join(&manifest.file_name);
    let metadata = fs::metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() == 0 {
        return None;
    }
    Some(CachedUpdateInfo {
        version: manifest.version,
        path: path.to_string_lossy().to_string(),
        size: metadata.len(),
        downloaded_at: manifest.downloaded_at,
    })
}

fn discard_cached_update(dir: &Path, manifest: &CachedUpdateManifest) {
    let _ = fs::remove_file(dir.join(&manifest.file_name));
    let _ = fs::remove_file(dir.join(UPDATE_CACHE_MANIFEST));
}

fn remove_stale_installers(dir: &Path, keep_file_name: &str) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name == keep_file_name || name == format!("{keep_file_name}.part") {
            continue;
        }
        if name.starts_with("aicut_")
            && (name.ends_with(".exe")
                || name.ends_with(".app.tar.gz")
                || name.ends_with(".part"))
        {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn verify_cached_signature(
    data: &[u8],
    release_signature: &str,
    pub_key: &str,
) -> Result<(), String> {
    let pub_key_decoded = STANDARD
        .decode(pub_key)
        .map_err(|error| format!("公钥解码失败：{error}"))?;
    let pub_key_text = String::from_utf8(pub_key_decoded)
        .map_err(|_| "公钥内容不是 UTF-8".to_string())?;
    let public_key = minisign_verify::PublicKey::decode(&pub_key_text)
        .map_err(|error| format!("公钥格式错误：{error}"))?;

    let signature_decoded = STANDARD
        .decode(release_signature)
        .map_err(|error| format!("签名解码失败：{error}"))?;
    let signature_text = String::from_utf8(signature_decoded)
        .map_err(|_| "签名内容不是 UTF-8".to_string())?;
    let signature = minisign_verify::Signature::decode(&signature_text)
        .map_err(|error| format!("签名格式错误：{error}"))?;

    public_key
        .verify(data, &signature, true)
        .map_err(|error| format!("安装包签名校验失败：{error}"))
}

/// 查询某个版本是否已经有下载好的安装包（可跨进程重启）。
#[tauri::command]
pub fn updater_cached_info(version: String) -> Result<Option<CachedUpdateInfo>, String> {
    let dir = cache_dir()?;
    Ok(cached_info_for(&dir, &version))
}

/// 下载最新版本到磁盘缓存。
#[tauri::command]
pub async fn updater_download(
    app: AppHandle,
    user_id: String,
    version: String,
    on_event: Channel<UpdateDownloadEvent>,
) -> Result<CachedUpdateInfo, String> {
    let updater = app
        .updater_builder()
        .header("X-User-Id", user_id)
        .map_err(|error| format!("设置用户信息失败：{error}"))?
        .timeout(std::time::Duration::from_secs(30 * 60))
        .build()
        .map_err(|error| format!("初始化更新检查失败：{error}"))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|error| format!("检查更新失败：{error}"))?
    else {
        return Err("当前已是最新版本".to_string());
    };
    if update.version != version {
        return Err(format!(
            "更新版本已变化（{}），请重新检查更新",
            update.version
        ));
    }

    let mut started = false;
    let mut total_bytes: Option<u64> = None;
    let mut downloaded_bytes: u64 = 0;
    let mut last_percent: i64 = -1;
    let mut last_emitted: u64 = 0;
    let progress_channel = on_event.clone();
    let finished_channel = on_event.clone();

    let bytes = update
        .download(
            move |chunk_length, content_length| {
                if !started {
                    started = true;
                    total_bytes = content_length;
                    let _ = progress_channel.send(UpdateDownloadEvent {
                        event: "started",
                        downloaded_bytes: 0,
                        total_bytes,
                    });
                }
                downloaded_bytes += chunk_length as u64;

                let should_emit = match total_bytes {
                    Some(total) if total > 0 => {
                        let percent = (downloaded_bytes.saturating_mul(100) / total) as i64;
                        if percent != last_percent {
                            last_percent = percent;
                            true
                        } else {
                            false
                        }
                    }
                    _ => downloaded_bytes.saturating_sub(last_emitted) >= 512 * 1024,
                };
                if should_emit {
                    last_emitted = downloaded_bytes;
                    let _ = progress_channel.send(UpdateDownloadEvent {
                        event: "progress",
                        downloaded_bytes,
                        total_bytes,
                    });
                }
            },
            move || {
                let _ = finished_channel.send(UpdateDownloadEvent {
                    event: "finished",
                    downloaded_bytes: 0,
                    total_bytes: None,
                });
            },
        )
        .await
        .map_err(|error| format!("下载更新失败：{error}"))?;

    let dir = cache_dir()?;
    let file_name = installer_file_name(&version);
    let target_path = dir.join(&file_name);
    let temp_path = dir.join(format!("{file_name}.part"));
    fs::write(&temp_path, &bytes).map_err(|error| format!("保存安装包失败：{error}"))?;
    fs::rename(&temp_path, &target_path).map_err(|error| format!("保存安装包失败：{error}"))?;

    let manifest = CachedUpdateManifest {
        version: version.clone(),
        file_name,
        signature: update.signature.clone(),
        downloaded_at: chrono::Local::now()
            .format("%Y-%m-%d %H:%M:%S")
            .to_string(),
    };
    let manifest_json =
        serde_json::to_vec_pretty(&manifest).map_err(|error| format!("写入缓存信息失败：{error}"))?;
    fs::write(dir.join(UPDATE_CACHE_MANIFEST), manifest_json)
        .map_err(|error| format!("写入缓存信息失败：{error}"))?;
    remove_stale_installers(&dir, &manifest.file_name);

    crate::app_log_info(format!(
        "[app-update] cached installer version={} size={} path={}",
        version,
        bytes.len(),
        target_path.display()
    ));

    Ok(CachedUpdateInfo {
        version,
        path: target_path.to_string_lossy().to_string(),
        size: bytes.len() as u64,
        downloaded_at: manifest.downloaded_at,
    })
}

/// 使用磁盘缓存的安装包启动安装（Windows 会退出当前进程，macOS 安装后重启客户端）。
#[tauri::command]
pub async fn updater_install_cached(
    app: AppHandle,
    user_id: String,
    version: String,
) -> Result<(), String> {
    let dir = cache_dir()?;
    let info = cached_info_for(&dir, &version)
        .ok_or_else(|| "未找到已下载的安装包，请重新下载".to_string())?;
    let manifest =
        read_manifest(&dir).ok_or_else(|| "升级包缓存信息缺失，请重新下载".to_string())?;
    let bytes = fs::read(&info.path).map_err(|error| {
        discard_cached_update(&dir, &manifest);
        format!("读取安装包失败：{error}")
    })?;
    if let Err(error) = verify_cached_signature(&bytes, &manifest.signature, UPDATE_PUBKEY) {
        // 缓存损坏时删掉，重试会重新下载
        discard_cached_update(&dir, &manifest);
        return Err(error);
    }

    // 复用官方插件的安装流程（NSIS 参数、退出进程等），但传入磁盘上的字节。
    let updater = app
        .updater_builder()
        .header("X-User-Id", user_id)
        .map_err(|error| format!("设置用户信息失败：{error}"))?
        .build()
        .map_err(|error| format!("初始化更新检查失败：{error}"))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|error| format!("检查更新失败：{error}"))?
    else {
        return Err("当前已是最新版本".to_string());
    };
    if update.version != version {
        return Err(format!(
            "更新版本已变化（{}），请重新检查更新",
            update.version
        ));
    }

    if crate::auto_mode::is_open() {
        return Err("请在退出自动处理模式后安装更新".to_string());
    }
    crate::app_log_info(format!(
        "[app-update] installing cached installer version={} path={}",
        version, info.path
    ));
    update
        .install(&bytes)
        .map_err(|error| format!("启动安装程序失败：{error}"))?;

    // Windows 上 install() 会退出当前进程并由安装器重新拉起；
    // macOS 上只替换磁盘上的 .app，必须自己重启才能运行新版本。
    #[cfg(target_os = "macos")]
    {
        crate::app_log_info("[app-update] macOS 安装完成，重启客户端");
        app.restart();
    }

    #[cfg(not(target_os = "macos"))]
    Ok(())
}

/// 清理已经安装完成的旧缓存，避免安装包一直占磁盘。
#[tauri::command]
pub fn updater_prune_cache(app: AppHandle) -> Result<(), String> {
    let dir = cache_dir()?;
    let current_version = app.package_info().version.to_string();
    let Some(manifest) = read_manifest(&dir) else {
        return Ok(());
    };
    if manifest.version == current_version {
        let _ = fs::remove_file(dir.join(&manifest.file_name));
        let _ = fs::remove_file(dir.join(UPDATE_CACHE_MANIFEST));
    }
    Ok(())
}
