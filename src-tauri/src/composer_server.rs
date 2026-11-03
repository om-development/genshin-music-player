use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::thread;

use tauri::{AppHandle, Manager, Runtime};

pub fn start<R: Runtime>(app: &AppHandle<R>, requested_port: Option<u16>) -> std::io::Result<u16> {
    let root = app
        .path()
        .resource_dir()
        .map_err(std::io::Error::other)?
        .join("composer");
    eprintln!(
        "[composer-server] resource root: {} (exists: {})",
        root.display(),
        root.exists()
    );
    let listener = start_listener(requested_port)?;
    let port = listener.local_addr()?.port();
    eprintln!("[composer-server] listening on 127.0.0.1:{port}");
    thread::Builder::new()
        .name("composer-static".into())
        .spawn(move || {
            for stream in listener.incoming().flatten() {
                let root = root.clone();
                let _ = thread::Builder::new()
                    .name("composer-request".into())
                    .spawn(move || {
                        if let Err(error) = serve(stream, &root) {
                            eprintln!("[composer-server] request handling failed: {error}");
                        }
                    });
            }
        })?;
    Ok(port)
}

fn start_listener(requested_port: Option<u16>) -> std::io::Result<TcpListener> {
    let loopback = IpAddr::V4(Ipv4Addr::LOCALHOST);
    if let Some(port) = requested_port {
        match TcpListener::bind(SocketAddr::new(loopback, port)) {
            Ok(listener) => return Ok(listener),
            Err(error) => {
                eprintln!(
                    "[composer-server] saved port 127.0.0.1:{port} is unavailable ({error}); selecting a new port"
                );
            }
        }
    }
    TcpListener::bind(SocketAddr::new(loopback, 0))
}

fn resolve_file(root: &Path, request_path: &str) -> Result<PathBuf, u16> {
    let path = request_path.split('?').next().unwrap_or("/");
    let relative = path.trim_start_matches('/');
    let relative = relative.strip_prefix("genshinMusic/").unwrap_or(relative);
    if relative.contains('\\') || relative.contains('%') {
        return Err(400);
    }
    let candidate = PathBuf::from(relative);
    if candidate
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(400);
    }

    let file = if relative.is_empty() {
        root.join("index.html")
    } else {
        let exact = root.join(&candidate);
        if exact.is_file() {
            exact
        } else if candidate.extension().is_none() {
            let route = root.join(candidate.with_extension("html"));
            if route.is_file() {
                route
            } else {
                return Err(404);
            }
        } else {
            return Err(404);
        }
    };
    Ok(file)
}

fn serve(mut stream: TcpStream, root: &Path) -> std::io::Result<()> {
    stream.set_read_timeout(Some(std::time::Duration::from_secs(3)))?;
    let mut request = [0u8; 8192];
    let count = stream.read(&mut request)?;
    let request_text = std::str::from_utf8(&request[..count]).unwrap_or("");
    let mut fields = request_text.lines().next().unwrap_or("").split_whitespace();
    let method = fields.next().unwrap_or("");
    let path = fields.next().unwrap_or("/");
    eprintln!("[composer-server] {method} {path}");
    if method != "GET" && method != "HEAD" {
        return respond(&mut stream, 405, "text/plain", b"Method not allowed");
    }
    let file = match resolve_file(root, path) {
        Ok(file) => file,
        Err(status) => {
            eprintln!("[composer-server] rejected {path}: HTTP {status}");
            return respond(&mut stream, status, "text/plain", b"Not found");
        }
    };
    let bytes = match std::fs::read(&file) {
        Ok(bytes) => bytes,
        Err(error) => {
            eprintln!(
                "[composer-server] failed to read request {path} (resolved {}): {error}",
                file.display()
            );
            return respond(&mut stream, 500, "text/plain", b"Internal Error");
        }
    };
    let mime = match file.extension().and_then(|ext| ext.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "gif" => "image/gif",
        _ => "application/octet-stream",
    };
    respond(&mut stream, 200, mime, &bytes)
}

fn respond(stream: &mut TcpStream, status: u16, mime: &str, body: &[u8]) -> std::io::Result<()> {
    let text = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Internal Server Error",
    };
    write!(
        stream,
        "HTTP/1.1 {status} {text}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\nAccess-Control-Allow-Origin: *\r\n\r\n",
        body.len()
    )?;
    stream.write_all(body)
}

#[cfg(test)]
mod tests {
    use super::{resolve_file, start_listener};
    use std::fs;
    use std::net::Ipv4Addr;
    use tempfile::tempdir;

    #[test]
    fn binds_only_loopback_and_reuses_requested_port() {
        let first = start_listener(None).expect("bind loopback listener");
        let port = first.local_addr().unwrap().port();
        assert!(port > 0);
        drop(first);

        let second = start_listener(Some(port)).expect("reuse requested loopback port");
        assert_eq!(second.local_addr().unwrap().ip(), Ipv4Addr::LOCALHOST);
        assert_eq!(second.local_addr().unwrap().port(), port);
    }

    #[test]
    fn occupied_requested_port_returns_error_instead_of_falling_back() {
        let first = start_listener(None).expect("bind loopback listener");
        let port = first.local_addr().unwrap().port();
        let error = start_listener(Some(port)).expect_err("occupied port must fail");
        assert!(matches!(error.kind(), std::io::ErrorKind::AddrInUse));
    }

    #[test]
    fn resolves_root_index_and_existing_assets() {
        let root = tempdir().unwrap();
        fs::create_dir_all(root.path().join("_app/immutable/entry")).unwrap();
        fs::create_dir_all(root.path().join("_app/immutable/assets")).unwrap();
        fs::write(root.path().join("index.html"), "index").unwrap();
        fs::write(root.path().join("_app/immutable/entry/start.js"), "js").unwrap();
        fs::write(root.path().join("_app/immutable/assets/main.css"), "css").unwrap();

        for (url, expected) in [
            ("/genshinMusic/", "index.html"),
            ("/genshinMusic/index.html", "index.html"),
            (
                "/genshinMusic/_app/immutable/entry/start.js",
                "_app/immutable/entry/start.js",
            ),
            (
                "/genshinMusic/_app/immutable/assets/main.css",
                "_app/immutable/assets/main.css",
            ),
        ] {
            assert_eq!(
                resolve_file(root.path(), url).unwrap(),
                root.path().join(expected)
            );
        }
    }

    #[test]
    fn resolves_exported_routes_without_falling_back_for_missing_assets() {
        let root = tempdir().unwrap();
        fs::write(root.path().join("composer.html"), "composer").unwrap();

        assert_eq!(
            resolve_file(root.path(), "/genshinMusic/composer").unwrap(),
            root.path().join("composer.html")
        );
        assert_eq!(
            resolve_file(root.path(), "/genshinMusic/missing.js"),
            Err(404)
        );
        assert_eq!(resolve_file(root.path(), "/genshinMusic/missing"), Err(404));
    }

    #[test]
    fn rejects_traversal_and_encoded_or_windows_separators() {
        let root = tempdir().unwrap();
        assert_eq!(
            resolve_file(root.path(), "/genshinMusic/../secret"),
            Err(400)
        );
        assert_eq!(
            resolve_file(root.path(), "/genshinMusic/%2e%2e/secret"),
            Err(400)
        );
        assert_eq!(
            resolve_file(root.path(), "/genshinMusic/..\\secret"),
            Err(400)
        );
    }
}
