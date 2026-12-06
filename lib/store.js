// An in-memory key/value store and command engine, speaking a useful subset of
// the Redis command set. Pure and dependency-free, so it runs on the server and
// in the browser demo alike. Values returned here are encoded by lib/resp.js.

import { RESP } from "./resp.js";

const OK = RESP.simple("OK");
const err = (msg) => RESP.error(msg);
const WRONGTYPE = err("WRONGTYPE Operation against a key holding the wrong kind of value");

export class Store {
  constructor({ now = () => Date.now() } = {}) {
    this.map = new Map();        // key -> { type, value }
    this.expires = new Map();    // key -> epoch ms
    this.now = now;
  }

  // ---- expiry ----
  _alive(key) {
    const exp = this.expires.get(key);
    if (exp !== undefined && exp <= this.now()) { this.map.delete(key); this.expires.delete(key); return false; }
    return this.map.has(key);
  }
  _entry(key, type) {
    if (!this._alive(key)) return null;
    const e = this.map.get(key);
    if (type && e.type !== type) return WRONGTYPE;
    return e;
  }

  /** Run one command (array of string args). Returns a RESP-encodable value. */
  dispatch(args) {
    if (!args.length) return err("ERR empty command");
    const cmd = String(args[0]).toUpperCase();
    const h = this[`cmd_${cmd}`];
    if (!h) return err(`ERR unknown command '${args[0]}'`);
    try { return h.call(this, args); }
    catch (e) { return err("ERR " + e.message); }
  }

  // ---- connection / server ----
  cmd_PING(a) { return a.length > 1 ? RESP.bulk(a[1]) : RESP.simple("PONG"); }
  cmd_ECHO(a) { need(a, 2); return RESP.bulk(a[1]); }
  cmd_COMMAND() { return []; }
  cmd_SELECT() { return OK; }
  cmd_FLUSHALL() { this.map.clear(); this.expires.clear(); return OK; }
  cmd_FLUSHDB() { return this.cmd_FLUSHALL(); }
  cmd_DBSIZE() { this._sweep(); return this.map.size; }

  // ---- generic keys ----
  cmd_DEL(a) { let n = 0; for (let i = 1; i < a.length; i++) if (this._alive(a[i])) { this.map.delete(a[i]); this.expires.delete(a[i]); n++; } return n; }
  cmd_EXISTS(a) { let n = 0; for (let i = 1; i < a.length; i++) if (this._alive(a[i])) n++; return n; }
  cmd_TYPE(a) { need(a, 2); const e = this._entry(a[1]); return RESP.simple(e && e.type ? e.type : "none"); }
  cmd_KEYS(a) { need(a, 2); const re = globToRegExp(a[1]); const out = []; for (const k of this.map.keys()) if (this._alive(k) && re.test(k)) out.push(k); return out; }
  cmd_EXPIRE(a) { need(a, 3); if (!this._alive(a[1])) return 0; this.expires.set(a[1], this.now() + Number(a[2]) * 1000); return 1; }
  cmd_PEXPIRE(a) { need(a, 3); if (!this._alive(a[1])) return 0; this.expires.set(a[1], this.now() + Number(a[2])); return 1; }
  cmd_TTL(a) { need(a, 2); return this._ttl(a[1], 1000); }
  cmd_PTTL(a) { need(a, 2); return this._ttl(a[1], 1); }
  cmd_PERSIST(a) { need(a, 2); if (this._alive(a[1]) && this.expires.delete(a[1])) return 1; return 0; }
  _ttl(key, div) {
    if (!this._alive(key)) return -2;
    const exp = this.expires.get(key);
    if (exp === undefined) return -1;
    return Math.ceil((exp - this.now()) / div);
  }

