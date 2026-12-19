//! MobileCLIP2-S2 text encoder: CLIP BPE tokenizer and `mobileclip2_s2_text.onnx`.
//! Follows OpenAI CLIP's simple tokenizer: lower-case, byte-level BPE with `</w>`,
//! BOS `<|startoftext|>`, EOS `<|endoftext|>`, zero padding, context length 77.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use ort::session::Session;
use ort::value::Tensor;

use crate::{open_session, DetectorError};

const CONTEXT_LENGTH: usize = 77;
const BOS: i64 = 49406;
const EOS: i64 = 49407;

#[derive(Debug)]
struct ClipTokenizer {
    vocab: HashMap<String, i64>,
    ranks: HashMap<(String, String), usize>,
    byte_chars: [char; 256],
}

/// Maps bytes to printable unicode characters exactly as CLIP's `bytes_to_unicode`.
fn bytes_to_unicode() -> [char; 256] {
    let mut table = [' '; 256];
    let mut bs = Vec::with_capacity(256);
    for range in [(b'!', b'~'), (0xA1, 0xAC), (0xAE, 0xFF)] {
        for byte in range.0..=range.1 {
            bs.push(byte);
        }
    }
    let mut cs: Vec<char> = bs.iter().map(|&b| b as char).collect();
    let mut n = 0u32;
    for b in 0u32..=255 {
        if !bs.iter().any(|&x| x as u32 == b) {
            bs.push(b as u8);
            cs.push(char::from_u32(256 + n).expect("unicode scalar"));
            n += 1;
        }
    }
    for (b, c) in bs.into_iter().zip(cs) {
        table[b as usize] = c;
    }
    table
}

impl ClipTokenizer {
    fn from_parts(vocab_text: &str, merges_text: &str) -> Result<Self, DetectorError> {
        let vocab: HashMap<String, i64> = serde_json::from_str(vocab_text)
            .map_err(|e| DetectorError::Failed(format!("vocab.json: {e}")))?;
        if vocab.get("<|startoftext|>") != Some(&BOS) || vocab.get("<|endoftext|>") != Some(&EOS) {
            return Err(DetectorError::Failed("vocab.json: CLIP special tokens".into()));
        }
        let mut ranks = HashMap::new();
        for line in merges_text.lines().skip(1) {
            let line = line.trim_end();
            if line.is_empty() {
                continue;
            }
            let Some((left, right)) = line.split_once(' ') else {
                return Err(DetectorError::Failed("merges.txt: invalid line".into()));
            };
            let next = ranks.len();
            ranks.insert((left.to_string(), right.to_string()), next);
        }
        if ranks.is_empty() {
            return Err(DetectorError::Failed("merges.txt: empty".into()));
        }
        Ok(Self { vocab, ranks, byte_chars: bytes_to_unicode() })
    }

    fn from_dir(dir: &Path) -> Result<Self, DetectorError> {
        let vocab = std::fs::read_to_string(dir.join("vocab.json"))
            .map_err(|_| DetectorError::Unavailable("vocab.json".into()))?;
        let merges = std::fs::read_to_string(dir.join("merges.txt"))
            .map_err(|_| DetectorError::Unavailable("merges.txt".into()))?;
        Self::from_parts(&vocab, &merges)
    }

    fn bpe(&self, token: &str) -> Result<Vec<String>, DetectorError> {
        let mut word: Vec<String> = token.chars().map(|c| c.to_string()).collect();
        if word.is_empty() {
            return Ok(Vec::new());
        }
        if let Some(last) = word.last_mut() {
            last.push_str("</w>");
        }
        while word.len() > 1 {
            let mut best: Option<(usize, usize)> = None;
            for i in 0..word.len() - 1 {
                if let Some(&rank) = self.ranks.get(&(word[i].clone(), word[i + 1].clone())) {
                    if best.is_none_or(|(_, best_rank)| rank < best_rank) {
                        best = Some((i, rank));
                    }
                }
            }
            let Some((_, best_rank)) = best else { break };
            let mut next = Vec::with_capacity(word.len());
            let mut i = 0;
            while i < word.len() {
                if i + 1 < word.len()
                    && self.ranks.get(&(word[i].clone(), word[i + 1].clone())) == Some(&best_rank)
                {
                    next.push(format!("{}{}", word[i], word[i + 1]));
                    i += 2;
                } else {
                    next.push(word[i].clone());
                    i += 1;
                }
            }
            word = next;
        }
        Ok(word)
    }

    fn chunks(lowered: &str) -> Vec<&str> {
        let mut out = Vec::new();
        let mut at = 0;
        let bytes = lowered.as_bytes();
        while at < lowered.len() {
            let rest = &lowered[at..];
            if let Some(token) = ["<|startoftext|>", "<|endoftext|>"].into_iter().find(|t| rest.starts_with(t)) {
                out.push(token);
                at += token.len();
                continue;
            }
            let Some(ch) = rest.chars().next() else { break };
            if ch.is_whitespace() {
                at += ch.len_utf8();
                continue;
            }
            if ch == '\'' {
                if let Some(contract) = ["'s", "'t", "'re", "'ve", "'m", "'ll", "'d"]
                    .into_iter()
                    .find(|c| rest.starts_with(c))
                {
                    out.push(contract);
                    at += contract.len();
                    continue;
                }
            }
            let mut end = at + ch.len_utf8();
            let mut next;
            while end < lowered.len() {
                next = lowered[end..].chars().next().expect("char boundary");
                let take = if ch.is_alphabetic() {
                    next.is_alphabetic()
                } else if ch.is_numeric() {
                    false
                } else {
                    !next.is_whitespace() && !next.is_alphabetic() && !next.is_numeric()
                };
                if !take {
                    break;
                }
                end += next.len_utf8();
            }
            let _ = bytes;
            out.push(&lowered[at..end]);
            at = end;
        }
        out
    }

