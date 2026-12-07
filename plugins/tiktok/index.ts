import { definePlugin, codedError, type Ctx, type Info, type Format } from "@boy-offi9-inc/tidepull";

/**
 * Tidepull plugin: TikTok.
 *
 * Scope (v0.1.0, honest, tier-1 only): public video pages, extraction from the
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

const UA = "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

export default definePlugin({
  version: "0.1.0",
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
          // Video pages only.
          return /^\/@[^/]+\/video\/\d+/.test(url.pathname) || /^\/[^/@]+\/video\/\d+/.test(url.pathname);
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
        if (page.finalUrl.includes("/status?") || /id="captcha"/i.test(html) || /verify/i.test(html.slice(0, 4000)) && !/rehydration/i.test(html)) {
          throw codedError(
            "RATE_LIMITED",
            "TikTok served a bot challenge instead of the video page (status redirect or captcha shell). " +
              "The plugin does not bypass bot walls.",
            "Retry later, or extract from a residential network (the site gates datacenter IPs). " +
              "Persistent failures: https://github.com/boy-offi9-inc/tidepull-plugins/issues",
          );
        }

        const item = universalItem(html) ?? sigiItem(html);
        if (!item) {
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
            const f = format(url, br.PlayAddr.UrlList[0], `bitrate-${br.GearName ?? br.Bitrate ?? "default"}`, video);
            f.tbr = Number(br.Bitrate) || undefined;
            f.filesize = Number(br.DataSize) || undefined;
            formats.push(f);
          }
        }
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

/** Current layout: <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{...}</script>, ItemModule.<id>. */
function universalItem(html: string): TikTokItem | undefined {
  const m = /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>(.*?)<\/script>/s.exec(html);
  if (!m) return undefined;
  let data: unknown;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return undefined;
  }
  const scope = (data as Record<string, Record<string, unknown>>)?.__scope__ ?? {};
  for (const key of Object.keys(scope)) {
    if (!key.startsWith("ItemModule.")) continue;
    const item = (scope[key] as { itemStruct?: TikTokItem })?.itemStruct;
    if (item) return item;
  }
  return undefined;
}

/** Legacy layout: <script id="SIGI_STATE" type="application/json">{...}</script>, ItemModule map. */
function sigiItem(html: string): TikTokItem | undefined {
  const m = /<script id="SIGI_STATE"[^>]*>(.*?)<\/script>/s.exec(html);
  if (!m) return undefined;
  try {
    const items = JSON.parse(m[1])?.ItemModule as Record<string, TikTokItem> | undefined;
    if (!items) return undefined;
    return Object.values(items)[0];
  } catch {
    return undefined;
  }
}

function canonicalVideoId(url: URL): string | undefined {
  const m = /\/video\/(\d+)/.exec(url.pathname);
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
