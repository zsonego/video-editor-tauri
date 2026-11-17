use reqwest::{
    blocking::Client,
    header::{
        HeaderMap, HeaderValue, ACCEPT_ENCODING, ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE,
        CONTENT_TYPE, ETAG, IF_RANGE, LAST_MODIFIED, RANGE,
    },
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{self, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::State;

const MEDIA_ROUTE_PREFIX: &str = "/v1/interview-media/";
const MAX_REQUEST_HEADER_BYTES: usize = 64 * 1024;
const MAX_REGISTERED_SOURCES: usize = 1024;
const STREAM_BUFFER_BYTES: usize = 64 * 1024;

#[derive(Clone)]
struct MediaSourceEntry {
    source_url: String,
    sequence: u64,
}

#[derive(Default)]
struct MediaSourceRegistry {
    entries: HashMap<String, MediaSourceEntry>,
    tokens_by_source: HashMap<String, String>,
    sequence: u64,
}

pub(crate) struct InterviewMediaProxyRuntime {
    port: u16,
    secret: String,
    registry: Arc<Mutex<MediaSourceRegistry>>,
    running: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

pub(crate) type InterviewMediaProxyState = Arc<Mutex<Option<InterviewMediaProxyRuntime>>>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InterviewMediaProxyRegistration {
    proxy_url: String,
}

struct ProxyHttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
}

fn validate_source_url(source_url: &str) -> Result<String, String> {
    let source_url = source_url.trim();
    let parsed = reqwest::Url::parse(source_url).map_err(|_| "采访视频地址无效".to_string())?;
    if parsed.scheme() != "https" {
        return Err("采访视频代理仅支持 HTTPS 地址".to_string());
    }
    let host = parsed
        .host_str()
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| "采访视频地址缺少域名".to_string())?;
    if host != "bcebos.com" && !host.ends_with(".bcebos.com") {
        return Err("采访视频代理仅允许百度 BOS 地址".to_string());
    }
    if parsed.port().is_some_and(|port| port != 443) {
        return Err("采访视频代理不允许非 HTTPS 端口".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.fragment().is_some() {
        return Err("采访视频地址包含不支持的认证信息".to_string());
    }
    Ok(source_url.to_string())
}

fn new_proxy_secret(port: u16) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let value = format!("{}:{port}:{now}", std::process::id());
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn source_token(secret: &str, source_url: &str, sequence: u64) -> String {
    let mut hasher = Sha256::new();
    hasher.update(secret.as_bytes());
    hasher.update(sequence.to_le_bytes());
    hasher.update(source_url.as_bytes());
    format!("{:x}", hasher.finalize())
}

fn register_source(
    runtime: &InterviewMediaProxyRuntime,
    source_url: String,
) -> Result<InterviewMediaProxyRegistration, String> {
    let mut registry = runtime
        .registry
        .lock()
        .map_err(|_| "采访视频代理状态不可用".to_string())?;
    if let Some(token) = registry.tokens_by_source.get(&source_url) {
        if registry.entries.contains_key(token) {
            return Ok(InterviewMediaProxyRegistration {
                proxy_url: format!(
                    "http://127.0.0.1:{}{MEDIA_ROUTE_PREFIX}{token}",
                    runtime.port
                ),
            });
        }
    }

    while registry.entries.len() >= MAX_REGISTERED_SOURCES {
        let Some(oldest_token) = registry
            .entries
            .iter()
            .min_by_key(|(_, entry)| entry.sequence)
            .map(|(token, _)| token.clone())
        else {
            break;
        };
        if let Some(removed) = registry.entries.remove(&oldest_token) {
            if registry.tokens_by_source.get(&removed.source_url) == Some(&oldest_token) {
                registry.tokens_by_source.remove(&removed.source_url);
            }
        }
    }

    registry.sequence = registry.sequence.wrapping_add(1).max(1);
    let sequence = registry.sequence;
    let token = source_token(&runtime.secret, &source_url, sequence);
    registry.entries.insert(
        token.clone(),
        MediaSourceEntry {
            source_url: source_url.clone(),
            sequence,
        },
    );
    registry.tokens_by_source.insert(source_url, token.clone());
    Ok(InterviewMediaProxyRegistration {
        proxy_url: format!(
            "http://127.0.0.1:{}{MEDIA_ROUTE_PREFIX}{token}",
            runtime.port
        ),
    })
}

#[tauri::command]
pub(crate) fn register_interview_media_proxy(
    source_url: String,
    state: State<'_, InterviewMediaProxyState>,
) -> Result<InterviewMediaProxyRegistration, String> {
    let source_url = validate_source_url(&source_url)?;
    let runtime = state
        .lock()
        .map_err(|_| "采访视频代理状态不可用".to_string())?;
    let runtime = runtime
        .as_ref()
        .ok_or_else(|| "采访视频代理未启动".to_string())?;
    register_source(runtime, source_url)
}

fn header_end(buffer: &[u8]) -> Option<usize> {
    buffer.windows(4).position(|window| window == b"\r\n\r\n")
}

fn read_http_request(stream: &mut TcpStream) -> Result<ProxyHttpRequest, String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(|error| error.to_string())?;
    let mut buffer = Vec::new();
    let mut chunk = [0_u8; 4096];
    let end = loop {
        let count = stream.read(&mut chunk).map_err(|error| error.to_string())?;
        if count == 0 {
            return Err("请求头不完整".to_string());
        }
        buffer.extend_from_slice(&chunk[..count]);
        if buffer.len() > MAX_REQUEST_HEADER_BYTES {
            return Err("请求头过大".to_string());
        }
        if let Some(end) = header_end(&buffer) {
            break end;
        }
    };

    let text = std::str::from_utf8(&buffer[..end]).map_err(|_| "请求头不是 UTF-8".to_string())?;
    let mut lines = text.lines();
    let request_line = lines.next().ok_or_else(|| "请求行缺失".to_string())?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| "请求方法缺失".to_string())?
        .to_ascii_uppercase();
    let path = parts
        .next()
        .ok_or_else(|| "请求路径缺失".to_string())?
        .split('?')
        .next()
        .unwrap_or_default()
        .to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    Ok(ProxyHttpRequest {
        method,
        path,
        headers,
    })
}

fn status_reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "Proxy Response",
    }
}

