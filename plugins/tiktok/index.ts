import { definePlugin, codedError, type Ctx, type Info, type Format } from "@boy-offi9-inc/tidepull";

/**
 * Tidepull plugin: TikTok.
 *
 * Scope (v0.2.0, honest, tier-1 only): public video pages, extraction from the
 * page's own hydration JSON — `__UNIVERSAL_DATA_FOR_REHYDRATION__` (current
 * layout) with `SIGI_STATE` as the legacy fallback. No bot-wall, captcha or
 * signature bypass: if TikTok serves a challenge instead of the page, the
 * plugin fails with a coded error saying so rather than pretending.
 *
 * Known shapes handled:
 *  - www.tiktok.com/@user/video/<id>
  - m.tiktok.com / vm.tiktok.com / vt.tiktok.com short links (followed by core HTTP layer)
 *  - playAddr from itemStruct.video, plus bitRateList variants when present
 */

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

export default definePlugin({
  version: "0.2.4",
  npmPackage: "@boy-offi9-inc/tidepull-plugin-tiktok",
  name: "tiktok",
  apiVersion: 1,
  extractors: [
    {
      name: "tiktok",
      suitable: (url) => {
        const h = url.hostname.replace(/^www\./, "");
        if (h === "vm.tiktok.com" || h === "vt.tiktok.com") return true; // short links
        if (h === "m.tiktok.com") return true; // mobile share pages, shape varies
        if (h === "tiktok.com" || h.endsWith(".tiktok.com")) {
          // Video and photo-post pages (photo pages are handled with an honest
          // UNSUPPORTED instead of "no extractor can handle this URL").
          return /^\/@[^/]+\/(video|photo)\/\d+/.test(url.pathname) || /^\/[^/@]+\/(video|photo)\/\d+/.test(url.pathname);
        }
        return false;
      },
      async extract(url, ctx) {
        const page = await ctx.http.text(url.href, {
          headers: { "user-agent": UA, "accept-language": "en" },
        });
        const html = page.text;

        // Bot-wall detection BEFORE JSON parsing: TikTok redirects challenged
        // requests to /status?status=N or serves a slardar/captcha shell.
        // The old heuristic also matched /verify/i in the first 4 KB — that
        // substring appears in benign script names and false-positived. Only
        // unambiguous challenge markers count.
        if (page.finalUrl.includes("/status?") || /id="captcha"/i.test(html) || /verification(?:_|-)?(?:captcha|challenge)/i.test(html.slice(0, 4000))) {
          throw codedError(
            "RATE_LIMITED",
            "TikTok served a bot challenge instead of the video page (status redirect or captcha shell). " +
              "The plugin does not bypass bot walls.",
            "Retry later, or extract from a residential network (the site gates datacenter IPs). " +
              "Persistent failures: https://github.com/boy-offi9-inc/tidepull-plugins/issues",
          );
        }

        const wantId = canonicalVideoId(url);

        // New layout (2026-12): the shell carries an `api-data` stub instead of
        // hydration JSON. statusCode 10204 = video data withheld from logged-out
        // visitors (anonymous-view limiter). That is gated content, not a broken
        // extractor — ask for cookies honestly, never bypass.
        const apiStub = /<script id="api-data"[^>]*>([\s\S]*?)<\/script>/.exec(html);
        const stubStatus = apiStub ? /"statusCode":\s*(\d+)/.exec(apiStub[1])?.[1] : undefined;
        if (stubStatus === "10204") {
          throw codedError(
            "AUTH_REQUIRED",
            "TikTok now withholds video data from logged-out visitors (api-data statusCode 10204); the page HTML no longer contains any extractable media data.",
            "The site requires sign-in for video data. Export cookies.txt from a logged-in browser session and pass it to tidepull (see README, Cookies), or report at https://github.com/boy-offi9-inc/tidepull-plugins/issues",
          );
        }

        const item = universalItem(html, wantId) ?? sigiItem(html, wantId);
        if (!item) {
          // one-shot diagnosability: what page did we actually get?
          ctx.log.debug(`tiktok page: ${html.length} bytes | final=${page.finalUrl} | universal=${html.includes("__UNIVERSAL_DATA_FOR_REHYDRATION__")} sigi=${html.includes("SIGI_STATE")} api-data=${Boolean(apiStub)}`);
          throw codedError(
            "EXTRACTOR_BROKEN",
            "No hydration JSON (__UNIVERSAL_DATA_FOR_REHYDRATION__ / SIGI_STATE) found in the TikTok page. The page layout may have changed.",
            "Update the plugin (npm update @boy-offi9-inc/tidepull-plugin-tiktok) or report it at https://github.com/boy-offi9-inc/tidepull-plugins/issues",
          );
        }

        const video = item.video ?? {};
        const formats: Format[] = [];

        if (typeof video.playAddr === "string" && video.playAddr) {
          formats.push(format(url, video.playAddr, "play", video));
        }
        for (const br of video.bitRateList ?? []) {
          if (!br || typeof br !== "object") continue;
          if (br?.PlayAddr?.UrlList?.[0]) {
            const playUrl = br.PlayAddr.UrlList[0];
            if (typeof playUrl !== "string" || !playUrl) continue; // numeric/garbage URLs never enter the pipeline
            const f = format(url, playUrl, `bitrate-${br.GearName ?? br.Bitrate ?? "default"}`, video);
            f.tbr = Number(br.Bitrate) || undefined;
            f.filesize = Number(br.DataSize) || undefined;
            formats.push(f);
          }
        }
        // playAddr is frequently the same URL as bitRateList[0] — a duplicate
        // format list is noise; dedupe by URL, keeping the first (tagged) entry.
        const seen = new Set<string>();
        const deduped = formats.filter((f) => (seen.has(f.url) ? false : (seen.add(f.url), true)));
        formats.length = 0;
        formats.push(...deduped);
        // Photo-mode posts carry images, not video — be honest about it.
        if (formats.length === 0 && Array.isArray(item.imagePost?.images) && item.imagePost.images.length > 0) {
          throw codedError(
            "UNSUPPORTED",
            "This is a TikTok photo post (no video stream) — image posts are not supported by this plugin.",
          );
        }
        if (formats.length === 0) {
          throw codedError(
            "EXTRACTOR_BROKEN",
            "Found the TikTok item data but no playAddr/bitRateList inside — the site's video metadata shape may have changed.",
            "Update the plugin or report it at https://github.com/boy-offi9-inc/tidepull-plugins/issues",
          );
        }

        const id = String(item.id ?? canonicalVideoId(url) ?? "video");
        return {
          id,
          title: String(item.desc ?? "TikTok video").trim() || "TikTok video",
          extractor: "tiktok",
          webpage_url: url.href,
          thumbnail: typeof video.cover === "string" ? video.cover : undefined,
          duration: Number(video.duration) || undefined,
          uploader: item.author?.uniqueId ? `@${item.author.uniqueId}` : undefined,
          upload_date: formatUploadDate(item.createTime),
          formats,
        } satisfies Info;
      },
    },
  ],
});

