import assert from "node:assert/strict";
import test from "node:test";
import plugin from "../index.ts";
import type { Info } from "@boy-offi9-inc/tidepull";

const extractor = plugin.extractors![0];

const POST = (video: unknown, id = "9x5t81") => JSON.stringify([
  { data: { children: [{ data: { id, title: "Test clip", is_video: true, media: { reddit_video: video } } }] } },
  { data: { children: [] } },
]);

const RV = {
  fallback_url: "https://v.redd.it/9x5t81/DASH_720.mp4?source=fallback",
  hls_url: "https://v.redd.it/9x5t81/HLSPlaylist.m3u8?a=1",
  dash_url: "https://v.redd.it/9x5t81/DASHPlaylist.mpd?a=1",
  has_audio: true,
};

const ctx = (body: string) => ({
  http: { text: async () => ({ text: body, finalUrl: "https://www.reddit.com/r/videos/comments/9x5t81/x/", status: 200 }) },
  log: { debug() {}, info() {}, warn() {}, error() {} },
}) as never;

test("suitable matches reddit post urls, not the rest of the internet", () => {
  assert.ok(extractor.suitable!(new URL("https://www.reddit.com/r/videos/comments/9x5t81/a_clip/")));
  assert.ok(extractor.suitable!(new URL("https://old.reddit.com/comments/9x5t81")));
  assert.ok(extractor.suitable!(new URL("https://v.redd.it/9x5t81")));
  assert.ok(!extractor.suitable!(new URL("https://www.reddit.com/r/videos/")));
  assert.ok(!extractor.suitable!(new URL("https://example.com/comments/9x5t81")));
});

test("video post yields hls, dash and video-only formats", async () => {
  const info = (await extractor.extract(new URL("https://www.reddit.com/r/videos/comments/9x5t81/a_clip/"), ctx(POST(RV)))) as unknown as Info;
  const ids = info.formats.map((f: { format_id: string }) => f.format_id);
  assert.deepEqual(ids, ["reddit-hls", "reddit-dash", "reddit-video"]);
  const videoOnly = info.formats.find((f: { format_id: string }) => f.format_id === "reddit-video")!;
  assert.equal(videoOnly.acodec, "none", "fallback video has no audio track");
});

test("crossposts resolve to the parent's media", async () => {
  const body = JSON.stringify([
    {
      data: {
        children: [
          {
            data: {
              id: "abc123",
              title: "cross",
              crosspost_parent_list: [{ id: "9x5t81", media: { reddit_video: RV } }],
            },
          },
        ],
      },
    },
    { data: { children: [] } },
  ]);
  const info = (await extractor.extract(new URL("https://www.reddit.com/r/videos/comments/abc123/x/"), ctx(body))) as unknown as Info;
  assert.equal(info.id, "9x5t81");
  assert.ok(info.formats.some((f: { format_id: string }) => f.format_id === "reddit-hls"));
});