fn cors_headers() -> &'static str {
    "Access-Control-Allow-Origin: *\r\n\
Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
Access-Control-Allow-Headers: Range, If-Range, Content-Type\r\n\
Access-Control-Expose-Headers: Content-Type, Content-Length, Content-Range, Accept-Ranges, ETag, Last-Modified\r\n\
Access-Control-Allow-Private-Network: true\r\n\
Cross-Origin-Resource-Policy: cross-origin\r\n\
Timing-Allow-Origin: *\r\n"
}

fn write_simple_response(stream: &mut TcpStream, status: u16, message: &str) -> Result<(), String> {
    let body = if status == 204 { "" } else { message };
    let response = format!(
        "HTTP/1.1 {status} {}\r\n{}Content-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        status_reason(status),
        cors_headers(),
        body.as_bytes().len(),
    );
    stream
        .write_all(response.as_bytes())
        .map_err(|error| error.to_string())
}

fn response_header(headers: &HeaderMap, name: reqwest::header::HeaderName) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn write_stream_chunk(stream: &mut TcpStream, bytes: &[u8], chunked: bool) -> io::Result<()> {
    if chunked {
        write!(stream, "{:X}\r\n", bytes.len())?;
        stream.write_all(bytes)?;
        stream.write_all(b"\r\n")
    } else {
        stream.write_all(bytes)
    }
}

