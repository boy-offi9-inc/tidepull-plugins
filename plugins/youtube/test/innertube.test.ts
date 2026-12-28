import assert from "node:assert/strict";
import test from "node:test";
import type { Ctx } from "@boy-offi9-inc/tidepull";
import plugin from "../index.ts";

const extractor = plugin.extractors![0];
const VIDEO_URL = "https://www.youtube.com/watch?v=abc123";

// The Dec 2026 skeleton layout: the HTML player response carries formats with
// neither url nor signatureCipher, so tier 1 yields nothing and tier 2 (innertube
// POST) must produce the real urls.
const SKELETON_HTML = `<html><script>ytInitialPlayerResponse = ${JSON.stringify({
  videoDetails: { videoId: "abc123", title: "Test video" },
  playabilityStatus: { status: "OK" },
  streamingData: {
    formats: [{ itag: 18, mimeType: "video/mp4", bitrate: 1, quality: "360p", signatureCipher: "s=x&sp=sig&url=https://cf.example/v.mp4" }],
    adaptiveFormats: [
      { itag: 137, mimeType: "video/mp4", bitrate: 2, quality: "1080p", width: 1920, height: 1080 },
      { itag: 140, mimeType: "audio/mp4", bitrate: 3, quality: "tiny" },
    ],
  },
})};</script></html>`;

const INNER_MOCK = {
  request: async (u: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => ({
    status: 200,
    // eslint-disable-next-line require-await
    text: async () => JSON.stringify({
      playabilityStatus: { status: "OK" },
      streamingData: {
        formats: [],
        adaptiveFormats: [
          { itag: 137, mimeType: "video/mp4", bitrate: 2, quality: "1080p", width: 1920, height: 1080, url: "https://cf.example/fhd.mp4?n=short" },
          { itag: 140, mimeType: "audio/mp4", bitrate: 3, quality: "tiny", url: "https://cf.example/audio.mp4?n=short" },
        ],
        hlsManifestUrl: "https://cf.example/master.m3u8",
      },
    }),
  }),
  text: async () => ({ text: SKELETON_HTML, finalUrl: VIDEO_URL, status: 200 }),
};

test("skeleton page falls back to innertube tier-2: manifest wins over PO-gated direct urls", async () => {
  const info = (await extractor.extract(new URL(VIDEO_URL), { http: INNER_MOCK, log: { debug() {}, info() {}, warn() {} } } as never)) as { formats: Array<{ format_id: string; url: string }> };
  const manifest = info.formats.find((f) => f.format_id === "yt-hls-manifest");
  assert.ok(manifest, "expected the yt-hls-manifest format from tier 2");
  assert.strictEqual(manifest.url, "https://cf.example/master.m3u8");
  // direct googlevideo urls 403 without a PO token — they must not be offered when a manifest exists
  assert.ok(info.formats.every((f) => !f.url.startsWith("https://cf.example/fhd") && !f.url.startsWith("https://cf.example/audio")), "no PO-gated direct urls alongside the manifest");
});

test("ANDROID without a manifest harvests one from the IOS client", async () => {
  // ANDROID responses carry no hlsManifestUrl on VOD; the IOS call does.
  const mock = {
    ...INNER_MOCK,
    // eslint-disable-next-line require-await
    request: async (_u: string, init?: { headers?: Record<string, string> }) => {
      const ios = init?.headers?.["x-youtube-client-name"] === "5";
      const streamingData = ios
        ? { formats: [], adaptiveFormats: [], hlsManifestUrl: "https://cf.example/ios/master.m3u8" }
        : { formats: [], adaptiveFormats: [{ itag: 133, mimeType: "video/mp4", bitrate: 2, quality: "240p", url: "https://cf.example/240.mp4?n=short" }] };
      return { status: 200, text: async () => JSON.stringify({ playabilityStatus: { status: "OK" }, streamingData }) };
    },
  };
  const info = (await extractor.extract(new URL(VIDEO_URL), { http: mock, log: { debug() {}, info() {}, warn() {} } } as never)) as { formats: Array<{ format_id: string; url: string }> };
  const manifest = info.formats.find((f) => f.format_id === "yt-hls-manifest");
  assert.ok(manifest, "expected the harvested yt-hls-manifest");
  assert.strictEqual(manifest.url, "https://cf.example/ios/master.m3u8");
  assert.ok(info.formats.length === 1, `manifest-only, got ${info.formats.length}`);
});

test("tier-2 direct formats are deduped per itag", async () => {
  const mock = {
    ...INNER_MOCK,
    // eslint-disable-next-line require-await
    request: async () => ({
      status: 200,
      text: async () => JSON.stringify({
        playabilityStatus: { status: "OK" },
        streamingData: { formats: [], adaptiveFormats: [
          { itag: 133, mimeType: "video/mp4", bitrate: 2, quality: "240p", url: "https://cf.example/240.mp4" },
          { itag: 133, mimeType: "video/mp4", bitrate: 2, quality: "240p", url: "https://cf.example/240.mp4" },
        ] },
      }),
    }),
  };
  const info = (await extractor.extract(new URL(VIDEO_URL), { http: mock, log: { debug() {}, info() {}, warn() {} } } as never)) as { formats: Array<{ format_id: string }> };
  const ids = info.formats.map((f) => f.format_id);
  assert.strictEqual(new Set(ids).size, ids.length, "no duplicate format ids");
});

test("innertube LOGIN_REQUIRED surfaces as coded AUTH_REQUIRED", async () => {
  const mock = {
    ...INNER_MOCK,
    // eslint-disable-next-line require-await
    request: async () => ({ status: 200, text: async () => JSON.stringify({ playabilityStatus: { status: "LOGIN_REQUIRED", reason: "Sign in to confirm you're not a bot" }, streamingData: {} }) }),
  };
  await assert.rejects(
    extractor.extract(new URL(VIDEO_URL), { http: mock, log: { debug() {}, info() {}, warn() {} } } as never),
    (e: import("@boy-offi9-inc/tidepull").TidepullError) => e.code === "AUTH_REQUIRED" && e.exitCode === 77,
  );
});

test("innertube transport failure falls through to the honest EXTRACTOR_BROKEN", async () => {
  const mock = {
    ...INNER_MOCK,
    // eslint-disable-next-line require-await
    request: async () => { throw new Error("connection refused"); },
  };
  await assert.rejects(
    extractor.extract(new URL(VIDEO_URL), { http: mock, log: { debug() {}, info() {}, warn() {} } } as never),
    (e: import("@boy-offi9-inc/tidepull").TidepullError) => e.code === "EXTRACTOR_BROKEN",
  );
});
