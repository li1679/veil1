use crate::is_js_space;

pub fn decode(bytes: &mut [u8], encoding: u32, nested: bool) -> i32 {
    match encoding {
        1 => decode_base64(bytes),
        2 => {
            let len = compact(bytes, true, nested);
            decode_qp(&mut bytes[..len]) as i32
        }
        _ if nested => compact(bytes, false, true) as i32,
        _ => bytes.len() as i32,
    }
}

// Soft breaks can occur between the two hex digits of a quoted escape.
// Join lines first, then decode hex pairs in the same buffer.
fn compact(bytes: &mut [u8], qp: bool, nested: bool) -> usize {
    let mut read = 0;
    let mut written = 0;
    while read < bytes.len() {
        if qp && bytes[read] == b'=' {
            if bytes[read..].starts_with(b"=\r\n") {
                read += 3;
                continue;
            }
            if bytes[read..].starts_with(b"=\n") {
                read += 2;
                continue;
            }
        }
        if nested && bytes[read..].starts_with(b"\r\n") {
            read += 1;
        }
        bytes[written] = bytes[read];
        written += 1;
        read += 1;
    }
    written
}

fn hex(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn decode_qp(bytes: &mut [u8]) -> usize {
    let mut read = 0;
    let mut written = 0;
    while read < bytes.len() {
        if bytes[read] == b'='
            && read + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex(bytes[read + 1]), hex(bytes[read + 2]))
        {
            bytes[written] = hi * 16 + lo;
            written += 1;
            read += 3;
            continue;
        }
        bytes[written] = bytes[read];
        read += 1;
        written += 1;
    }
    written
}

const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64: [u8; 256] = {
    let mut table = [0xff; 256];
    let mut i = 0;
    while i < ALPHABET.len() {
        table[ALPHABET[i] as usize] = i as u8;
        i += 1;
    }
    table
};

// Follow atob's unpadded forms; -1 signals malformed input. The bridge then
// uses the original (never modified) EML, not the partially decoded buffer.
fn decode_base64(bytes: &mut [u8]) -> i32 {
    let mut bits = 0;
    let mut accumulator = 0u32;
    let mut pad = 0;
    let mut written = 0;
    for read in 0..bytes.len() {
        let byte = bytes[read];
        let value = BASE64[byte as usize];
        if value == 0xff {
            if is_js_space(byte) {
                continue;
            }
            if byte == b'=' {
                pad += 1;
                continue;
            }
            return -1;
        }
        if pad != 0 {
            return -1;
        }
        accumulator = (accumulator << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes[written] = (accumulator >> bits) as u8;
            written += 1;
        }
    }
    if !matches!((bits, pad), (0, 0) | (4, 0 | 2) | (2, 0 | 1)) {
        return -1;
    }
    written as i32
}