fn stream_upstream_response(
    stream: &mut TcpStream,
    request: &ProxyHttpRequest,
    mut upstream: reqwest::blocking::Response,
) -> Result<(), String> {
    let status = upstream.status().as_u16();
    let upstream_headers = upstream.headers();
    let content_type =
        response_header(upstream_headers, CONTENT_TYPE).unwrap_or_else(|| "video/mp4".to_string());
    let content_length = response_header(upstream_headers, CONTENT_LENGTH);
    let content_range = response_header(upstream_headers, CONTENT_RANGE);
    let accept_ranges = response_header(upstream_headers, ACCEPT_RANGES)
        .or_else(|| matches!(status, 200 | 206).then(|| "bytes".to_string()));
    let etag = response_header(upstream_headers, ETAG);
    let last_modified = response_header(upstream_headers, LAST_MODIFIED);
    let has_body = request.method != "HEAD" && status != 204 && status != 304;
    let chunked = has_body && content_length.is_none();

    let mut response_head = format!(
        "HTTP/1.1 {status} {}\r\n{}Content-Type: {content_type}\r\n",
        status_reason(status),
        cors_headers(),
    );
    if let Some(value) = content_length {
        response_head.push_str(&format!("Content-Length: {value}\r\n"));
    } else if chunked {
        response_head.push_str("Transfer-Encoding: chunked\r\n");
    }
    if let Some(value) = content_range {
        response_head.push_str(&format!("Content-Range: {value}\r\n"));
    }
    if let Some(value) = accept_ranges {
        response_head.push_str(&format!("Accept-Ranges: {value}\r\n"));
    }
    if let Some(value) = etag {
        response_head.push_str(&format!("ETag: {value}\r\n"));
    }
    if let Some(value) = last_modified {
        response_head.push_str(&format!("Last-Modified: {value}\r\n"));
    }
    response_head.push_str("Cache-Control: no-store\r\nConnection: close\r\n\r\n");
    stream
        .write_all(response_head.as_bytes())
        .map_err(|error| error.to_string())?;
    if !has_body {
        return Ok(());
    }

    let mut buffer = vec![0_u8; STREAM_BUFFER_BYTES];
    loop {
        let count = upstream
            .read(&mut buffer)
            .map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        if let Err(error) = write_stream_chunk(stream, &buffer[..count], chunked) {
            if matches!(
                error.kind(),
                io::ErrorKind::BrokenPipe
                    | io::ErrorKind::ConnectionAborted
                    | io::ErrorKind::ConnectionReset
            ) {
                return Ok(());
            }
            return Err(error.to_string());
        }
    }
    if chunked {
        stream
            .write_all(b"0\r\n\r\n")
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn forwarded_header(request: &ProxyHttpRequest, name: &str) -> Option<HeaderValue> {
    request
        .headers
        .get(name)
        .and_then(|value| HeaderValue::from_str(value).ok())
}

fn handle_connection(
    mut stream: TcpStream,
    registry: Arc<Mutex<MediaSourceRegistry>>,
    client: Client,
) {
    let request = match read_http_request(&mut stream) {
        Ok(request) => request,
        Err(error) => {
            let _ = write_simple_response(&mut stream, 400, &error);
            return;
        }
    };

    if request.method == "OPTIONS" && request.path.starts_with(MEDIA_ROUTE_PREFIX) {
        let _ = write_simple_response(&mut stream, 204, "");
        return;
    }
    if !matches!(request.method.as_str(), "GET" | "HEAD") {
        let _ = write_simple_response(&mut stream, 405, "Method not allowed");
        return;
    }
    let token = request
        .path
        .strip_prefix(MEDIA_ROUTE_PREFIX)
        .unwrap_or_default();
    if token.is_empty() || token.contains('/') {
        let _ = write_simple_response(&mut stream, 404, "Media source not found");
        return;
    }
    let source_url = match registry.lock() {
        Ok(registry) => registry
            .entries
            .get(token)
            .map(|entry| entry.source_url.clone()),
        Err(_) => {
            let _ = write_simple_response(&mut stream, 500, "Proxy registry unavailable");
            return;
        }
    };
    let Some(source_url) = source_url else {
        let _ = write_simple_response(&mut stream, 404, "Media source not found");
        return;
    };

    let mut upstream_request = if request.method == "HEAD" {
        client.head(&source_url)
    } else {
        client.get(&source_url)
    }
    .header(ACCEPT_ENCODING, "identity");
    if let Some(value) = forwarded_header(&request, "range") {
        upstream_request = upstream_request.header(RANGE, value);
    }
    if let Some(value) = forwarded_header(&request, "if-range") {
        upstream_request = upstream_request.header(IF_RANGE, value);
    }

    let upstream = match upstream_request.send() {
        Ok(response) => response,
        Err(error) => {
            crate::app_log_error(format!(
                "[interview-media-proxy] upstream request failed token={}: {error}",
                &token[..token.len().min(12)]
            ));
            let status = if error.is_timeout() { 504 } else { 502 };
            let _ = write_simple_response(&mut stream, status, "Media upstream unavailable");
            return;
        }
    };
    let upstream_status = upstream.status().as_u16();
    let range = request
        .headers
        .get("range")
        .map(String::as_str)
        .unwrap_or("full");
    crate::app_log_info(format!(
        "[interview-media-proxy] token={} method={} range={} upstream_status={upstream_status}",
        &token[..token.len().min(12)],
        request.method,
        range,
    ));
    if let Err(error) = stream_upstream_response(&mut stream, &request, upstream) {
        crate::app_log_error(format!(
            "[interview-media-proxy] stream failed token={}: {error}",
            &token[..token.len().min(12)]
        ));
    }
}

fn run_server(
    listener: TcpListener,
    registry: Arc<Mutex<MediaSourceRegistry>>,
    client: Client,
    running: Arc<AtomicBool>,
) {
    while running.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, peer)) if peer.ip().is_loopback() => {
                let registry = registry.clone();
                let client = client.clone();
                let _ = thread::Builder::new()
                    .name("aicut-interview-media-stream".to_string())
                    .spawn(move || handle_connection(stream, registry, client));
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                crate::app_log_error(format!("[interview-media-proxy] accept failed: {error}"));
                break;
            }
        }
    }
}

