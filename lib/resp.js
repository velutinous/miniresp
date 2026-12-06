// RESP — the REdis Serialization Protocol, from scratch. Zero deps, browser-safe.
//
// RESP2 (https://redis.io/docs/latest/develop/reference/protocol-spec/) frames every
// value with a one-byte type prefix and a \r\n terminator:
//
//   +OK\r\n                 simple string
//   -ERR message\r\n        error
//   :1000\r\n               integer
//   $5\r\nhello\r\n         bulk string (length-prefixed; $-1 is a null bulk)
//   *2\r\n...\r\n...        array (*-1 is a null array)
//
// RESP3 adds null (_), double (,), boolean (#t/#f), map (%), set (~) and push (>).
// This module encodes and decodes both. Everything works on Uint8Array so the same
// code parses commands on the server and runs in the browser demo.

const te = new TextEncoder();
const td = new TextDecoder();
const CR = 13, LF = 10;

// ---- a growable byte buffer for encoding ----
class Out {
  constructor() { this.buf = new Uint8Array(256); this.len = 0; }
  _ensure(n) {
    if (this.len + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + n) cap *= 2;
    const b = new Uint8Array(cap); b.set(this.buf.subarray(0, this.len)); this.buf = b;
  }
  push(bytes) { this._ensure(bytes.length); this.buf.set(bytes, this.len); this.len += bytes.length; }
  str(s) { this.push(te.encode(s)); }
  crlf() { this._ensure(2); this.buf[this.len++] = CR; this.buf[this.len++] = LF; }
  take() { return this.buf.subarray(0, this.len); }
}

/** A marker so callers can emit RESP types that don't map to a plain JS value. */
export const RESP = {
  simple: (s) => ({ $resp: "simple", value: s }),
  error: (s) => ({ $resp: "error", value: s }),
  bulk: (s) => ({ $resp: "bulk", value: s }),       // force bulk string (even for null)
  verbatim: (fmt, s) => ({ $resp: "verbatim", fmt, value: s }),
  double: (n) => ({ $resp: "double", value: n }),
  bool: (b) => ({ $resp: "bool", value: b }),
  bignum: (s) => ({ $resp: "bignum", value: s }),
  push: (arr) => ({ $resp: "push", value: arr }),
  map: (entries) => ({ $resp: "map", value: entries }), // entries: [[k,v],...]
  set: (arr) => ({ $resp: "set", value: arr }),
  null: () => ({ $resp: "null" }),
};

function encodeInto(out, v, resp3) {
  if (v && typeof v === "object" && v.$resp) return encodeTagged(out, v, resp3);
  if (v === null || v === undefined) {
    if (resp3) { out.str("_"); out.crlf(); } else { out.str("$-1"); out.crlf(); }
    return;
  }
  if (typeof v === "string") { encodeBulk(out, v); return; }
  if (typeof v === "number") {
    if (Number.isInteger(v)) { out.str(":" + v); out.crlf(); }
    else encodeTagged(out, RESP.double(v), resp3);
    return;
  }
  if (typeof v === "boolean") { encodeTagged(out, RESP.bool(v), resp3); return; }
  if (v instanceof Uint8Array) { encodeBulkBytes(out, v); return; }
  if (Array.isArray(v)) {
    out.str("*" + v.length); out.crlf();
    for (const item of v) encodeInto(out, item, resp3);
    return;
  }
  throw new TypeError("cannot encode value of type " + typeof v);
}

function encodeBulk(out, s) { encodeBulkBytes(out, te.encode(s)); }
function encodeBulkBytes(out, bytes) {
  out.str("$" + bytes.length); out.crlf(); out.push(bytes); out.crlf();
}

function encodeTagged(out, v, resp3) {
  switch (v.$resp) {
    case "simple": out.str("+" + v.value); out.crlf(); return;
    case "error": out.str("-" + v.value); out.crlf(); return;
    case "bulk":
      if (v.value == null) { out.str(resp3 ? "_" : "$-1"); out.crlf(); return; }
      encodeBulk(out, String(v.value)); return;
    case "null": out.str(resp3 ? "_" : "$-1"); out.crlf(); return;
    case "double": {
      if (!resp3) return encodeBulk(out, formatDouble(v.value));
      out.str("," + formatDouble(v.value)); out.crlf(); return;
    }
    case "bool":
      if (!resp3) { out.str(":" + (v.value ? 1 : 0)); out.crlf(); return; }
      out.str(v.value ? "#t" : "#f"); out.crlf(); return;
    case "bignum":
      if (!resp3) return encodeBulk(out, String(v.value));
      out.str("(" + v.value); out.crlf(); return;
    case "verbatim":
      if (!resp3) return encodeBulk(out, v.value);
      { const b = te.encode(v.fmt + ":" + v.value); out.str("=" + b.length); out.crlf(); out.push(b); out.crlf(); return; }
    case "map": {
      const entries = v.value;
      if (!resp3) { out.str("*" + entries.length * 2); out.crlf(); for (const [k, val] of entries) { encodeInto(out, k, resp3); encodeInto(out, val, resp3); } return; }
      out.str("%" + entries.length); out.crlf();
      for (const [k, val] of entries) { encodeInto(out, k, resp3); encodeInto(out, val, resp3); }
      return;
    }
    case "set": {
      const arr = v.value;
      out.str((resp3 ? "~" : "*") + arr.length); out.crlf();
      for (const item of arr) encodeInto(out, item, resp3);
      return;
    }
    case "push": {
      const arr = v.value;
      out.str((resp3 ? ">" : "*") + arr.length); out.crlf();
      for (const item of arr) encodeInto(out, item, resp3);
      return;
    }
    default: throw new TypeError("unknown RESP tag " + v.$resp);
  }
}

