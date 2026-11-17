//! A loopback HTTP server for the download tests: one body at every path, with or without Range support. It
//! records the head of every request, so a test can see what the downloader sent.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};

pub(crate) struct Served {
    pub(crate) url: String,
    heads: Arc<Mutex<Vec<String>>>,
}

impl Served {
    /// The request heads seen so far, lower-cased.
    pub(crate) fn heads(&self) -> Vec<String> {
        self.heads.lock().unwrap().clone()
    }
}

fn header<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.lines().find_map(|line| line.strip_prefix(name)).map(str::trim)
}

fn answer(mut stream: TcpStream, body: &[u8], ranged: bool, heads: &Mutex<Vec<String>>) -> std::io::Result<()> {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if stream.read(&mut byte)? == 0 {
            return Ok(());
        }
        head.push(byte[0]);
    }
    let head = String::from_utf8_lossy(&head).to_ascii_lowercase();
    heads.lock().unwrap().push(head.clone());
    let span = header(&head, "range: bytes=").filter(|_| ranged).and_then(|span| {
        let (first, last) = span.split_once('-')?;
        Some((first.parse::<usize>().ok()?, last.parse::<usize>().ok()?.min(body.len().saturating_sub(1))))
    });
    match span {
        Some((first, last)) => {
            let part = &body[first..=last];
            write!(stream, "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {first}-{last}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len(), part.len())?;
            stream.write_all(part)
        }
        None => {
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len())?;
            stream.write_all(body)
        }
    }
}

/// Serves `body` on a free loopback port until the test process ends.
pub(crate) fn serve(body: Vec<u8>, ranged: bool) -> Served {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/file.safetensors", listener.local_addr().unwrap());
    let heads = Arc::new(Mutex::new(Vec::new()));
    let seen = heads.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let (body, seen) = (body.clone(), seen.clone());
            std::thread::spawn(move || {
                let _ = answer(stream, &body, ranged, &seen);
            });
        }
    });
    Served { url, heads }
}
