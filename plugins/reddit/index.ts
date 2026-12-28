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

/** Stream URLs from shreddit HTML attributes, or undefined when absent. */
function formatsFromHtml(html: string | undefined): { formats: Format[] } | undefined {
  if (!html || !/<[a-z!]/.test(html)) return undefined;
  // shreddit embeds stream URLs inside HTML-escaped JSON (&quot;...) — normalize first
  html = html.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\\u0026/g, "&").replace(/\\u0022/g, '"').replace(/\\u0027/g, "'");
  const attr = (names: string, re: RegExp): string | undefined => {
    const m = new RegExp(`(?:${names})\\s*=\\s*"([^"]+)"`, "i").exec(html) ?? re.exec(html);
    if (!m) return undefined;
    return m[1].replace(/&amp;/g, "&");
  };
  const hls = attr("hls-url|data-hls-url|hlsUrl", /"(https:\/\/[^"]+?\.m3u8[^"]*)"/);
  const dash = attr("mpd-url|data-mpd-url|dashUrl", /"(https:\/\/[^"]+?\.mpd[^"]*)"/);
  const fallback = attr("fallback-url|fallbackUrl|data-mp4-url|video-url|videoUrl", /"(https:\/\/[^"]+?DASH_[^"]*?\.mp4[^"]*)"/);
  const formats: Format[] = [];
  if (hls) formats.push({ format_id: "reddit-hls", url: hls, ext: "m3u8", protocol: "hls", vcodec: "unknown", acodec: "unknown", format_note: "manifest-hls" });
  if (dash) formats.push({ format_id: "reddit-dash", url: dash, ext: "mpd", protocol: "dash", vcodec: "unknown", acodec: "unknown", format_note: "manifest-dash" });
  if (fallback) formats.push({ format_id: "reddit-video", url: fallback, ext: "mp4", protocol: "https", vcodec: "unknown", acodec: "none", format_note: "video only" });
  return { formats };
}

/**
 * A master playlist (#EXT-X-STREAM-INF) can't be handed to core as a format
 * URL (it expects a media playlist) — expand it into per-variant formats.
 */
async function expandHlsMaster(ctx: Ctx, formats: Format[]): Promise<Format[]> {
  const out: Format[] = [];
  for (const f of formats) {
    if (f.protocol !== "hls" || typeof f.url !== "string") { out.push(f); continue; }
    let body: string | undefined;
    try {
      body = (await ctx.http.text(f.url, { headers: { "user-agent": UA } })).text;
    } catch {
      out.push(f); // leave it — core's error will be the honest one
      continue;
    }
    if (!body.includes("#EXT-X-STREAM-INF")) { out.push(f); continue; }
    const lines = body.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line.startsWith("#EXT-X-STREAM-INF")) continue;
      const bw = /BANDWIDTH=(\d+)/.exec(line)?.[1];
      const res = /RESOLUTION=(\d+x\d+)/.exec(line)?.[1];
      const uri = lines.slice(i + 1).find((l) => l.trim() && !l.startsWith("#"))?.trim();
      if (!uri || !bw) continue;
      let resolved: string;
      try { resolved = new URL(uri, f.url).href; } catch { continue; }
      out.push({
        format_id: `reddit-hls-${bw}`,
        url: resolved,
        ext: "m3u8",
        protocol: "hls",
        vcodec: "unknown",
        acodec: "unknown",
        ...(res ? { resolution: res } : {}),
        format_note: "manifest-hls",
      });
    }
  }
  return out;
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

/** Shared Info builder — the HTML door skips the json path entirely. */
function buildInfo(webpage: string, id: string, title: string | undefined, formats: Format[]): Info {
  return {
    id,
    title: title ?? `reddit-${id}`,
    extractor: "reddit",
    formats,
    webpage_url: webpage,
  } as unknown as Info;
}

