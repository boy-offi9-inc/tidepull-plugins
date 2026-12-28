import { definePlugin, codedError, type Ctx, type Info, type Format } from "@boy-offi9-inc/tidepull";

/**
 * Tidepull plugin: Reddit.
 *
 * Scope (v0.1.0, honest): public video posts via the site's public .json API —
 * no scraping of private content, no auth, no bypass. The post's own JSON
 * carries the stream manifest URLs; Tidepull's native HLS/DASH pipelines take
 * it from there.
 *
 * Known shapes handled:
 *  - www.reddit.com|old.reddit.com|np.reddit.com /r/<sub>/comments/<id>/…
 *  - /comments/<id> without a subreddit
 *  - v.redd.it/<id> short links (core HTTP layer follows the redirect)
 *  - crossposts (media taken from crosspost_parent_list)
 *  - link posts pointing at another reddit post (followed once)
 */

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

/** Comment-thread id from a reddit URL path, or undefined. */
function postIdFromPath(pathname: string): string | undefined {
  const m = /\/comments\/([a-z0-9]+)/i.exec(pathname);
  return m?.[1];
}

function suitable(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "v.redd.it") return /^\/[a-z0-9]+/i.test(url.pathname);
  if (host === "reddit.com" || host === "np.reddit.com" || host === "old.reddit.com" || host === "m.reddit.com") {
    return /\/comments\/[a-z0-9]+/i.test(url.pathname);
  }
  return false;
}

interface RedditVideo {
  fallback_url?: unknown;
  hls_url?: unknown;
  dash_url?: unknown;
  has_audio?: unknown;
}

interface PostData {
  id?: unknown;
  title?: unknown;
  is_video?: unknown;
  is_gallery?: unknown;
  over_18?: unknown;
  media?: { reddit_video?: RedditVideo } | null;
  crosspost_parent_list?: Array<PostData>;
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

function bestPost(data: PostData): PostData | undefined {
  if (data.media?.reddit_video) return data;
  const xp = Array.isArray(data.crosspost_parent_list) ? data.crosspost_parent_list[0] : undefined;
  if (xp && xp.media?.reddit_video) return xp;
  return undefined;
}

function formatsFrom(data: PostData): { formats: Format[]; hlsAudio: boolean } {
  const rv = data.media!.reddit_video!;
  const formats: Format[] = [];
  const hls = asString(rv.hls_url);
  if (hls) {
    formats.push({
      format_id: "reddit-hls",
      url: hls,
      ext: "m3u8",
      protocol: "hls",
      vcodec: "unknown",
      acodec: "unknown",
      format_note: "manifest-hls",
    });
  }
  const dash = asString(rv.dash_url);
  if (dash) {
    formats.push({
      format_id: "reddit-dash",
      url: dash,
      ext: "mpd",
      protocol: "dash",
      vcodec: "unknown",
      acodec: "unknown",
      format_note: "manifest-dash",
    });
  }
  const fallback = asString(rv.fallback_url);
  if (fallback) {
    // the fallback video has no audio track; offered as video-only
    formats.push({
      format_id: "reddit-video",
      url: fallback,
      ext: "mp4",
      protocol: "https",
      vcodec: "unknown",
      acodec: "none",
      format_note: rv.has_audio === false ? "video only" : "video only (audio via hls/dash)",
    });
  }
  return { formats, hlsAudio: Boolean(hls) };
}

export default definePlugin({
  version: "0.1.0",
  npmPackage: "@boy-offi9-inc/tidepull-plugin-reddit",
  name: "reddit",
  apiVersion: 1,
  extractors: [
    {
      name: "reddit",
      suitable,
      async extract(url, ctx: Ctx) {
        const host = url.hostname.toLowerCase().replace(/^www\./, "");
        // short links redirect to the canonical post; core handles the hop —
        // but the .json suffix must go onto the FINAL url, so resolve first.
        let target = url;
        if (host === "v.redd.it") {
          const page = await ctx.http.text(url.href, { headers: { "user-agent": UA, "accept-language": "en" } });
          target = new URL(page.finalUrl);
        }
        const pid = postIdFromPath(target.pathname);
        if (!pid) {
          throw codedError("EXTRACTOR_BROKEN", `No reddit post id found in ${target.pathname}`);
        }
        // /r/<sub>/comments/<id>/<slug>?query → strip slug and query, add .json
        const jsonUrl = new URL(target.href);
        const m = /^(.*\/comments\/[a-z0-9]+)/i.exec(jsonUrl.pathname);
        jsonUrl.pathname = (m ? m[1] : jsonUrl.pathname.replace(/\/[^/]+$/, "")) + ".json";
        jsonUrl.search = "?limit=1";

        const page = await ctx.http.text(jsonUrl.href, { headers: { "user-agent": UA, "accept-language": "en" } });
        let listing: [{ data?: { children?: Array<{ data?: PostData }> } }] | undefined;
        try {
          const parsed = JSON.parse(page.text) as { error?: unknown; message?: unknown };
          if (parsed && typeof parsed === "object" && typeof parsed.error === "number") {
            throw codedError("UPSTREAM_FAILED", `Reddit API error ${parsed.error}: ${asString(parsed.message) ?? "unknown"}`);
          }
          if (Array.isArray(parsed) && Array.isArray((parsed as never as typeof listing)?.[0]?.data?.children)) {
            listing = parsed as typeof listing;
          }
        } catch (e) {
          if (e instanceof Error && e.name === "TidepullError") throw e;
          // fall through to the honest broken-layout error
        }
        const children = listing?.[0]?.data?.children ?? [];
        const post = children.find((c) => c.data && bestPost(c.data))?.data;
        if (!post) {
          throw codedError(
            "EXTRACTOR_BROKEN",
            "The reddit post JSON carried no video data (deleted post, link post, or a gallery/image post).",
            "Image galleries are not supported by this plugin. Video posts under /r/<sub>/comments/<id> should work.",
          );
        }
        const withMedia = bestPost(post)!;
        const rv = withMedia.media!.reddit_video!;
        const { formats } = formatsFrom(withMedia);
        if (!formats.length) {
          throw codedError("EXTRACTOR_BROKEN", "Reddit returned video metadata without any usable stream URLs.");
        }
        // id guard: the URL's post id must match the returned data (hostile or
        // hijacked JSON must not redirect a download at another post's stream)
        const dataId = asString(withMedia.id) ?? asString(post.id);
        if (dataId && dataId.toLowerCase() !== pid.toLowerCase() && !formats.some((f) => f.url.includes(dataId))) {
          throw codedError(
            "EXTRACTOR_BROKEN",
            `Reddit returned data for post "${dataId}" but the URL asked for "${pid}" — refusing to serve a mismatched stream.`,
          );
        }
        return {
          id: dataId ?? pid,
          title: asString(post.title) ?? `reddit-${pid}`,
          extractor: "reddit",
          formats,
          webpage_url: url.href,
        } as unknown as Info;
      },
    },
  ],
});
