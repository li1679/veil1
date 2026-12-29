use crate::is_js_space;
use std::borrow::Cow;

// 320 KiB at most for the entire index. Keep malformed, deeply nested
// messages from exhausting the Wasm stack or repeatedly scanning the body.
const MAX_PARTS: usize = 16_384;
const MAX_DEPTH: usize = 64;

// JS sees five little-endian u32 words. The subtree occupies [i, next),
// so a reader can jump over a whole alternative without copying any bytes.
#[repr(C)]
pub struct Part {
    start: u32,
    header_end: u32,
    body: u32,
    end: u32,
    next: u32,
}

pub fn build(input: &[u8], parts: &mut Vec<Part>) -> bool {
    parts.clear();
    visit(input, 0, 0, parts)
}

fn visit(input: &[u8], start: usize, depth: usize, parts: &mut Vec<Part>) -> bool {
    if depth > MAX_DEPTH || parts.len() >= MAX_PARTS {
        return false;
    }
    let (head_end, body_start) = header_bounds(input, depth != 0);
    let current = parts.len();
    parts.push(Part {
        start: start as u32,
        header_end: (start + head_end) as u32,
        body: (start + body_start) as u32,
        end: (start + input.len()) as u32,
        next: 0,
    });

    let kind = content_type(&input[..head_end]);
    let body = &input[body_start..];
    let base = start + body_start;
    let ok = if starts_with(&kind, b"multipart/") {
        boundary(&kind).is_none_or(|key| multipart(body, key, base, depth, parts))
    } else if starts_with(&kind, b"message/rfc822")
        && !starts_with(&kind, b"message/rfc822-headers")
    {
        visit(body, base, depth + 1, parts)
    } else {
        true
    };
    parts[current].next = parts.len() as u32;
    ok
}

fn header_bounds(bytes: &[u8], nested: bool) -> (usize, usize) {
    // Preserve the original reader's CRLF preference on the envelope. Inner
    // parts historically used LF-normalized text; index raw offsets instead.
    let mut fallback = (0, 0);
    for (pos, &byte) in bytes.iter().enumerate() {
        if byte != b'\n' {
            continue;
        }
        let crlf = pos > 0 && bytes[pos - 1] == b'\r';
        let after = &bytes[pos + 1..];
        if (nested || crlf) && after.starts_with(b"\r\n") {
            return (pos - usize::from(crlf), pos + 3);
        }
        if after.starts_with(b"\n") {
            if nested {
                return (pos - usize::from(crlf), pos + 2);
            }
            if fallback.1 == 0 {
                fallback = (pos, pos + 2);
            }
        }
    }
    fallback
}

fn multipart(body: &[u8], key: &[u8], base: usize, depth: usize, parts: &mut Vec<Part>) -> bool {
    let mut offset = 0;
    let mut active = None;
    for line in body.split_inclusive(|&byte| byte == b'\n') {
        let line_start = offset;
        offset += line.len();
        let Some(tail) = trim_start(line)
            .strip_prefix(b"--")
            .and_then(|value| value.strip_prefix(key))
        else {
            continue;
        };
        let suffix = tail.strip_prefix(b"--");
        let closing = suffix.is_some();
        if !suffix.unwrap_or(tail).iter().copied().all(is_js_space) {
            continue;
        }
        if let Some(start) = active {
            // CRLF immediately before a delimiter belongs to the delimiter.
            let raw = &body[start..line_start];
            let part = raw
                .strip_suffix(b"\r\n")
                .or_else(|| raw.strip_suffix(b"\n"))
                .unwrap_or(raw);
            if !part.is_empty() && !visit(part, base + start, depth + 1, parts) {
                return false;
            }
        }
        if closing {
            break;
        }
        active = Some(offset);
    }
    true
}

fn starts_with(value: &[u8], prefix: &[u8]) -> bool {
    value
        .get(..prefix.len())
        .is_some_and(|v| v.eq_ignore_ascii_case(prefix))
}

fn trim_start(mut bytes: &[u8]) -> &[u8] {
    while bytes.first().is_some_and(|&byte| is_js_space(byte)) {
        bytes = &bytes[1..];
    }
    bytes
}

fn trim(bytes: &[u8]) -> &[u8] {
    let mut result = trim_start(bytes);
    while result.last().is_some_and(|&byte| is_js_space(byte)) {
        result = &result[..result.len() - 1];
    }
    result
}

fn content_type(headers: &[u8]) -> Cow<'_, [u8]> {
    const HEADER: &[u8] = b"content-type:";
    let mut value = Cow::Borrowed(&[][..]);
    let mut capture = false;
    for raw in headers.split(|&byte| byte == b'\n') {
        let line = raw.strip_suffix(b"\r").unwrap_or(raw);
        if line.first().is_some_and(|&byte| is_js_space(byte)) {
            if capture {
                let folded = value.to_mut();
                folded.push(b' ');
                folded.extend_from_slice(trim(line));
            }
        } else {
            capture = starts_with(line, HEADER);
            if capture {
                value = Cow::Borrowed(trim_start(&line[HEADER.len()..]));
            }
        }
    }
    value
}

fn boundary(content_type: &[u8]) -> Option<&[u8]> {
    const NAME: &[u8] = b"boundary";
    for (index, name) in content_type.windows(NAME.len()).enumerate() {
        if !name.eq_ignore_ascii_case(NAME) {
            continue;
        }
        let tail = trim_start(&content_type[index + NAME.len()..]);
        if let Some(value) = tail.strip_prefix(b"=") {
            let raw = trim_start(value);
            let raw = raw.strip_prefix(b"\"").unwrap_or(raw);
            let end = raw
                .iter()
                .position(|b| matches!(b, b'"' | b';'))
                .unwrap_or(raw.len());
            let key = trim(&raw[..end]);
            if !key.is_empty() {
                return Some(key);
            }
        }
    }
    None
}
