import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../lib/store.js";

// A store with a controllable clock, so expiry is deterministic.
function freshStore() {
  let now = 1_000_000;
  const store = new Store({ now: () => now });
  return { store, tick: (ms) => { now += ms; } };
}
const run = (store, ...args) => store.dispatch(args.map(String));
const val = (r) => (r && typeof r === "object" && "value" in r ? r.value : r);

test("strings: SET/GET/APPEND/STRLEN and the incr family", () => {
  const { store } = freshStore();
  assert.equal(val(run(store, "SET", "k", "hi")), "OK");
  assert.equal(val(run(store, "GET", "k")), "hi");
  assert.equal(run(store, "APPEND", "k", "!"), 3);
  assert.equal(run(store, "STRLEN", "k"), 3);
  assert.equal(run(store, "INCR", "n"), 1);
  assert.equal(run(store, "INCRBY", "n", "9"), 10);
  assert.equal(run(store, "DECR", "n"), 9);
  assert.match(run(store, "INCR", "k").value, /not an integer/); // "hi!" isn't a number
});

test("GET on a missing key is a null bulk", () => {
  const { store } = freshStore();
  assert.equal(run(store, "GET", "missing").$resp, "null");
});

test("lists: RPUSH/LPUSH order, LRANGE with negative indices, LPOP/RPOP", () => {
  const { store } = freshStore();
  assert.equal(run(store, "RPUSH", "l", "b", "c"), 2);
  assert.equal(run(store, "LPUSH", "l", "a"), 3);
  assert.deepEqual(run(store, "LRANGE", "l", "0", "-1"), ["a", "b", "c"]);
  assert.deepEqual(run(store, "LRANGE", "l", "-2", "-1"), ["b", "c"]);
  assert.equal(val(run(store, "LPOP", "l")), "a");
  assert.equal(val(run(store, "RPOP", "l")), "c");
  assert.equal(run(store, "LLEN", "l"), 1);
});

test("hashes: HSET/HGET/HGETALL(map)/HDEL", () => {
  const { store } = freshStore();
  assert.equal(run(store, "HSET", "h", "a", "1", "b", "2"), 2);
  assert.equal(val(run(store, "HGET", "h", "a")), "1");
  const all = run(store, "HGETALL", "h");
  assert.equal(all.$resp, "map");
  assert.deepEqual(all.value, [["a", "1"], ["b", "2"]]);
  assert.equal(run(store, "HDEL", "h", "a"), 1);
  assert.equal(run(store, "HLEN", "h"), 1);
});

test("sets: SADD dedupes, SISMEMBER, SMEMBERS is a RESP set", () => {
  const { store } = freshStore();
  assert.equal(run(store, "SADD", "s", "x", "y", "x"), 2);
  assert.equal(run(store, "SISMEMBER", "s", "x"), 1);
  assert.equal(run(store, "SISMEMBER", "s", "z"), 0);
  const m = run(store, "SMEMBERS", "s");
  assert.equal(m.$resp, "set");
  assert.deepEqual([...m.value].sort(), ["x", "y"]);
});

test("WRONGTYPE: a list op on a string key errors", () => {
  const { store } = freshStore();
  run(store, "SET", "k", "v");
  assert.match(run(store, "LPUSH", "k", "x").value, /WRONGTYPE/);
});

test("expiry: TTL counts down and the key disappears when the clock passes it", () => {
  const { store, tick } = freshStore();
  run(store, "SET", "k", "v");
  assert.equal(run(store, "TTL", "k"), -1);        // no expiry
  run(store, "EXPIRE", "k", "100");
  assert.equal(run(store, "TTL", "k"), 100);
  tick(60_000);
  assert.equal(run(store, "TTL", "k"), 40);
  tick(50_000);
  assert.equal(run(store, "GET", "k").$resp, "null"); // gone
  assert.equal(run(store, "TTL", "k"), -2);
  assert.equal(run(store, "EXISTS", "k"), 0);
});

test("KEYS honours glob patterns", () => {
  const { store } = freshStore();
  run(store, "MSET", "user:1", "a", "user:2", "b", "post:1", "c");
  assert.deepEqual(run(store, "KEYS", "user:*").sort(), ["user:1", "user:2"]);
  assert.equal(run(store, "DBSIZE"), 3);
});

test("unknown command returns an error, not a crash", () => {
  const { store } = freshStore();
  assert.match(run(store, "FLOOB", "x").value, /unknown command/);
});
