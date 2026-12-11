import assert from "node:assert/strict";
import test from "node:test";
import { testPlugin, type MockResponse } from "../src/test-plugin.ts";
import type { TidepullPlugin } from "@boy-offi9-inc/tidepull";

/** A minimal real-shaped plugin for exercising the contract checks. */
function fakePlugin(overrides: Record<string, unknown> = {}): TidepullPlugin {
  return {
    version: "1.0.0",
    npmPackage: "fake",
    name: "fake",
    apiVersion: 1,
    extractors: [
      {
        name: "fake",
        suitable: (url: URL) => url.hostname === "fake.example",
        // eslint-disable-next-line require-await
        async extract(url: URL, ctx: unknown) {
          const page = await (ctx as { http: { text: (u: string) => Promise<{ text: string }> } }).http.text(url.href);
          return {
            id: "1",
            title: page.text,
            extractor: "fake",
            webpage_url: url.href,
            formats: [{ format_id: "f1", url: "https://media.example/v.mp4", ext: "mp4", protocol: "https", vcodec: "h264", acodec: "aac" }],
          };
        },
      },
    ],
    ...overrides,
  } as unknown as TidepullPlugin;
}

const PAGE: MockResponse = { text: "hello title", finalUrl: "https://fake.example/v/1", status: 200 };

test("contract() passes a well-formed plugin and lists extractors", () => {
  const t = testPlugin(fakePlugin());
  const r = t.contract();
  assert.deepEqual(r.problems, []);
  assert.equal(r.name, "fake");
  assert.equal(r.apiVersion, 1);
  assert.deepEqual(r.extractors, ["fake"]);
});

test("contract() catches missing name, wrong apiVersion, malformed extractors", () => {
  const r = testPlugin(fakePlugin({ name: undefined })).contract();
  assert.ok(r.problems.some((p) => p.includes("plugin.name")));

  const r2 = testPlugin(fakePlugin({ apiVersion: 2 })).contract();
  assert.ok(r2.problems.some((p) => p.includes("apiVersion must be 1")));

  const r3 = testPlugin(fakePlugin({ extractors: [] })).contract();
  assert.ok(r3.problems.some((p) => p.includes("non-empty")));

  const noSuitable = fakePlugin();
  (noSuitable.extractors![0] as Record<string, unknown>).suitable = undefined;
  const r4 = testPlugin(noSuitable).contract();
  assert.ok(r4.problems.some((p) => p.includes("suitable() missing")));
});

test("suitability() returns only the failing cases", () => {
  const t = testPlugin(fakePlugin());
  const failures = t.suitability([
    ["https://fake.example/v/1", true],      // matches
    ["https://other.example/v/1", false],    // correctly rejected
    ["https://sub.fake.example/v/1", true],  // WRONG: suitable says false — surfaced
  ]);
  assert.equal(failures.length, 1);
  assert.equal(failures[0][0], "https://sub.fake.example/v/1");
  assert.equal(failures[0][1], true);
  assert.equal(failures[0][2], false);
});

test("extract() serves the fixture, records requests, returns Info", async () => {
  const t = testPlugin(fakePlugin());
  const { info, requests, response } = await t.extract("https://fake.example/v/1", PAGE);
  assert.equal(info.title, "hello title");
  assert.equal(info.formats[0].url, "https://media.example/v.mp4");
  assert.deepEqual(requests, ["https://fake.example/v/1"]);
  assert.equal(response.status, 200);
});

test("extractFails() passes only when the code matches", async () => {
  const p = fakePlugin();
  (p.extractors![0] as { extract: () => Promise<unknown> }).extract = async () => {
    const e = new Error("nope");
    (e as { code?: string }).code = "RATE_LIMITED";
    throw e;
  };
  const t = testPlugin(p);
  const err = await t.extractFails("https://fake.example/v/1", PAGE, "RATE_LIMITED");
  assert.equal(err.code, "RATE_LIMITED");

  await assert.rejects(
    t.extractFails("https://fake.example/v/1", PAGE, "AUTH_REQUIRED"),
    /expected error code AUTH_REQUIRED, got RATE_LIMITED/,
  );
});

test("extractFails() rejects a resolving extractor", async () => {
  const t = testPlugin(fakePlugin());
  await assert.rejects(
    t.extractFails("https://fake.example/v/1", PAGE, "EXTRACTOR_BROKEN"),
    /expected extractor to throw/,
  );
});

test("extract()/extractFails() keep the ctx.http.request mock (regression: text-only overwrite crashed request-based plugins)", async () => {
  // A plugin shape like soundcloud's client_id probing: uses ctx.http.request,
  // not ctx.http.text. The old extract() spread ctx then REPLACED http with a
  // text-only object, so request() was undefined -> TypeError.
  const p = fakePlugin();
  (p.extractors![0] as { extract: (u: URL, c: unknown) => Promise<unknown> }).extract = async (url, ctx) => {
    const http = (ctx as { http: { request: (u: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }> } }).http;
    const res = await http.request("https://api.fake.example/client_id");
    if (!res.ok) throw Object.assign(new Error("probe failed"), { code: "EXTRACTOR_BROKEN" });
    const body = await res.text();
    return { probeStatus: res.status, body };
  };
  const tOk = testPlugin(p);
  const tFail = testPlugin(p, { route: (u) => ({ text: "gateway junk", status: 502 }) });

  const ok = await tOk.extract("https://fake.example/v/1", PAGE);
  assert.deepEqual(ok.requests, ["https://api.fake.example/client_id"], "request() calls are recorded like text() calls");
  assert.equal((ok.info as { probeStatus?: number }).probeStatus, 200);

  const err = await tFail.extractFails("https://fake.example/v/1", PAGE, "EXTRACTOR_BROKEN");
  assert.equal(err.code, "EXTRACTOR_BROKEN");
});
