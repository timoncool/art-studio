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

/// A link that runs out: requests whose path has `/signed/` are answered until `alive` of them were, then 403.
#[derive(Clone, Copy)]
struct Expiry {
    alive: usize,
}

/// Writes `bytes`, in small pieces with a pause between them when `slow`, so that a test sees a download that is
/// still coming whatever the speed limit in force.
fn send_body(stream: &mut TcpStream, bytes: &[u8], slow: bool) -> std::io::Result<()> {
    if !slow {
        return stream.write_all(bytes);
    }
    for piece in bytes.chunks(65_536) {
        stream.write_all(piece)?;
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    Ok(())
}

fn answer(mut stream: TcpStream, body: &[u8], ranged: bool, slow: bool, heads: &Mutex<Vec<String>>, expiry: Option<Expiry>, signature: Option<&[u8]>) -> std::io::Result<()> {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if stream.read(&mut byte)? == 0 {
            return Ok(());
        }
        head.push(byte[0]);
    }
    let head = String::from_utf8_lossy(&head).to_ascii_lowercase();
    let signed_before = {
        let mut heads = heads.lock().unwrap();
        let before = heads.iter().filter(|head| head.contains("/signed/")).count();
        heads.push(head.clone());
        before
    };
    if expiry.is_some_and(|expiry| head.lines().next().is_some_and(|line| line.contains("/signed/")) && signed_before >= expiry.alive) {
        // the refusal comes after the requests that were let through have been served whole, so a test knows
        // which chunks the download kept
        if expiry.is_some_and(|expiry| expiry.alive > 0) {
            std::thread::sleep(std::time::Duration::from_millis(1500));
        }
        return stream.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    }
    let body = match signature {
        Some(signature) if head.lines().next().is_some_and(|line| line.split(' ').nth(1).is_some_and(|path| path.split(['?', '#']).next().is_some_and(|path| path.ends_with(".sig")))) => signature,
        _ => body,
    };
    let span = header(&head, "range: bytes=").filter(|_| ranged).and_then(|span| {
        let (first, last) = span.split_once('-')?;
        Some((first.parse::<usize>().ok()?, last.parse::<usize>().ok()?.min(body.len().saturating_sub(1))))
    });
    match span {
        Some((first, last)) => {
            let part = &body[first..=last];
            write!(stream, "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {first}-{last}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len(), part.len())?;
            send_body(&mut stream, part, slow)
        }
        None => {
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len())?;
            send_body(&mut stream, body, slow)
        }
    }
}

fn serve_with(body: Vec<u8>, ranged: bool, slow: bool, expiry: Option<Expiry>) -> Served {
    serve_signed_with(body, None, ranged, slow, expiry)
}

fn serve_signed_with(body: Vec<u8>, signature: Option<Vec<u8>>, ranged: bool, slow: bool, expiry: Option<Expiry>) -> Served {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/file.safetensors", listener.local_addr().unwrap());
    let heads = Arc::new(Mutex::new(Vec::new()));
    let seen = heads.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let (body, signature, seen) = (body.clone(), signature.clone(), seen.clone());
            std::thread::spawn(move || {
                let _ = answer(stream, &body, ranged, slow, &seen, expiry, signature.as_deref());
            });
        }
    });
    Served { url, heads }
}

/// Serves `body`, and at any address ending in `.sig` its signature with the tests' key: a catalogue as it is
/// published.
pub(crate) fn serve_signed(body: Vec<u8>) -> Served {
    let signature = crate::families::test_signature(&body).into_bytes();
    serve_signed_with(body, Some(signature), false, false, None)
}

/// Serves `body` on a free loopback port until the test process ends.
pub(crate) fn serve(body: Vec<u8>, ranged: bool) -> Served {
    serve_with(body, ranged, false, None)
}

/// `serve`, writing the body piece by piece with pauses: a download of it takes a while at any speed.
pub(crate) fn serve_slowly(body: Vec<u8>, ranged: bool) -> Served {
    serve_with(body, ranged, true, None)
}

/// Serves `body` with Range support; an address under `/signed/` answers `alive` requests and then 403, as a
/// signed link of a model site does when it runs out. Every other address keeps answering.
pub(crate) fn serve_expiring(body: Vec<u8>, alive: usize) -> Served {
    serve_with(body, true, false, Some(Expiry { alive }))
}