    fn encode(&self, text: &str) -> Result<Vec<i64>, DetectorError> {
        let lowered: String = text.trim().to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ");
        let mut ids = vec![BOS];
        for chunk in Self::chunks(&lowered) {
            if chunk == "<|startoftext|>" {
                ids.push(BOS);
                continue;
            }
            if chunk == "<|endoftext|>" {
                ids.push(EOS);
                continue;
            }
            if ids.len() >= CONTEXT_LENGTH - 1 {
                break;
            }
            let mapped: String = chunk.bytes().map(|b| self.byte_chars[b as usize]).collect();
            for piece in self.bpe(&mapped)? {
                let id = *self.vocab.get(&piece)
                    .ok_or_else(|| DetectorError::Failed(format!("vocab.json: missing token {piece:?}")))?;
                ids.push(id);
                if ids.len() >= CONTEXT_LENGTH - 1 {
                    break;
                }
            }
        }
        if ids.len() >= CONTEXT_LENGTH {
            ids.truncate(CONTEXT_LENGTH - 1);
        }
        ids.push(EOS);
        ids.resize(CONTEXT_LENGTH, 0);
        Ok(ids)
    }
}

pub struct TextEncoder {
    tokenizer: ClipTokenizer,
    session: Mutex<Session>,
    dim: usize,
}

impl TextEncoder {
    pub fn open(dir: &Path) -> Result<Self, DetectorError> {
        let tokenizer = ClipTokenizer::from_dir(dir)?;
        let bytes = std::fs::read(dir.join("mobileclip2_s2_text.onnx"))
            .map_err(|_| DetectorError::Unavailable("mobileclip2_s2_text.onnx".into()))?;
        let session = Mutex::new(open_session(&bytes)?);
        Ok(Self { tokenizer, session, dim: 512 })
    }

    pub fn tokenize(&self, text: &str) -> Result<Vec<i64>, DetectorError> {
        self.tokenizer.encode(text)
    }

    /// L2-normalized text embedding in MobileCLIP2-S2's shared 512-d image space.
    pub fn embed(&self, text: &str) -> Result<Vec<f32>, DetectorError> {
        if text.trim().is_empty() {
            return Err(DetectorError::Failed("text is blank".into()));
        }
        let ids = self.tokenizer.encode(text)?;
        let tensor = Tensor::from_array(([1usize, CONTEXT_LENGTH], ids))
            .map_err(|_| DetectorError::Failed("text input".into()))?;
        let mut session = self.session.lock().map_err(|_| DetectorError::Failed("text lock".into()))?;
        let outputs = session.run(ort::inputs![tensor]).map_err(|_| DetectorError::Failed("text inference".into()))?;
        let values = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|_| DetectorError::Failed("text output".into()))?
            .1;
        if values.len() != self.dim || values.iter().any(|value| !value.is_finite()) {
            return Err(DetectorError::Failed("text output shape".into()));
        }
        let norm = values.iter().map(|value| value * value).sum::<f32>().sqrt();
        if norm <= 0.0 {
            return Err(DetectorError::Failed("text norm".into()));
        }
        Ok(values.iter().map(|value| value / norm).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_tokenizer_matches_reference_for_ascii_words() {
        // Minimal CLIP vocabulary covering the tokens of "a cat".
        let mut vocab = HashMap::new();
        for (i, token) in ["a", "c", "t</w>", "a</w>", "at</w>", "cat</w>"].iter().enumerate() {
            vocab.insert((*token).to_string(), i as i64);
        }
        vocab.insert("<|startoftext|>".into(), BOS);
        vocab.insert("<|endoftext|>".into(), EOS);
        let merges = "#version: 0.2\nc a\na t</w>\nca t</w>\n";
        let tok = ClipTokenizer::from_parts(&serde_json::to_string(&vocab).unwrap(), merges).unwrap();
        let ids = tok.encode("a cat").unwrap();
        assert_eq!(ids[0], BOS);
        assert_eq!(ids[1], vocab["a</w>"]);
        assert_eq!(ids[2], vocab["cat</w>"]);
        assert_eq!(ids[3], EOS);
        assert!(ids[4..].iter().all(|&id| id == 0));
    }

    #[test]
    fn bytes_to_unicode_matches_clip_prefix() {
        let table = bytes_to_unicode();
        assert_eq!(table[b'!' as usize], '!');
        assert_eq!(table[b'~' as usize], '~');
        assert_eq!(table[0xA1], '\u{a1}');
        assert_eq!(table[0xAD], '\u{0143}');
        assert_eq!(table[0x20], '\u{0120}');
    }
}
