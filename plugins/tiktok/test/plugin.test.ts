import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Ctx } from "@boy-offi9-inc/tidepull";
import plugin from "../index.ts";

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8");

const extractor = plugin.extractors![0];
type Info = import("@boy-offi9-inc/tidepull").Info;

interface Page { text: string; finalUrl: string; status: number }

function mockCtx(page: Page): Ctx {
  return {
    http: {
      // eslint-disable-next-line require-await
      text: async () => page,
    } as unknown as Ctx["http"],
    log: { debug() {}, info() {}, warn() {}, error() {} },
    emit: () => {},
    extractors: [],
  } as unknown as Ctx;
}

const extract = async (url: URL, ctx: Ctx) => (await extractor.extract(url, ctx)) as Info;
const VIDEO_URL = "https://www.tiktok.com/@duolingo/video/7459895174467177774";

test("declares apiVersion 1 and a name", () => {
  assert.equal(plugin.apiVersion, 1);
  assert.equal(plugin.name, "tiktok");
});

test("suitable() matches video pages, short-link hosts; rejects profile pages and other sites", () => {
  assert.equal(extractor.suitable(new URL(VIDEO_URL)), true);
  assert.equal(extractor.suitable(new URL("https://m.tiktok.com/v/7459895174467177774.html")), true);
  assert.equal(extractor.suitable(new URL("https://vm.tiktok.com/ZMabc12/")), true);
  assert.equal(extractor.suitable(new URL("https://vt.tiktok.com/ZSabcd/")), true);
  assert.equal(extractor.suitable(new URL("https://www.tiktok.com/@photog/photo/7400000000000000002")), true);
  assert.equal(extractor.suitable(new URL("https://www.tiktok.com/@duolingo")), false);
  assert.equal(extractor.suitable(new URL("https://www.tiktok.com/foryou")), false);
  assert.equal(extractor.suitable(new URL("https://example.com/@user/video/123")), false);
});

test("extracts playAddr + bitRateList formats from __UNIVERSAL_DATA_FOR_REHYDRATION__", async () => {
  const info = await extract(new URL(VIDEO_URL), mockCtx({ text: fixture("universal.html"), finalUrl: VIDEO_URL, status: 200 }));
  assert.equal(info.id, "7459895174467177774");
  assert.equal(info.title, "Demo video caption #fyp");
  assert.equal(info.uploader, "@duolingo");
  assert.equal(info.duration, 32);
  assert.equal(info.upload_date, "20241206");
  assert.equal(info.thumbnail, "https://p16-sign-sg.tiktokcdn.com/cover.jpg");
  // bitRateList[0] repeats the playAddr URL — deduped by URL (B8)
  assert.equal(info.formats.length, 2);
  const urls = info.formats.map((f) => f.url);
  assert.equal(new Set(urls).size, urls.length, "no duplicate format URLs");
  assert.equal(info.formats[0].url, "https://v16-webapp.tiktok.com/video/tos/useast2a/tos-useast2a-ve-0068-euttp/oECNCfIFifAokAvunoA4iQBCEPQkJeDDOAhIQF/?a=1988&ch=0&mime_type=video_mp4&expiration=1733600000");
  assert.equal(info.formats[0].ext, "mp4");
  assert.equal(info.formats[0].protocol, "https");
  assert.equal(info.formats[0].width, 576);
  assert.equal(info.formats[0].height, 1024);
  // bitRateList entries carry bitrate + size and keep the signed headers
  const low = info.formats[1];
  assert.equal(low.format_id, "tiktok-bitrate-low");
  assert.equal(low.tbr, 1096305);
  assert.equal(low.filesize, 4471246);
  assert.ok(low.http_headers?.referer?.startsWith("https://www.tiktok.com"));
});

test("falls back to SIGI_STATE when the legacy layout is served", async () => {
  const info = await extract(new URL("https://www.tiktok.com/@legacyuser/video/7300000000000000001"), mockCtx({ text: fixture("sigi.html"), finalUrl: "https://www.tiktok.com/@legacyuser/video/7300000000000000001", status: 200 }));
  assert.equal(info.id, "7300000000000000001");
  assert.equal(info.uploader, "@legacyuser");
  assert.equal(info.formats.length, 1);
  assert.equal(info.formats[0].url, "https://v19-webapp.tiktok.com/legacy/tos/legacy/play.mp4");
});

test("a bot challenge page throws RATE_LIMITED with a remedy, not a parse error", async () => {
  const url = new URL(VIDEO_URL);
  await assert.rejects(
    extract(url, mockCtx({ text: fixture("botwall.html"), finalUrl: "https://www.tiktok.com/status?status=7", status: 200 })),
    (e: { code?: string; remedy?: string }) => e.code === "RATE_LIMITED" && typeof e.remedy === "string",
  );
});