  // ---- strings ----
  cmd_SET(a) {
    need(a, 3);
    let ttl;
    for (let i = 3; i < a.length; i++) {
      const opt = String(a[i]).toUpperCase();
      if (opt === "EX") ttl = Number(a[++i]) * 1000;
      else if (opt === "PX") ttl = Number(a[++i]);
      else return err("ERR syntax error");
    }
    this.map.set(a[1], { type: "string", value: String(a[2]) });
    if (ttl !== undefined) this.expires.set(a[1], this.now() + ttl); else this.expires.delete(a[1]);
    return OK;
  }
  cmd_GET(a) { need(a, 2); const e = this._entry(a[1], "string"); if (isErr(e)) return e; return e ? RESP.bulk(e.value) : RESP.null(); }
  cmd_GETSET(a) { need(a, 3); const e = this._entry(a[1], "string"); if (isErr(e)) return e; const old = e ? e.value : null; this.map.set(a[1], { type: "string", value: String(a[2]) }); this.expires.delete(a[1]); return old == null ? RESP.null() : RESP.bulk(old); }
  cmd_APPEND(a) { need(a, 3); const e = this._entry(a[1], "string"); if (isErr(e)) return e; const v = (e ? e.value : "") + a[2]; this.map.set(a[1], { type: "string", value: v }); return v.length; }
  cmd_STRLEN(a) { need(a, 2); const e = this._entry(a[1], "string"); if (isErr(e)) return e; return e ? e.value.length : 0; }
  cmd_SETNX(a) { need(a, 3); if (this._alive(a[1])) return 0; this.map.set(a[1], { type: "string", value: String(a[2]) }); return 1; }
  cmd_MSET(a) { for (let i = 1; i + 1 < a.length; i += 2) { this.map.set(a[i], { type: "string", value: String(a[i + 1]) }); this.expires.delete(a[i]); } return OK; }
  cmd_MGET(a) { const out = []; for (let i = 1; i < a.length; i++) { const e = this._entry(a[i], "string"); out.push(e && !isErr(e) ? RESP.bulk(e.value) : RESP.null()); } return out; }
  cmd_INCR(a) { return this._incrBy(a[1], 1); }
  cmd_DECR(a) { return this._incrBy(a[1], -1); }
  cmd_INCRBY(a) { need(a, 3); return this._incrBy(a[1], Number(a[2])); }
  cmd_DECRBY(a) { need(a, 3); return this._incrBy(a[1], -Number(a[2])); }
  _incrBy(key, by) {
    const e = this._entry(key, "string"); if (isErr(e)) return e;
    const cur = e ? Number(e.value) : 0;
    if (!Number.isFinite(cur) || (e && !/^-?\d+$/.test(e.value))) return err("ERR value is not an integer or out of range");
    const next = cur + by;
    this.map.set(key, { type: "string", value: String(next) });
    return next;
  }

  // ---- lists ----
  _list(key, make) { const e = this._entry(key, "list"); if (isErr(e)) return e; if (e) return e.value; if (!make) return null; const v = []; this.map.set(key, { type: "list", value: v }); return v; }
  cmd_LPUSH(a) { need(a, 3); const l = this._list(a[1], true); if (isErr(l)) return l; for (let i = 2; i < a.length; i++) l.unshift(String(a[i])); return l.length; }
  cmd_RPUSH(a) { need(a, 3); const l = this._list(a[1], true); if (isErr(l)) return l; for (let i = 2; i < a.length; i++) l.push(String(a[i])); return l.length; }
  cmd_LLEN(a) { need(a, 2); const l = this._list(a[1]); if (isErr(l)) return l; return l ? l.length : 0; }
  cmd_LPOP(a) { need(a, 2); const l = this._list(a[1]); if (isErr(l)) return l; if (!l || !l.length) return RESP.null(); const v = l.shift(); this._gc(a[1], l); return RESP.bulk(v); }
  cmd_RPOP(a) { need(a, 2); const l = this._list(a[1]); if (isErr(l)) return l; if (!l || !l.length) return RESP.null(); const v = l.pop(); this._gc(a[1], l); return RESP.bulk(v); }
  cmd_LINDEX(a) { need(a, 3); const l = this._list(a[1]); if (isErr(l)) return l; if (!l) return RESP.null(); const i = norm(Number(a[2]), l.length); return i >= 0 && i < l.length ? RESP.bulk(l[i]) : RESP.null(); }
  cmd_LRANGE(a) {
    need(a, 4); const l = this._list(a[1]); if (isErr(l)) return l; if (!l) return [];
    let [s, e] = [norm(Number(a[2]), l.length), norm(Number(a[3]), l.length)];
    if (s < 0) s = 0; if (e >= l.length) e = l.length - 1;
    const out = []; for (let i = s; i <= e; i++) out.push(l[i]); return out;
  }
  _gc(key, l) { if (l.length === 0) { this.map.delete(key); this.expires.delete(key); } }