pub(crate) fn start_interview_media_proxy() -> Result<InterviewMediaProxyRuntime, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("无法启动采访视频代理：{error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("无法读取采访视频代理端口：{error}"))?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("无法配置采访视频代理：{error}"))?;
    let client = Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(30 * 60))
        .tcp_keepalive(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::limited(3))
        .user_agent("AICut-InterviewMediaProxy/1.0")
        .build()
        .map_err(|error| format!("无法初始化采访视频代理客户端：{error}"))?;
    let registry = Arc::new(Mutex::new(MediaSourceRegistry::default()));
    let running = Arc::new(AtomicBool::new(true));
    let thread_registry = registry.clone();
    let thread_running = running.clone();
    let server_thread = thread::Builder::new()
        .name("aicut-interview-media-proxy".to_string())
        .spawn(move || run_server(listener, thread_registry, client, thread_running))
        .map_err(|error| format!("无法启动采访视频代理线程：{error}"))?;
    crate::app_log_info(format!(
        "[interview-media-proxy] listening on 127.0.0.1:{port}"
    ));
    Ok(InterviewMediaProxyRuntime {
        port,
        secret: new_proxy_secret(port),
        registry,
        running,
        thread: Some(server_thread),
    })
}

pub(crate) fn shutdown_interview_media_proxy(runtime: &mut Option<InterviewMediaProxyRuntime>) {
    let Some(active) = runtime.as_mut() else {
        return;
    };
    active.running.store(false, Ordering::SeqCst);
    if let Some(thread) = active.thread.take() {
        let _ = thread.join();
    }
    *runtime = None;
    crate::app_log_info("[interview-media-proxy] stopped");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_https_bos_sources() {
        assert!(validate_source_url(
            "https://aicutx.bj.bcebos.com/aicut/video.mp4?authorization=x"
        )
        .is_ok());
        assert!(validate_source_url("https://bucket.bcebos.com/video.mp4").is_ok());
        assert!(validate_source_url("http://aicutx.bj.bcebos.com/video.mp4").is_err());
        assert!(validate_source_url("https://bcebos.com.evil.test/video.mp4").is_err());
        assert!(validate_source_url("https://127.0.0.1/video.mp4").is_err());
    }

    #[test]
    fn forwards_range_and_streams_partial_content_without_a_file() {
        let upstream_listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream_listener.local_addr().unwrap().port();
        let upstream = thread::spawn(move || {
            let (mut stream, _) = upstream_listener.accept().unwrap();
            let request = read_http_request(&mut stream).unwrap();
            assert_eq!(
                request.headers.get("range").map(String::as_str),
                Some("bytes=2-3")
            );
            stream
                .write_all(
                    b"HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: 2\r\nContent-Range: bytes 2-3/6\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\ncd",
                )
                .unwrap();
        });

        let mut runtime = Some(start_interview_media_proxy().unwrap());
        let active = runtime.as_ref().unwrap();
        let token = "test-range-token".to_string();
        active.registry.lock().unwrap().entries.insert(
            token.clone(),
            MediaSourceEntry {
                source_url: format!("http://127.0.0.1:{upstream_port}/video.mp4"),
                sequence: 1,
            },
        );

        let mut client = TcpStream::connect(("127.0.0.1", active.port)).unwrap();
        client
            .write_all(
                format!(
                    "GET {MEDIA_ROUTE_PREFIX}{token} HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=2-3\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .unwrap();
        let mut response = Vec::new();
        client.read_to_end(&mut response).unwrap();
        let response = String::from_utf8(response).unwrap();
        assert!(response.starts_with("HTTP/1.1 206 Partial Content"));
        assert!(response.contains("Content-Range: bytes 2-3/6"));
        assert!(response.ends_with("\r\n\r\ncd"));
        upstream.join().unwrap();
        shutdown_interview_media_proxy(&mut runtime);
    }
}
