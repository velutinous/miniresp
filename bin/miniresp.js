#!/usr/bin/env node
// miniresp — a Redis-protocol server built from scratch (RESP, RESP2 + RESP3).
//
//   miniresp [--port 6379] [--verbose]
//
// Point any Redis client at it:
//   redis-cli -p 6379 SET hello world
//   redis-cli -p 6379 GET hello

import { createServer } from "../lib/server.js";

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help")) {
  console.log(`miniresp — a Redis-protocol (RESP) server built from scratch

  miniresp [--port N] [--verbose]

Then talk to it with any Redis client:
  redis-cli -p 6379 PING
  redis-cli -p 6379 SET name ada
  redis-cli -p 6379 GET name`);
  process.exit(0);
}

const pIdx = args.findIndex((a) => a === "--port" || a === "-p");
const port = pIdx !== -1 ? Number(args[pIdx + 1]) : 6379;
const verbose = args.includes("--verbose") || args.includes("-v");

const server = createServer();
if (verbose) server.on("command", (a) => console.log("  >", a.join(" ")));

server.listen(port, () => {
  console.log(`miniresp listening on port ${port} (RESP2/RESP3)`);
  console.log(`try:  redis-cli -p ${port} ping`);
});
