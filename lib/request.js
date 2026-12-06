// Parsing an incoming RESP request (a command) from a byte buffer. Browser-safe
// (no sockets), so the server and the browser demo share it.
import { decodeText } from "./resp.js";

const CR = 13, LF = 10;
function indexOfCRLF(buf, start) { for (let i = start; i + 1 < buf.length; i++) if (buf[i] === CR && buf[i + 1] === LF) return i; return -1; }

/**
 * Parse one request from the front of `buf`.
 * Returns { args, bytesUsed } or null if more bytes are needed.
 * Accepts both the multi-bulk array form (redis-cli, libraries) and the plain
 * inline form (a human typing into a raw socket).
 */
export function parseRequest(buf) {
  if (buf.length === 0) return null;
  if (buf[0] === 0x2a) return parseMultibulk(buf); // '*'
  return parseInline(buf);
}

function parseInline(buf) {
  const eol = indexOfCRLF(buf, 0);
  if (eol === -1) return null;
  const line = decodeText(buf.subarray(0, eol)).trim();
  return { args: line.length ? splitInline(line) : [], bytesUsed: eol + 2 };
}

// Split an inline command, honouring "double" and 'single' quotes like redis-cli.
export function splitInline(line) {
  const out = []; let cur = ""; let q = null; let has = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === q) q = null;
      else if (c === "\\" && q === '"' && i + 1 < line.length) cur += line[++i];
      else cur += c;
    } else if (c === '"' || c === "'") { q = c; has = true; }
    else if (c === " " || c === "\t") { if (has) { out.push(cur); cur = ""; has = false; } }
    else { cur += c; has = true; }
  }
  if (has) out.push(cur);
  return out;
}

function parseMultibulk(buf) {
  const eol = indexOfCRLF(buf, 0);
  if (eol === -1) return null;
  const count = Number(decodeText(buf.subarray(1, eol)));
  let p = eol + 2;
  const args = [];
  for (let i = 0; i < count; i++) {
    if (p >= buf.length) return null;
    if (buf[p] !== 0x24) throw new Error("Protocol error: expected '$', got '" + String.fromCharCode(buf[p]) + "'");
    const le = indexOfCRLF(buf, p + 1);
    if (le === -1) return null;
    const n = Number(decodeText(buf.subarray(p + 1, le)));
    const start = le + 2, end = start + n;
    if (end + 2 > buf.length) return null;
    args.push(decodeText(buf.subarray(start, end)));
    p = end + 2;
  }
  return { args, bytesUsed: p };
}
