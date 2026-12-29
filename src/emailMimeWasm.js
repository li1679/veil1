import { bytesToBinaryString, parseHeaders } from './emailParserSource.js';

const MAX_REUSED_BYTES = 4 * 1024 * 1024;
const MAX_WASM_BYTES = 32 * 1024 * 1024;
// Part in rust/email-mime/src/index.rs: start, header_end, body, end, next.
const STRIDE = 5;
const NEXT = 4;
let wasmModule;
let kernel;

export function configureEmailMimeWasm(module) {
  wasmModule = module;
  kernel = undefined;
}

function withBuffer(raw, read) {
  if (!wasmModule) return undefined;
  const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw)
    : ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
    : null;
  if (!bytes?.length || bytes.length > MAX_WASM_BYTES) return undefined;

  // Wasm pages never shrink. Don't pin a large message's high-water mark
  // in the isolate for subsequent small messages.
  const wasm = bytes.length > MAX_REUSED_BYTES
    ? new WebAssembly.Instance(wasmModule).exports
    : (kernel ??= new WebAssembly.Instance(wasmModule).exports);
  const handle = wasm.mime_alloc(bytes.length);
  try {
    const ptr = wasm.mime_bytes(handle);
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
    return read({ wasm, handle, ptr, bytes });
  } finally {
    wasm.mime_dealloc(handle);
  }
}

// Synchronous visit only. Any bytes returned to the caller must be detached
// from the arena via slice(); body text is decoded directly from the view.
export function withEmailMimeBytes(raw, read) {
  return withBuffer(raw, (source) => {
    const { wasm, handle } = source;
    const table = wasm.mime_index(handle);
    if (!table) throw new RangeError('MIME part or nesting limit exceeded');
    // Obtain views *after* indexing because the index can grow Wasm memory.
    const memory = wasm.memory.buffer;
    const count = new Uint32Array(memory, table, STRIDE)[NEXT];
    source.index = new Uint32Array(memory, table, count * STRIDE);
    return read(entityAt(source, 0));
  });
}

function entityAt(source, i) {
  const { index, bytes } = source;
  const start = index[i];
  const headEnd = index[i + 1];
  const offset = index[i + 2];
  const length = index[i + 3] - offset;
  const nested = i !== 0;
  const headers = parseHeaders(bytes.subarray(start, headEnd));
  return {
    headers,
    range: { offset, length, nested },
    decode: (encoding) => decode(source, offset, length, encoding, nested),
    htmlSource: () => readRawHtml(bytes.subarray(offset, offset + length), nested),
    *children() {
      const end = index[i + NEXT] * STRIDE;
      for (let child = i + STRIDE; child < end; child = index[child + NEXT] * STRIDE) {
        yield entityAt(source, child);
      }
    },
  };
}

function readRawHtml(bytes, nested) {
  // A bare '<' is common in Content-ID headers. Every HTML recovery rule
  // requires a closing tag, so skip building a multi-MiB binary string here.
  for (let i = bytes.indexOf(60); i !== -1; i = bytes.indexOf(60, i + 1)) {
    if (bytes[i + 1] === 47) return binaryString(bytes, nested);
  }
  return '';
}

function binaryString(bytes, nested) {
  const raw = bytesToBinaryString(bytes);
  return nested ? raw.replace(/\r\n/g, '\n') : raw;
}

function decode(source, offset, length, encoding, nested) {
  const { wasm, handle, ptr, bytes } = source;
  const codec = encoding === 'base64' ? 1 : encoding === 'quoted-printable' ? 2 : 0;
  if (!codec && !nested) return bytes.subarray(offset, offset + length);
  const written = wasm.mime_decode(handle, offset, length, codec, nested);
  if (written === -1) {
    return new TextEncoder().encode(binaryString(bytes.subarray(offset, offset + length), nested));
  }
  if (written < 0) throw new RangeError('Invalid MIME byte range');
  return new Uint8Array(wasm.memory.buffer, ptr + offset, written);
}

// R2 already supplied the encoded body, so do not parse it as a new EML.
export function decodeMimeRange(raw, { encoding, nested }) {
  return withBuffer(raw, (source) => decode(source, 0, source.bytes.length, encoding, nested).slice());
}