test("photo posts throw UNSUPPORTED (honest scope, not a broken extractor)", async () => {
  const url = new URL("https://www.tiktok.com/@photog/photo/7400000000000000002");
  await assert.rejects(
    extract(url, mockCtx({ text: fixture("photo.html"), finalUrl: url.href, status: 200 })),
    (e: { code?: string }) => e.code === "UNSUPPORTED",
  );
});

test("a page with no hydration JSON throws EXTRACTOR_BROKEN", async () => {
  await assert.rejects(
    extract(new URL(VIDEO_URL), mockCtx({ text: "<html><body>nothing here</body></html>", finalUrl: VIDEO_URL, status: 200 })),
    (e: { code?: string }) => e.code === "EXTRACTOR_BROKEN",
  );
});

test("extracts from the real __DEFAULT_SCOPE__ shape (B1 regression: __scope__-only lookup was blind to live pages)", async () => {
  // The fixture uses the CURRENT real layout (__DEFAULT_SCOPE__ → webapp.video-detail
  // → itemInfo.itemStruct). The pre-0.2.0 plugin only read __scope__ → ItemModule and
  // threw EXTRACTOR_BROKEN on this shape.
  const info = await extract(new URL(VIDEO_URL), mockCtx({ text: fixture("universal.html"), finalUrl: VIDEO_URL, status: 200 }));
  assert.equal(info.id, "7459895174467177774");
  assert.equal(info.formats.length, 2);
});

test("still extracts from the legacy __scope__ shape (fallback preserved)", async () => {
  const info = await extract(new URL(VIDEO_URL), mockCtx({ text: fixture("universal-legacy-scope.html"), finalUrl: VIDEO_URL, status: 200 }));
  assert.equal(info.id, "7459895174467177774");
  assert.equal(info.uploader, "@duolingo");
  assert.equal(info.formats.length, 1);
});

test("SIGI ItemModule with a related video first: the URL's video is extracted, not the first entry (B9)", async () => {
  // The fixture lists a RELATED video BEFORE the target; the old Object.values()[0]
  // pick returned the related video's data.
  const info = await extract(new URL("https://www.tiktok.com/@legacyuser/video/7300000000000000001"), mockCtx({ text: fixture("sigi.html"), finalUrl: "https://www.tiktok.com/@legacyuser/video/7300000000000000001", status: 200 }));
  assert.equal(info.id, "7300000000000000001");
  assert.equal(info.uploader, "@legacyuser");
  assert.equal(info.formats[0].url, "https://v19-webapp.tiktok.com/legacy/tos/legacy/play.mp4");
});

test("/photo/ pages are handled (honest UNSUPPORTED), not 'no extractor' (B10)", () => {
  assert.equal(extractor.suitable(new URL("https://www.tiktok.com/@photog/photo/7400000000000000002")), true);
});

test("benign pages mentioning 'verify' in scripts are not flagged as bot walls (B11)", async () => {
  const benign = `<html><head><script src="/verify/slardar.js"></script><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{"__DEFAULT_SCOPE__":{"webapp.video-detail":{"itemInfo":{"itemStruct":{"id":"7459895174467177774","desc":"ok","video":{"playAddr":"https://v16-webapp.tiktok.com/x.mp4"}}}}}}</script></head><body></body></html>`;
  const info = await extract(new URL(VIDEO_URL), mockCtx({ text: benign, finalUrl: VIDEO_URL, status: 200 }));
  assert.equal(info.id, "7459895174467177774");
});

test("a null entry inside bitRateList is skipped, not a raw TypeError", async () => {
  const html = fixture("universal.html").replace(
    '"Bitrate":2231446,"DataSize":9102695,"GearName":"normal"',
    '"Bitrate":2231446',
  ).replace('"GearName":"normal","PlayAddr":{"UrlList":["https://v16-webapp.tiktok.com/video/tos/useast2a/bitrate1/?a=1988\\u0026mime_type=video_mp4"]},',
    '"GearName":"normal","PlayAddr":{"UrlList":["https://v16-webapp.tiktok.com/video/tos/useast2a/bitrate1/?a=1988\\u0026mime_type=video_mp4"]}},null,');
  const info = await extract(new URL(VIDEO_URL), mockCtx({ text: html, finalUrl: VIDEO_URL, status: 200 }));
  // play + the distinct low bitrate survive; the duplicate normal entry and the
  // null entry are dropped without crashing
  assert.equal(info.formats.length, 2);
});
