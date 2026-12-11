/**
 * Unit tests for the n-challenge solver wrapper (nsig.ts).
 * The real solver (SOLVER_SOURCE) runs against a tiny synthetic player JS —
 * no network, no real YouTube code needed. The synthetic player uses a real
 * class-based URL shim with prototype methods + the `alr` marker, mirroring
 * what the ejs solver expects (same shape as test/scipher.test.ts), and its
 * transform GENUINELY mutates the challenge: da(n) drops the first 12 chars
 * and reverses the rest.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encipheredN, applyN, solveNChallenges } from "../nsig.ts";

test("encipheredN flags long n values only", () => {
  assert.equal(encipheredN("https://cf.example/videoplayback?n=short123"), undefined);
  assert.equal(encipheredN("https://cf.example/videoplayback?n=AbCdEfGhIjKlMnOpQrStUv"), "AbCdEfGhIjKlMnOpQrStUv");
  assert.equal(encipheredN("https://cf.example/videoplayback"), undefined);
});

test("applyN rewrites the n parameter", () => {
  const out = applyN("https://cf.example/videoplayback?n=AbCdEfGhIjKlMnOpQrStUv&x=1", "solvedvalue");
  assert.ok(out.includes("n=solvedvalue"));
  assert.ok(out.includes("x=1"));
});

// Synthetic player shaped like the real one: an IIFE (case 1 in the solver's
// modifyPlayer) containing a class-based URL shim (prototype methods, so the
// solver can locate the n-transform through g.hm) + the `x.y('alr','yes')`
// marker the ejs solver keys on. da() is the n-transform: it actually
// transforms its input, so the solver's output is verifiable, not an echo.
const CHALLENGE = "AbCdEfGhIjKlMnOpQrStUv";
// da(CHALLENGE): drop the first 12 chars ("AbCdEfGhIjKl"), reverse "MnOpQrStUv".
const EXPECTED_SOLVED = "vUtSrQpOnM";
const da = (n: string) => n.slice(12).split("").reverse().join("");

const SYNTHETIC_PLAYER = `
(function(){
class HM {
  constructor(u) { this.params = new URLSearchParams(u.split("?")[1] || ""); }
  set(k, v) { this.params.set(k, v); }
  get(k) { return this.params.get(k); }
  clone() { return new HM(this.params.toString()); }
  validate() { var n = this.params.get("n"); if (n) this.params.set("n", da(n)); }
}
var g = { hm: HM };
var da = function(n) { var a = n.split(""); a.splice(0, 12); a.reverse(); return a.join(""); };
var lm = function(a, b, c) {
  b = b === void 0 ? "" : b;
  c = c === void 0 ? "" : c;
  a = new g.hm(a, !0);
  a.set("alr", "yes");
  if (c) a.set(b, da(c));
  return a;
};
}).call(window);
`;

test("solveNChallenges actually transforms the challenge (not an identity echo)", async () => {
  // Point the solver at our synthetic player via a data: URL — fetch supports it.
  const dataUrl = "data:text/javascript;base64," + Buffer.from(SYNTHETIC_PLAYER).toString("base64");
  const solved = await solveNChallenges([CHALLENGE], dataUrl);
  const value = solved.get(CHALLENGE);
  assert.ok(value !== undefined, "challenge was solved");
  // THE non-negotiable assertion: the solver must run the player's transform.
  // An earlier fixture (function-based shim) made the solver echo the input
  // back, and length>=0-style assertions accepted that vacuous result.
  assert.notEqual(value, CHALLENGE, "solved value must differ from the input challenge");
  assert.equal(value, EXPECTED_SOLVED, "solved value matches da() applied by the synthetic player");
  // Round-trip through the fixture transform's inverse: inverse(da(n)) === n.
  const inverse = (v: string) => CHALLENGE.slice(0, 12) + v.split("").reverse().join("");
  assert.equal(inverse(value), CHALLENGE);
  // And sanity: the fixture transform itself agrees with the expected output.
  assert.equal(da(CHALLENGE), EXPECTED_SOLVED);
});