function format(webpage: URL, playUrl: string, tag: string, video: Record<string, unknown>): Format {
  return {
    format_id: `tiktok-${tag}`,
    url: playUrl,
    ext: "mp4",
    protocol: "https",
    width: Number(video.width) || undefined,
    height: Number(video.height) || undefined,
    vcodec: "h264",
    acodec: "aac",
    format_note: "TikTok serves playAddr with a signed URL; no cookies required for public videos",
    http_headers: { "user-agent": UA, referer: webpage.origin + "/" },
  };
}

/**
 * Current layout: <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{...}</script>.
 * Real payload shape (verified against live pages):
 *   data.__DEFAULT_SCOPE__["webapp.video-detail"].itemInfo.itemStruct
 * The older `__scope__` → `ItemModule.<id>` lookup is kept as a fallback for
 * pages still serving that shape.
 */
function universalItem(html: string, wantId?: string): TikTokItem | undefined {
  const m = /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>(.*?)<\/script>/s.exec(html);
  if (!m) return undefined;
  let data: unknown;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return undefined;
  }
  const root = data as Record<string, any>;

  // Current shape: __DEFAULT_SCOPE__ → webapp.video-detail → itemInfo.itemStruct
  const detail = root?.__DEFAULT_SCOPE__?.["webapp.video-detail"];
  const current = detail?.itemInfo?.itemStruct;
  if (current && typeof current === "object" && (wantId === undefined || (!!current.id && String(current.id) === wantId))) {
    return current as TikTokItem;
  }
  // Some payloads carry multiple variants/debug data; take any itemStruct that
  // matches the requested id, ignoring status codes and detail-less stubs.
  if (detail && typeof detail === "object") {
    for (const v of Object.values<any>(detail)) {
      const it = v?.itemInfo?.itemStruct;
      if (it && typeof it === "object" && wantId !== undefined && String(it.id) === wantId) return it as TikTokItem;
    }
  }

  // Legacy shape: __scope__ → ItemModule.<id> → itemStruct (pick by id when known)
  const scope = root?.__scope__ as Record<string, unknown> | undefined;
  if (scope && typeof scope === "object") {
    if (wantId) {
      const exact = (scope[`ItemModule.${wantId}`] as { itemStruct?: TikTokItem } | undefined)?.itemStruct;
      if (exact) return exact;
    }
    for (const key of Object.keys(scope)) {
      if (!key.startsWith("ItemModule.")) continue;
      const item = (scope[key] as { itemStruct?: TikTokItem })?.itemStruct;
      if (!item) continue;
      if (wantId === undefined || (!!item.id && String(item.id) === wantId)) return item;
    }
  }
  return undefined;
}

