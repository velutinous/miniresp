// A server that speaks RESP over raw TCP (Node `net`), dispatching to the Store.
// It accepts both request forms a Redis client may send: the multi-bulk array
// (what redis-cli and libraries use) and the plain inline command.

import net from "node:net";
import { EventEmitter } from "node:events";
import { encode } from "./resp.js";
import { parseRequest } from "./request.js";
import { Store } from "./store.js";

function concat(a, b) { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }

export { parseRequest };

/**
 * Create a RESP server backed by one shared Store.
 * Emits 'command'(args, conn) for observability. Returns an EventEmitter with
 * listen/close/address, plus `.store`.
 */
export function createServer(opts = {}) {
  const store = opts.store || new Store(opts);
  const emitter = new EventEmitter();

  const server = net.createServer((socket) => {
    let buf = new Uint8Array(0);
    const conn = { socket, resp3: false, name: null };
    socket.on("data", (chunk) => {
      buf = buf.length ? concat(buf, new Uint8Array(chunk)) : new Uint8Array(chunk);
      for (;;) {
        let req;
        try { req = parseRequest(buf); }
        catch (e) { socket.end(encode({ $resp: "error", value: "ERR " + e.message }, { resp3: conn.resp3 })); return; }
        if (!req) break;
        buf = buf.subarray(req.bytesUsed);
        if (!req.args.length) continue;
        emitter.emit("command", req.args, conn);
        const reply = handle(req.args, store, conn);
        if (reply !== NO_REPLY) socket.write(encode(reply, { resp3: conn.resp3 }));
        if (conn.closing) { socket.end(); return; }
      }
    });
    socket.on("error", () => {});
  });

  emitter.store = store;
  emitter.listen = (...a) => (server.listen(...a), emitter);
  emitter.close = (cb) => server.close(cb);
  emitter.address = () => server.address();
  emitter._server = server;
  return emitter;
}

const NO_REPLY = Symbol("no-reply");

// A few commands are about the connection itself, so they live here, not in Store.
function handle(args, store, conn) {
  const cmd = String(args[0]).toUpperCase();
  switch (cmd) {
    case "QUIT": conn.closing = true; return { $resp: "simple", value: "OK" };
    case "HELLO": {
      if (args[1] === "3") conn.resp3 = true;
      else if (args[1] === "2") conn.resp3 = false;
      return { $resp: "map", value: [
        ["server", "miniresp"], ["version", "1.0.0"],
        ["proto", conn.resp3 ? 3 : 2], ["id", 1], ["mode", "standalone"], ["role", "master"],
      ] };
    }
    case "CLIENT": return { $resp: "simple", value: "OK" };
    case "RESET": conn.resp3 = false; return { $resp: "simple", value: "RESET" };
    default: return store.dispatch(args);
  }
}

export { Store };
