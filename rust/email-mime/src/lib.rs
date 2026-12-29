//! A synchronous MIME reader. One owned copy of the EML, plus a compact
//! pre-order index. Leaf decoders overwrite only the leaf they consume.
mod index;
mod transfer;

use index::Part;
use std::ptr;

pub struct Message {
    bytes: Vec<u8>,
    parts: Vec<Part>,
}

#[unsafe(no_mangle)]
pub extern "C" fn mime_alloc(len: usize) -> *mut Message {
    Box::into_raw(Box::new(Message {
        bytes: vec![0; len],
        parts: Vec::new(),
    }))
}

// Each handle is owned by one synchronous JS call, from allocation through
// finally. Rust never calls into JS while borrowing the handle or its bytes.

/// # Safety
/// The handle must be live. Write the complete input before calling mime_index.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mime_bytes(handle: *mut Message) -> *mut u8 {
    unsafe { &mut *handle }.bytes.as_mut_ptr()
}

/// # Safety
/// The handle must be live. The table remains valid until the handle is freed
/// or reindexed. A null return means the part/depth budget was exceeded.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mime_index(handle: *mut Message) -> *const Part {
    let message = unsafe { &mut *handle };
    if index::build(&message.bytes, &mut message.parts) {
        message.parts.as_ptr()
    } else {
        ptr::null()
    }
}

/// # Safety
/// The handle must be live. Pass a disjoint range at most once per input.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mime_decode(
    handle: *mut Message,
    offset: usize,
    len: usize,
    encoding: u32,
    nested: bool,
) -> i32 {
    let message = unsafe { &mut *handle };
    let Some(bytes) = message.bytes.get_mut(offset..offset.saturating_add(len)) else {
        return -2;
    };
    transfer::decode(bytes, encoding, nested)
}

/// # Safety
/// Free exactly once. No JS view into the message may outlive this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mime_dealloc(handle: *mut Message) {
    unsafe { drop(Box::from_raw(handle)) };
}

fn is_js_space(byte: u8) -> bool {
    matches!(byte, b'\t'..=b'\r' | b' ' | 0xa0)
}