/**
 * Legacy layout: <script id="SIGI_STATE" type="application/json">{...}</script>,
 * ItemModule map. Prefer the item whose id matches the URL — ItemModule can
 * carry related videos, and the old Object.values()[0] pick could return one.
 */
function sigiItem(html: string, wantId?: string): TikTokItem | undefined {
  const m = /<script id="SIGI_STATE"[^>]*>(.*?)<\/script>/s.exec(html);
  if (!m) return undefined;
  try {
    const items = JSON.parse(m[1])?.ItemModule as Record<string, TikTokItem> | undefined;
    if (!items) return undefined;
    if (wantId && items[wantId]) return items[wantId];
    if (wantId) {
      const match = Object.values(items).find((it) => it && String(it.id) === wantId);
      if (match) return match;
    }
    return Object.values(items)[0];
  } catch {
    return undefined;
  }
}

function canonicalVideoId(url: URL): string | undefined {
  const m = /\/(?:video|photo)\/(\d+)/.exec(url.pathname);
  return m?.[1];
}

function formatUploadDate(createTime: unknown): string | undefined {
  const sec = Number(createTime);
  if (!Number.isFinite(sec) || sec <= 0) return undefined;
  const d = new Date(sec * 1000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** Only the fields we read — TikTok's real itemStruct is far bigger. */
interface TikTokItem {
  id?: string;
  desc?: string;
  createTime?: unknown;
  author?: { uniqueId?: string };
  video?: {
    playAddr?: string;
    cover?: string;
    width?: unknown;
    height?: unknown;
    duration?: unknown;
    bitRateList?: Array<{
      Bitrate?: unknown;
      DataSize?: unknown;
      GearName?: unknown;
      PlayAddr?: { UrlList?: string[] };
    }>;
  };
  imagePost?: { images?: unknown[] };
}

/** Ctx is structural; silence unused-param lint if core ever narrows the type. */
export type { Ctx };
