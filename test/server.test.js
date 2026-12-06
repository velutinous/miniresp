import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";
import { createServer, parseRequest } from "../lib/server.js";
import { encodeCommand, decode, encodeText, decodeText } from "../lib/resp.js";

test("parseRequest reads both the inline and multi-bulk request forms", () => {
  const inline = parseRequest(encodeText("PING\r\n"));
  assert.deepEqual(inline.args, ["PING"]);
  const quoted = parseRequest(encodeText('SET k "a b c"\r\n'));
  assert.deepEqual(quoted.args, ["SET", "k", "a b c"]);
  const multi = parseRequest(encodeCommand(["SET", "k", "v"]));
  assert.deepEqual(multi.args, ["SET", "k", "v"]);
  // Incomplete multi-bulk → null (wait for more bytes).
  assert.equal(parseRequest(encodeText("*2\r\n$3\r\nGET\r\n")), null);
});

// A tiny client: send commands, collect decoded replies in order.
function client(port) {
  const sock = net.connect(port);
  let buf = new Uint8Array(0);
  const waiters = [];
  sock.on("data", (c) => {
    const nb = new Uint8Array(buf.length + c.length); nb.set(buf); nb.set(new Uint8Array(c), buf.length); buf = nb;
    for (;;) {
      const r = decode(buf);
      if (!r) break;
      buf = buf.subarray(r.bytesUsed);
      const w = waiters.shift();
      if (w) w(r.value);
    }
  });
  return {
    ready: once(sock, "connect"),
    call: (...args) => new Promise((res) => { waiters.push(res); sock.write(encodeCommand(args)); }),
    raw: (bytes) => sock.write(bytes),
    next: () => new Promise((res) => waiters.push(res)),
    end: () => sock.end(),
  };
}
const v = (r) => (r && typeof r === "object" && "value" in r ? r.value : r);

async function serve() {
  const server = createServer();
  server.listen(0);
  await once(server._server, "listening");
  return { server, port: server.address().port };
}

test("a client drives SET/GET and data types over a real socket", async () => {
  const { server, port } = await serve();
  const c = client(port);
  await c.ready;
  assert.equal(v(await c.call("PING")), "PONG");
  assert.equal(v(await c.call("SET", "k", "hello")), "OK");
  assert.equal(await c.call("GET", "k"), "hello");
  assert.equal(await c.call("RPUSH", "l", "a", "b", "c"), 3);
  assert.deepEqual(await c.call("LRANGE", "l", "0", "-1"), ["a", "b", "c"]);
  c.end(); server.close();
});

test("pipelined commands in one write get replies in order", async () => {
  const { server, port } = await serve();
  const c = client(port);
  await c.ready;
  // Three commands back-to-back, before any reply is read.
  const r1 = c.next(), r2 = c.next(), r3 = c.next();
  c.raw(concat(encodeCommand(["SET", "a", "1"]), encodeCommand(["INCR", "a"]), encodeCommand(["GET", "a"])));
  assert.equal(v(await r1), "OK");
  assert.equal(await r2, 2);
  assert.equal(await r3, "2");
  c.end(); server.close();
});

test("an inline command typed by hand works too", async () => {
  const { server, port } = await serve();
  const c = client(port);
  await c.ready;
  const got = c.next();
  c.raw(encodeText("SET greeting hi\r\n"));
  assert.equal(v(await got), "OK");
  assert.equal(await c.call("GET", "greeting"), "hi");
  c.end(); server.close();
});

test("HELLO 3 switches the connection to RESP3 and HGETALL comes back as a map", async () => {
  const { server, port } = await serve();
  const c = client(port);
  await c.ready;
  await c.call("HELLO", "3");
  await c.call("HSET", "h", "a", "1", "b", "2");
  const all = await c.call("HGETALL", "h"); // RESP3 map decodes to {$resp:"map"}
  assert.equal(all.$resp, "map");
  assert.deepEqual(all.value, [["a", "1"], ["b", "2"]]);
  c.end(); server.close();
});

function concat(...arrs) {
  let n = 0; for (const a of arrs) n += a.length;
  const o = new Uint8Array(n); let off = 0;
  for (const a of arrs) { o.set(a, off); off += a.length; }
  return o;
}