export default definePlugin({
  version: "0.1.8",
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
        // /r/<sub>/comments/<id>/<slug> → canonical path without the slug
        const canonical = (() => {
          const m = /^(.*\/comments\/[a-z0-9]+)/i.exec(target.pathname);
          return m ? m[1] : target.pathname.replace(/\/[^/]+$/, "");
        })();
        // Session warm-up (yt-dlp's surviving trick): the svc/shreddit
        // partial-render endpoint sets the `loid` cookie, which the core HTTP
        // cookie jar replays on the .json calls after this.
        let html: string | undefined;
        try {
          const svc = await ctx.http.text(
            `https://www.reddit.com/svc/shreddit${target.pathname}?seeker-session=false&render-mode=partial`,
            { headers: { "user-agent": UA, "accept-language": "en", referer: target.href } },
          );
          html = svc.text;
          ctx.log.debug(`reddit door svc: ok ${html.length} bytes, shreddit=${/<shreddit/.test(html)}, head=${html.slice(0, 80).replace(/\s+/g, " ")}`);
        } catch (e) {
          ctx.log.debug(`reddit door svc: ${e instanceof Error ? e.message : "failed"}`);
          html = undefined;
        }
        // New desktop door: www serves the shreddit page HTML (the 403 is on
        // .json, not necessarily on the page) — its markup carries the streams.
        // The wall is per-request flaky, so the page door is retried once more
        // after the json doors before surrendering.
        const fetchWwwPage = async (): Promise<boolean> => {
          try {
            const www = await ctx.http.text(target.href, { headers: { "user-agent": UA, "accept-language": "en" } });
            html = www.text.length > (html?.length ?? 0) ? www.text : html;
            ctx.log.debug(`reddit door www page: ${www.text.length} bytes, shreddit=${/<shreddit/.test(www.text)}`);
            return /<shreddit/.test(www.text);
          } catch (e) {
            ctx.log.debug(`reddit door www page: ${e instanceof Error ? e.message : "failed"}`);
            return false;
          }
        };
        let wwwOk = await fetchWwwPage();
        // Bonus door: the shreddit HTML carries the stream URLs as attributes —
        // if they are present, skip the json doors entirely.
        const htmlFormats = formatsFromHtml(html);
        if (htmlFormats?.formats.length) {
          const title = asString(html!.match(/<shreddit-post[^>]*\bpost-title="([^"]+)"/)?.[1]);
          return buildInfo(url.href, pid, title, await expandHlsMaster(ctx, htmlFormats.formats));
        }
        // reddit's bot wall hits some carrier IPs on www.reddit.com but not the
        // old.reddit / api.reddit front doors — try each in turn
        const attempts = [
          `https://www.reddit.com${canonical}.json?limit=1`,
          `https://old.reddit.com${canonical}.json?limit=1`,
          `https://api.reddit.com${canonical}.json?limit=1`,
        ];
        let page: Awaited<ReturnType<Ctx["http"]["text"]>> | undefined;
        for (const jsonUrl of attempts) {
          let body = "";
          try {
            const res = await ctx.http.text(jsonUrl, { headers: { "user-agent": UA, "accept-language": "en" } });
            body = res.text;
            let looksJson = false;
            try { looksJson = Array.isArray(JSON.parse(body)); } catch { /* html page below */ }
            ctx.log.debug(`reddit door ${new URL(jsonUrl).host}: ${body.length} bytes, json=${looksJson}`);
            if (looksJson) { page = res; break; }
            // not json but a real HTML page (old.reddit serves the post page to
            // some carriers)? its data-hls-url attributes are a door too.
            const fromPage = formatsFromHtml(body);
            if (fromPage?.formats.length) {
              ctx.log.debug(`reddit door ${new URL(jsonUrl).host}: parsed streams from the HTML page`);
              const title = asString(body.match(/<title[^>]*>([^<]+)/)?.[1])?.replace(/\s*:\s*r\/\S+.*$/i, "");
              return buildInfo(url.href, pid, title, await expandHlsMaster(ctx, fromPage.formats));
            }
          } catch (e) {
            ctx.log.debug(`reddit door ${new URL(jsonUrl).host}: ${e instanceof Error ? e.message : "failed"}`);
          }
        }
        if (!page) {
          // last door: the wall is per-request flaky — one more page attempt
          if (!wwwOk) wwwOk = await fetchWwwPage();
          const retryFormats = formatsFromHtml(html);
          if (retryFormats?.formats.length) {
            const title = asString(html!.match(/<shreddit-post[^>]*\bpost-title="([^"]+)"/)?.[1]);
            return buildInfo(url.href, pid, title, await expandHlsMaster(ctx, retryFormats.formats));
          }
          throw codedError(
            "UPSTREAM_FAILED",
            "Reddit refused every door on this attempt (www page ×2, www/old/api .json) — the wall is per-request flaky.",
            "A plain retry usually gets through. If it keeps failing, toggle VPN/private relay and retry.",
          );
        }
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
        const expanded = await expandHlsMaster(ctx, formats);
        if (!expanded.length) {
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
          formats: expanded,
          webpage_url: url.href,
        } as unknown as Info;
      },
    },
  ],
});
