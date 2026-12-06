# miniresp

**A Redis-protocol server, built from the bytes up.** No `redis`, no libraries — miniresp
implements [RESP](https://redis.io/docs/latest/develop/reference/protocol-spec/), the
REdis Serialization Protocol (RESP2 **and** RESP3), parses the requests and serialises the
replies by hand, and runs a command engine with strings, lists, hashes, sets and expiry.
A real `redis-cli` talks to it unchanged.

🔎 **Live demo — [a Redis playground that shows every command's wire bytes](https://velutinous.github.io/miniresp/demo/)**

```console
$ miniresp --port 6379
miniresp listening on port 6379 (RESP2/RESP3)

$ redis-cli -p 6379 SET name ada
OK
$ redis-cli -p 6379 RPUSH nums 1 2 3
(integer) 3
$ redis-cli -p 6379 LRANGE nums 0 -1
1) "1"
2) "2"
3) "3"
$ redis-cli -3 -p 6379 HSET u a 1 b 2 && redis-cli -3 -p 6379 HGETALL u
1# "a" => "1"
2# "b" => "2"
```

## Why

Redis is famous partly because its protocol is so simple you can speak it by hand: a command
is just an array of bulk strings, and a reply is a type byte, a value and a `\r\n`. miniresp
takes that seriously — it builds the whole request/reply codec and a working key-value engine
from nothing, so you can read how a `redis-cli` call turns into bytes and back. The demo shows
exactly those bytes as you type.

## What it speaks

- **RESP2 and RESP3.** `HELLO 3` upgrades a connection; nulls, booleans, doubles, maps and
  sets then use their RESP3 frames (and degrade correctly to RESP2 arrays otherwise).
- **Both request forms.** The multi-bulk array that clients and libraries send, and the plain
  inline command a human might type into a raw socket.
- **Pipelining.** Several commands in one write get their replies in order.

## Commands

| Group | Commands |
|---|---|
| Connection | `PING` `ECHO` `HELLO` `SELECT` `QUIT` `RESET` `CLIENT` |
| Generic | `DEL` `EXISTS` `TYPE` `KEYS` `EXPIRE` `PEXPIRE` `TTL` `PTTL` `PERSIST` `DBSIZE` `FLUSHALL` |
| Strings | `SET` (`EX`/`PX`) `GET` `GETSET` `SETNX` `MSET` `MGET` `APPEND` `STRLEN` `INCR` `DECR` `INCRBY` `DECRBY` |
| Lists | `LPUSH` `RPUSH` `LPOP` `RPOP` `LLEN` `LINDEX` `LRANGE` |
| Hashes | `HSET` `HGET` `HDEL` `HEXISTS` `HLEN` `HKEYS` `HVALS` `HGETALL` |
| Sets | `SADD` `SREM` `SISMEMBER` `SCARD` `SMEMBERS` |

Type errors return `WRONGTYPE`, as Redis does.

## Install

```bash
npm install -g miniresp     # the server CLI
npm install miniresp        # the library
```

Node ≥ 20. Zero dependencies.

## Library

```js
import { createServer, encodeCommand, decode, RESP } from "miniresp";

const server = createServer();
server.listen(6379);

// Or use the pieces directly:
encodeCommand(["SET", "k", "v"]);   // → bytes: *3\r\n$3\r\nSET\r\n...
decode(encodeCommand(["PING"]));    // round-trips RESP values

// The command engine is a plain object you can embed:
import { Store } from "miniresp/store";
const db = new Store();
db.dispatch(["SET", "k", "v"]);
db.dispatch(["GET", "k"]);          // → { $resp: "bulk", value: "v" }
```

## What it is not

Not a drop-in Redis replacement: it is in-memory only (no persistence, RDB or AOF), single
database, no clustering, pub/sub, transactions, Lua or the full command surface, and no TLS.
It is a correct, readable, dependency-free implementation of the RESP protocol and a core
command set — enough that real Redis clients work against it, with a live demo that shows the
wire.

## Tests

```bash
npm test     # node --test — 21 tests
```

The suite checks the RESP2/RESP3 codec against the spec's framing, round-trips every value,
exercises the command engine (including deterministic expiry via an injectable clock and
`WRONGTYPE` handling), and stands up a real TCP server driven by a client over a socket —
pipelining, inline commands and a RESP3 `HELLO` upgrade included. It was also checked by hand
against `redis-cli` 7.0.15.

## License

MIT © Luca