test("slug and query are stripped before the .json call", async () => {
  const requested: string[] = [];
  const c = {
    http: { text: async (u: string) => { requested.push(u); return { text: POST(RV), finalUrl: u, status: 200 }; } },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as never;
  await extractor.extract(new URL("https://www.reddit.com/r/videos/comments/9x5t81/some_slug_here/?utm=x"), c);
  const jsonCall = requested.find((u) => u.includes(".json"));
  assert.ok(jsonCall, "a .json door was called");
  assert.equal(new URL(jsonCall!).pathname, "/r/videos/comments/9x5t81.json");
  assert.equal(new URL(jsonCall!).search, "?limit=1");
});

test("api error payloads surface as UPSTREAM_FAILED, not a parse crash", async () => {
  await assert.rejects(
    extractor.extract(new URL("https://www.reddit.com/r/x/comments/bad123/x/"), ctx(JSON.stringify({ error: 404, message: "Not Found" }))),
    (e: { code?: string }) => e.code === "UPSTREAM_FAILED",
  );
});

test("blocked page on all doors surfaces UPSTREAM_FAILED, not a fake success", async () => {
  await assert.rejects(
    extractor.extract(new URL("https://www.reddit.com/r/x/comments/bad123/x/"), ctx("<html>Blocked</html>")),
    (e: { code?: string }) => e.code === "UPSTREAM_FAILED",
  );
});

test("www blocked but old.reddit answers — fallback chain wins", async () => {
  const attempts: string[] = [];
  const c = {
    http: { text: async (u: string) => {
      attempts.push(u);
      if (u.includes("svc/shreddit")) throw new Error("HTTP 403 Blocked");
      if (u.startsWith("https://www.")) throw new Error("HTTP 403 Blocked");
      return { text: POST(RV), finalUrl: u, status: 200 };
    } },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as never;
  const info = (await extractor.extract(new URL("https://www.reddit.com/r/videos/comments/9x5t81/x/"), c)) as unknown as Info;
  const redditDoors = attempts.filter((u) => /reddit\.com/.test(u));
  assert.deepEqual(redditDoors.map((u) => new URL(u).host), ["www.reddit.com", "www.reddit.com", "www.reddit.com", "old.reddit.com"]);
  assert.ok(info.formats.some((f) => f.format_id === "reddit-hls"));
});

test("svc shreddit HTML carries the streams — json doors never called", async () => {
  const requested: string[] = [];
  const html = `<html><shreddit-post post-title="Warm clip"><shreddit-media hls-url="https://v.redd.it/9x5t81/HLSPlaylist.m3u8?a=1&amp;b=2" dash-url="https://v.redd.it/9x5t81/DASHPlaylist.mpd?a=1" fallback-url="https://v.redd.it/9x5t81/DASH_720.mp4?source=fallback"></shreddit-media></shreddit-post></html>`;
  const master = "#EXTM3U";
  const c = {
    http: { text: async (u: string) => {
      requested.push(u);
      return { text: u.includes("svc/shreddit") ? html : (u.includes("HLSPlaylist") ? master : "<html>Blocked</html>"), finalUrl: u, status: 200 };
    } },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as never;
  const info = (await extractor.extract(new URL("https://www.reddit.com/r/videos/comments/9x5t81/x/"), c)) as unknown as Info;
  assert.equal(requested.length, 3, "svc warm-up + www page + master manifest fetch");
  assert.equal(info.title, "Warm clip");
  assert.deepEqual(info.formats.map((f: { format_id: string }) => f.format_id), ["reddit-hls", "reddit-dash", "reddit-video"]);
  assert.ok(!info.formats[0].url.includes("&amp;"), "HTML entities unescaped");
});

test("old.reddit serves the post HTML page — data-hls-url is parsed", async () => {
  const html = `<!DOCTYPE html><html><title>_this is a test : r/videos</title><body><div class="reddit-video-player-root" data-hls-url="https://v.redd.it/9x5t81/HLSPlaylist.m3u8?f=hd" data-mpd-url="https://v.redd.it/9x5t81/DASHPlaylist.mpd?f=hd" data-mp4-url="https://v.redd.it/9x5t81/DASH_720.mp4?source=fallback"></div></body></html>`;
  let served = 0;
  const c = {
    http: { text: async (u: string) => {
      served++;
      const body = u.includes("old.reddit.com") ? html : "<html>Blocked</html>";
      return { text: body, finalUrl: u, status: 200 };
    } },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as never;
  const info = (await extractor.extract(new URL("https://www.reddit.com/r/videos/comments/9x5t81/x/"), c)) as unknown as Info;
  assert.ok(served >= 3, "svc + at least two json doors tried");
  assert.deepEqual(info.formats.map((f: { format_id: string }) => f.format_id), ["reddit-hls", "reddit-dash", "reddit-video"]);
  assert.equal(info.title, "_this is a test");
});


test("escaped-JSON stream urls inside the shreddit page are parsed", async () => {
  const html = `<html><shreddit-post post-title="Escaped"><script>{"hlsUrl":"https://v.redd.it/9x5t81/HLSPlaylist.m3u8?f=hd\u0026a=1"}</script></shreddit-post></html>`;
  const c = {
    http: { text: async (u: string) => ({ text: u.includes("svc/shreddit") ? html : "<html>Blocked</html>", finalUrl: u, status: 200 }) },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as never;
  const info = (await extractor.extract(new URL("https://www.reddit.com/r/videos/comments/9x5t81/x/"), c)) as unknown as Info;
  const hls = info.formats.find((f: { format_id: string }) => f.format_id === "reddit-hls");
  assert.ok(hls, "hls found in escaped json");
  assert.ok(hls.url.includes("&a=1"), "u0026 unescaped");
});


test("a master playlist is expanded into per-variant formats", async () => {
  const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=522000,RESOLUTION=640x360\nmedia_360.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720\nmedia_720.m3u8`;
  const c = {
    http: { text: async (u: string) => {
      if (u.includes("svc/shreddit")) return { text: '<html><shreddit-post post-title="M"></shreddit-post></html>', finalUrl: u, status: 200 };
      if (u.endsWith("media_360.m3u8") || u.endsWith("media_720.m3u8")) throw new Error("nope");
      if (u.includes("HLSPlaylist")) return { text: master, finalUrl: u, status: 200 };
      const page = '<html>\\u0022https://v.redd.it/9x5t81/HLSPlaylist.m3u8?a=1\\u0022</html>';
      return { text: u.includes(".json") ? "<html>Blocked</html>" : page, finalUrl: u, status: 200 };
    } },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as never;
  const info = (await extractor.extract(new URL("https://www.reddit.com/r/videos/comments/9x5t81/x/"), c)) as unknown as Info;
  const ids = info.formats.map((f: { format_id: string }) => f.format_id);
  assert.deepEqual(ids, ["reddit-hls-522000", "reddit-hls-1200000"]);
  assert.ok(info.formats[0].url.endsWith("media_360.m3u8"), "variant url resolved against the master base");
  assert.equal((info.formats.find((f: {format_id:string})=>f.format_id==="reddit-hls-1200000") as unknown as { resolution?: string })?.resolution, "1280x720");
});

test("id mismatch between URL and returned data is refused", async () => {
  const body = POST(RV, "other123");
  await assert.rejects(
    extractor.extract(new URL("https://www.reddit.com/r/videos/comments/9x5t81/x/"), ctx(body)),
    (e: { code?: string }) => e.code === "EXTRACTOR_BROKEN",
  );
});

test("gallery/image posts are honest UNSUPPORTED-style broken, not a fake success", async () => {
  const body = JSON.stringify([
    { data: { children: [{ data: { id: "g4ll3ry", title: "pics", is_gallery: true, media: null } }] } },
    { data: { children: [] } },
  ]);
  await assert.rejects(
    extractor.extract(new URL("https://www.reddit.com/r/pics/comments/g4ll3ry/x/"), ctx(body)),
    (e: { code?: string }) => e.code === "EXTRACTOR_BROKEN",
  );
});