  // ---- hashes ----
  _hash(key, make) { const e = this._entry(key, "hash"); if (isErr(e)) return e; if (e) return e.value; if (!make) return null; const v = new Map(); this.map.set(key, { type: "hash", value: v }); return v; }
  cmd_HSET(a) { need(a, 4); const h = this._hash(a[1], true); if (isErr(h)) return h; let added = 0; for (let i = 2; i + 1 < a.length; i += 2) { if (!h.has(a[i])) added++; h.set(a[i], String(a[i + 1])); } return added; }
  cmd_HGET(a) { need(a, 3); const h = this._hash(a[1]); if (isErr(h)) return h; if (!h || !h.has(a[2])) return RESP.null(); return RESP.bulk(h.get(a[2])); }
  cmd_HDEL(a) { need(a, 3); const h = this._hash(a[1]); if (isErr(h)) return h; if (!h) return 0; let n = 0; for (let i = 2; i < a.length; i++) if (h.delete(a[i])) n++; if (h.size === 0) this.map.delete(a[1]); return n; }
  cmd_HEXISTS(a) { need(a, 3); const h = this._hash(a[1]); if (isErr(h)) return h; return h && h.has(a[2]) ? 1 : 0; }
  cmd_HLEN(a) { need(a, 2); const h = this._hash(a[1]); if (isErr(h)) return h; return h ? h.size : 0; }
  cmd_HKEYS(a) { need(a, 2); const h = this._hash(a[1]); if (isErr(h)) return h; return h ? [...h.keys()] : []; }
  cmd_HVALS(a) { need(a, 2); const h = this._hash(a[1]); if (isErr(h)) return h; return h ? [...h.values()] : []; }
  cmd_HGETALL(a) { need(a, 2); const h = this._hash(a[1]); if (isErr(h)) return h; return RESP.map(h ? [...h.entries()] : []); }

  // ---- sets ----
  _set(key, make) { const e = this._entry(key, "set"); if (isErr(e)) return e; if (e) return e.value; if (!make) return null; const v = new Set(); this.map.set(key, { type: "set", value: v }); return v; }
  cmd_SADD(a) { need(a, 3); const s = this._set(a[1], true); if (isErr(s)) return s; let n = 0; for (let i = 2; i < a.length; i++) if (!s.has(String(a[i]))) { s.add(String(a[i])); n++; } return n; }
  cmd_SREM(a) { need(a, 3); const s = this._set(a[1]); if (isErr(s)) return s; if (!s) return 0; let n = 0; for (let i = 2; i < a.length; i++) if (s.delete(String(a[i]))) n++; if (s.size === 0) this.map.delete(a[1]); return n; }
  cmd_SISMEMBER(a) { need(a, 3); const s = this._set(a[1]); if (isErr(s)) return s; return s && s.has(String(a[2])) ? 1 : 0; }
  cmd_SCARD(a) { need(a, 2); const s = this._set(a[1]); if (isErr(s)) return s; return s ? s.size : 0; }
  cmd_SMEMBERS(a) { need(a, 2); const s = this._set(a[1]); if (isErr(s)) return s; return s ? RESP.set([...s]) : RESP.set([]); }

  _sweep() { for (const k of [...this.map.keys()]) this._alive(k); }
}

// ---- helpers ----
function need(a, n) { if (a.length < n) throw new Error(`wrong number of arguments for '${String(a[0]).toLowerCase()}' command`); }
function isErr(v) { return v && typeof v === "object" && v.$resp === "error"; }
function norm(i, len) { return i < 0 ? len + i : i; }
function globToRegExp(pat) {
  let re = "^";
  for (const c of pat) {
    if (c === "*") re += ".*";
    else if (c === "?") re += ".";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(re + "$");
}
