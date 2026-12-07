import assert from "node:assert/strict";
import test from "node:test";
import { testPlugin } from "../../../helpers/src/test-plugin.ts";
import plugin from "../index.ts";

const t = testPlugin(plugin);
const VIDEO_URL = "https://video.example.com/watch/clip-123";

const ogFixture = {
  text: `<!DOCTYPE html><html><head>
<title>Example Video</title>
<meta property="og:title" content="Example Video">
<meta property="og:image" content="https://cdn.example.com/thumb.jpg">
<meta property="og:video" content="https://cdn.example.com/media/clip-123.mp4">
<meta property="og:audio" content="https://cdn.example.com/media/clip-123.mp3">
</head><body><video src="/media/fallback.mp4"></video></body></html>`,
  finalUrl: VIDEO_URL,
  status: 200,
};

test("contract: apiVersion 1, named, extractor shape complete", () => {
  const r = t.contract();
  assert.deepEqual(r.problems, []);
  assert.equal(r.name, "og-video");
  assert.deepEqual(r.extractors, ["og-video"]);
});

test("suitability: template host + subdomains only", () => {
  const failures = t.suitability([
    ["https://video.example.com/watch/abc", true],
    ["https://cdn.video.example.com/v/1", true],
    ["https://other.com/watch/abc", false],
    ["https://video.example.com.evil.io/watch/abc", false],
  ]);
  assert.deepEqual(failures, []);
});

test("extract: og:video + og:audio, relative <video src> NOT fetched", async () => {
  const { info, requests } = await t.extract(VIDEO_URL, ogFixture);
  assert.equal(info.title, "Example Video");
  assert.equal(info.thumbnail, "https://cdn.example.com/thumb.jpg");
  const urls = (info.formats ?? []).map((f) => f.url as string);
  assert.ok(urls.includes("https://cdn.example.com/media/clip-123.mp4"));
  assert.ok(urls.includes("https://cdn.example.com/media/clip-123.mp3"));
  // og metas win; the relative fallback was never resolved/fetched
  assert.ok(!urls.some((u) => u.endsWith("/media/fallback.mp4")));
  assert.deepEqual(requests, [VIDEO_URL]);
  const video = (info.formats ?? []).find((f) => (f.url as string).includes("clip-123.mp4"))!;
  assert.equal(video.protocol, "https");
  assert.equal(video.vcodec, "unknown");
  assert.equal(video.acodec, "none");
  const audio = (info.formats ?? []).find((f) => (f.url as string).includes("clip-123.mp3"))!;
  assert.equal(audio.vcodec, "none");
});

test("extract: JSON-LD VideoObject contentUrl", async () => {
  const { info } = await t.extract("https://video.example.com/ld/7", {
    text: `<!DOCTYPE html><html><head><script type="application/ld+json">
{"@type":"VideoObject","contentUrl":"https://cdn.example.com/ld/episode-7.webm","embedUrl":"https://cdn.example.com/embed/7"}
</script></head><body></body></html>`,
    finalUrl: "https://video.example.com/ld/7",
    status: 200,
  });
  const urls = (info.formats ?? []).map((f) => f.url as string);
  assert.ok(urls.includes("https://cdn.example.com/ld/episode-7.webm"));
});

test("extract: bare <video src> fallback when no metas or JSON-LD exist", async () => {
  const { info } = await t.extract("https://video.example.com/bare", {
    text: `<html><body><video src='https://cdn.example.com/x.mov'></video></body></html>`,
    finalUrl: "https://video.example.com/bare",
    status: 200,
  });
  const formats = info.formats ?? [];
  assert.equal(formats.length, 1);
  assert.equal(formats[0].url, "https://cdn.example.com/x.mov");
  assert.equal((formats[0] as { ext?: string }).ext, "mov");
});

test("extractFails: empty page throws coded EXTRACTOR_BROKEN with a remedy", async () => {
  const err = await t.extractFails(VIDEO_URL, {
    text: "<html><body>nothing</body></html>",
    finalUrl: VIDEO_URL,
    status: 200,
  }, "EXTRACTOR_BROKEN");
  assert.match(err.message, /No og:video/);
  assert.equal(typeof err.remedy, "string");
});
