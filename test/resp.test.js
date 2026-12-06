import { test } from "node:test";
import assert from "node:assert/strict";
import { encode, decode, encodeCommand, RESP, decodeText } from "../lib/resp.js";

const s = (bytes) => decodeText(bytes);

test("RESP2 encodes each core type with the right prefix", () => {
  assert.equal(s(encode(RESP.simple("OK"))), "+OK\r\n");
  assert.equal(s(encode(RESP.error("ERR nope"))), "-ERR nope\r\n");
  assert.equal(s(encode(1000)), ":1000\r\n");
  assert.equal(s(encode("hello")), "$5\r\nhello\r\n");
  assert.equal(s(encode(null)), "$-1\r\n");
  assert.equal(s(encode(["a", "b"])), "*2\r\n$1\r\na\r\n$1\r\nb\r\n");
});

test("encodeCommand frames a command as an array of bulk strings", () => {
  assert.equal(s(encodeCommand(["SET", "k", "v"])), "*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$1\r\nv\r\n");
});

test("RESP3 uses distinct frames for null, boolean, double and map", () => {
  assert.equal(s(encode(null, { resp3: true })), "_\r\n");
  assert.equal(s(encode(RESP.bool(true), { resp3: true })), "#t\r\n");
  assert.equal(s(encode(RESP.double(3.14), { resp3: true })), ",3.14\r\n");
  assert.equal(
    s(encode(RESP.map([["k", "v"]]), { resp3: true })),
    "%1\r\n$1\r\nk\r\n$1\r\nv\r\n",
  );
  // The same map degrades to a flat array under RESP2.
  assert.equal(s(encode(RESP.map([["k", "v"]]))), "*2\r\n$1\r\nk\r\n$1\r\nv\r\n");
});

test("decode round-trips the values it encodes", () => {
  for (const v of ["hello", "", 42, -7, ["a", ["b", "c"]], null]) {
    const r = decode(encode(v));
    assert.equal(r.bytesUsed, encode(v).length);
  }
  assert.equal(decode(encode("hello")).value, "hello");
  assert.deepEqual(decode(encode([1, 2, 3])).value, [1, 2, 3]);
  assert.equal(decode(encode(RESP.simple("PONG"))).value.value, "PONG");
});

test("decode returns null until a bulk string has fully arrived", () => {
  const full = encode("streaming value");
  for (let cut = 1; cut < full.length; cut++) {
    assert.equal(decode(full.subarray(0, cut)), null, `partial at ${cut}`);
  }
  assert.ok(decode(full));
});

test("decode reports how many bytes a value used, so replies can be pipelined", () => {
  const a = encode("one"), b = encode(":2\r\n".length ? 2 : 0);
  const buf = new Uint8Array(a.length + b.length);
  buf.set(a); buf.set(b, a.length);
  const r1 = decode(buf);
  assert.equal(r1.value, "one");
  const r2 = decode(buf.subarray(r1.bytesUsed));
  assert.equal(r2.value, 2);
});

test("a null array decodes to null", () => {
  assert.equal(decode(new TextEncoder().encode("*-1\r\n")).value, null);
});