function formatDouble(n) {
  if (n === Infinity) return "inf";
  if (n === -Infinity) return "-inf";
  if (Number.isNaN(n)) return "nan";
  return String(n);
}

/** Encode any value as a RESP reply. Pass {resp3:true} for RESP3 framing. */
export function encode(value, { resp3 = false } = {}) {
  const out = new Out();
  encodeInto(out, value, resp3);
  return out.take();
}

/** Encode a command the way a client sends it: an array of bulk strings. */
export function encodeCommand(args) {
  const out = new Out();
  out.str("*" + args.length); out.crlf();
  for (const a of args) encodeBulkBytes(out, a instanceof Uint8Array ? a : te.encode(String(a)));
  return out.take();
}

// ---- decoding ----
function findCRLF(buf, start) {
  for (let i = start; i + 1 < buf.length; i++) if (buf[i] === CR && buf[i + 1] === LF) return i;
  return -1;
}

/**
 * Decode one RESP value from the front of `buf`.
 * Returns { value, bytesUsed } or null if the buffer is incomplete.
 */
export function decode(buf) {
  const r = decodeAt(buf, 0);
  if (!r) return null;
  return { value: r.value, bytesUsed: r.next };
}

function decodeAt(buf, pos) {
  if (pos >= buf.length) return null;
  const type = buf[pos];
  const eol = findCRLF(buf, pos + 1);
  if (eol === -1 && type !== 0x24 && type !== 0x3d) return null; // need the header line
  const line = eol === -1 ? "" : td.decode(buf.subarray(pos + 1, eol));

  switch (type) {
    case 0x2b: return { value: RESP.simple(line), next: eol + 2 };            // +
    case 0x2d: return { value: RESP.error(line), next: eol + 2 };             // -
    case 0x3a: return { value: Number(line), next: eol + 2 };                 // :
    case 0x5f: return { value: null, next: eol + 2 };                         // _ (RESP3 null)
    case 0x23: return { value: line === "t", next: eol + 2 };                 // # boolean
    case 0x2c: return { value: parseDouble(line), next: eol + 2 };            // , double
    case 0x28: return { value: RESP.bignum(line), next: eol + 2 };            // ( big number
    case 0x24: case 0x3d: {                                                   // $ bulk, = verbatim
      if (eol === -1) return null;
      const n = Number(line);
      if (n === -1) return { value: null, next: eol + 2 };
      const start = eol + 2, end = start + n;
      if (end + 2 > buf.length) return null;
      const bytes = buf.subarray(start, end);
      const value = type === 0x3d ? verbatimValue(bytes) : td.decode(bytes);
      return { value, next: end + 2 };
    }
    case 0x2a: case 0x7e: case 0x3e: {                                        // * array, ~ set, > push
      const n = Number(line);
      if (n === -1) return { value: null, next: eol + 2 };
      let p = eol + 2; const items = [];
      for (let i = 0; i < n; i++) {
        const el = decodeAt(buf, p);
        if (!el) return null;
        items.push(el.value); p = el.next;
      }
      return { value: items, next: p };
    }
    case 0x25: {                                                             // % map
      const n = Number(line);
      let p = eol + 2; const entries = [];
      for (let i = 0; i < n; i++) {
        const k = decodeAt(buf, p); if (!k) return null; p = k.next;
        const v = decodeAt(buf, p); if (!v) return null; p = v.next;
        entries.push([k.value, v.value]);
      }
      return { value: RESP.map(entries), next: p };
    }
    default:
      throw new Error("unknown RESP type byte 0x" + type.toString(16));
  }
}

function parseDouble(s) {
  if (s === "inf") return Infinity;
  if (s === "-inf") return -Infinity;
  if (s === "nan") return NaN;
  return Number(s);
}
function verbatimValue(bytes) {
  const s = td.decode(bytes);
  return s.length > 4 && s[3] === ":" ? s.slice(4) : s;
}

export const decodeText = (bytes) => td.decode(bytes);
export const encodeText = (s) => te.encode(s);
