import { definePlugin, TidepullError, codedError, type Ctx, type Info } from "@boy-offi9-inc/tidepull";

/** Extracts the stream URL from a public SoundCloud track page.
 *
 *  Scope (v0.2.0, honest): public tracks only. The page's script data embeds
 *  `/media/...` endpoints that answer with the real stream location once the
 *  site's public frontend `client_id` is appended — the same id SoundCloud's
 *  own web player uses, scraped from the served JS assets. No OAuth, no
 *  private-content bypass; everything stays on public pages.
 */
export default definePlugin({
  version: "0.2.13",
  npmPackage: "@boy-offi9-inc/tidepull-plugin-soundcloud",
  name: "soundcloud",
  apiVersion: 1,
  extractors: [
    {
      name: "soundcloud",
      suitable: (url) => suitable(url),
      async extract(url, ctx) {
        const page = await ctx.http.text(url.href, { headers: { "user-agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36", "accept-language": "en" } });
        const html = page.text;
        const metas = metaTags(html);
        const metaContent = (prop: string) =>
          metas.find((t) => (t.property ?? "").toLowerCase() === prop)?.content;

        const formats: Info["formats"] = [];

        for (const prop of ["og:audio", "og:audio:secure_url"]) {
          const content = metaContent(prop);
          if (content) addFormat(formats, content, url, "og-audio", bitrateFrom(content));
        }

        for (const raw of jsonLdBlocks(html)) {
          for (const obj of flattenJsonLd(raw)) {
            if (!String(obj["@type"] ?? "").toLowerCase().includes("audioobject")) continue;
            for (const key of ["contentUrl", "embedUrl"]) {
              const value = obj[key];
              if (typeof value === "string" && isStreamUrl(value)) addFormat(formats, value, url, "jsonld", bitrateFrom(value));
            }
          }
        }

        // The old pattern required a literal "https://" in the raw HTML, but the
        // page's JSON embeds URLs ESCAPED (https:\/\/...) — those were all missed.
        // Match any quoted URL-shaped value and let JSON.parse unescape it (B12).
        // SoundCloud labels each transcoding with a preset (aac_160k, mp3_2_0, ...)
        // in the same JSON object as the url — use it as the format label so -F
        // shows per-rendition rows instead of N identical ones. Match both key
        // orders (preset before or after url), then fall back to bare urls.
        const presetUrl = /"preset":"([a-z0-9_]+)"[^{}]*?"url":"([^"]*(?:\/progressive|\/stream|\/media\/)[^"]*)"/g;
        const urlPreset = /"url":"([^"]*(?:\/progressive|\/stream|\/media\/)[^"]*)"[^{}]*?"preset":"([a-z0-9_]+)"/g;
        const addScFormat = (raw: string, preset: string | undefined) => {
          let candidate: string;
          try { candidate = JSON.parse(`"${raw}"`) as string; } catch { return; }
          try {
            const u = new URL(candidate, url);
            if (u.protocol !== "https:" && u.protocol !== "http:") return;
            const abr = preset ? bitrateFrom(preset) : bitrateFrom(raw);
            addFormat(formats, u.href, url, preset ?? "script-data", abr);
          } catch { /* not a URL — skip */ }
        };
        for (const m of html.matchAll(presetUrl)) addScFormat(m[2], m[1]);
        for (const m of html.matchAll(urlPreset)) addScFormat(m[1], m[2]);
        for (const m of html.matchAll(/"url":"([^"]*(?:\/progressive|\/stream|\/media\/)[^"]*)"/g)) {
          addScFormat(m[1], undefined); // already-labeled urls dedupe in addFormat
        }

        // Media endpoints (/media/.../stream/hls) answer 401 without the frontend's
        // client_id. The new (Next.js) web app embeds it INLINE in the page HTML
        // (client_id=<32hex> in the app config); older layouts carried it in the
        // served JS assets — try inline first, then assets.
        const mediaEndpoints = formats.filter((f) => /\/media\/.+\/(?:stream|progressive)/.test(f.url));
        if (mediaEndpoints.length > 0) {
          const inlineId = /client_id[=":\s]+([0-9a-zA-Z]{32})/.exec(html)?.[1];
          // Gather candidate ids, then validate: a stale (rotated) id 401s on the
          // /media/ endpoint. Try candidates in order (inline first, then assets)
          // and keep the first one the endpoint actually accepts.
          const candidates: string[] = [];
          if (inlineId) candidates.push(inlineId);
          for (const m of html.matchAll(/"client_id":"([0-9a-zA-Z]{32})"/g)) {
            if (!candidates.includes(m[1])) candidates.push(m[1]);
          }
          let clientId: string | undefined;
          const probe = mediaEndpoints[0];
          for (const cand of candidates.slice(0, 4)) {
            if (await clientAuthorizes(cand, probe.url, ctx)) { clientId = cand; break; }
          }
          // All inline candidates stale → still hunt the served JS assets for a fresh id.
          if (!clientId) clientId = await findClientId(html, ctx, url);
          if (!clientId) {
            throw codedError(
              "EXTRACTOR_BROKEN",
              "Found /media/ stream endpoints but no client_id to authorize them — SoundCloud's page layout may have changed.",
              "Update the plugin (npm update @boy-offi9-inc/tidepull-plugin-soundcloud) or report it at https://github.com/boy-offi9-inc/tidepull-plugins/issues",
            );
          }
          if (clientId) {
            const resolved: Info["formats"] = [];
            // The page lists several /media/ URLs per rendition (same preset,
            // different auth tokens) — keep the first per preset so -F shows
            // one row per quality, not ~8 copies of it.
            const seenPresets = new Set<string>();
            for (const f of mediaEndpoints) {
              if (seenPresets.has(f.format_id)) continue;
              try {
                const auth = new URL(f.url);
                auth.searchParams.set("client_id", clientId);
                const res = await ctx.http.text(auth.href, { headers: { "user-agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36" } });
                const body = JSON.parse(res.text) as { url?: string };
                if (typeof body.url !== "string") continue;
                // resolved media URLs come from API JSON — only http(s) may
                // become a real format (a javascript: URL must never become a downloadable format).
                if (!/^https?:/i.test(body.url)) continue;
                seenPresets.add(f.format_id);
                const isPlaylist = /\.m3u8(?:[?#]|$)/.test(body.url);
                resolved.push({
                  format_id: `${f.format_id}-resolved`,
                  url: body.url,
                  ext: isPlaylist ? "mp4" : guessExt(body.url),
                  protocol: isPlaylist ? "hls" : "https",
                  vcodec: "none",
                  acodec: isPlaylist ? "unknown" : guessExt(body.url) === "mp3" ? "mp3" : "unknown",
                  format_note: `${f.format_note} (${isPlaylist ? "hls" : "progressive"})`,
                  ...(f.abr ? { abr: f.abr } : {}),
                });
              } catch {
                // endpoint failed (rotated id, regional block) — keep other candidates
              }
            }
            // resolved progressive/HLS beats raw auth-required endpoints
            if (resolved.length > 0) return finish(url, page.finalUrl || url.href, metaContent, html, resolved);
            // A client_id was found but every /media/ endpoint failed to resolve
            // (rotated ids, regional blocks, backend changes). Falling through to
            // the raw /media/ URLs below would hand the user links that 401 —
            // fail honestly instead (B2).
            throw codedError(
              "EXTRACTOR_BROKEN",
              `Found the SoundCloud client_id but all ${mediaEndpoints.length} /media/ endpoint(s) failed to resolve (auth or regional block).`,
              "Retry later — SoundCloud rotates client_ids frequently; if it persists, update the plugin or report it at https://github.com/boy-offi9-inc/tidepull-plugins/issues",
            );
          }
        }

        if (formats.length === 0) {
          throw codedError(
            "EXTRACTOR_BROKEN",
            "No stream URL found on the SoundCloud page. Public tracks are usually embedded in the HTML; if this track still fails, the page likely needs JS rendering.",
            "Update the plugin (npm update @boy-offi9-inc/tidepull-plugin-soundcloud) or report it at https://github.com/boy-offi9-inc/tidepull-plugins/issues",
          );
        }

        return finish(url, page.finalUrl || url.href, metaContent, html, [best(formats)]);
      },
    },
  ],
});

function suitable(url: URL): boolean {
  if (url.hostname === "on.soundcloud.com") return true;
  if (url.hostname !== "soundcloud.com" && url.hostname !== "www.soundcloud.com") return false;
  const segs = url.pathname.split("/").filter(Boolean);
  if (segs.length < 2) return false;
  return !["discover", "charts", "upload", "pages", "you", "settings", "search", "terms-of-use"].includes(segs[0].toLowerCase());
}

function isStreamUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && /\.(mp3|m4a)(?:[?#]|$)|\/progressive|\/stream/.test(u.pathname + u.search);
  } catch {
    return false;
  }
}

function addFormat(formats: Info["formats"], raw: string, base: URL, note: string, abr?: number): void {
  let href: string;
  try {
    href = new URL(raw, base).href;
  } catch {
    return; // hostile or malformed og: meta must not crash the extract
  }
  if (formats.some((f) => f.url === href)) return;
  formats.push({
    format_id: `sc-${note}`,
    url: href,
    ext: guessExt(href),
    protocol: "https",
    vcodec: "none",
    acodec: guessExt(href) === "mp3" ? "mp3" : "unknown",
    format_note: note,
    ...(abr ? { abr } : {}),
  });
}

/** Bitrate encoded in a media URL (`.128.mp3`) or SoundCloud preset (`mp3_2_0` = 128 kbps, `aac_160k` = 160). */
function bitrateFrom(raw: string): number | undefined {
  const plain = /\.(\d{2,3})\.(?:mp3|m4a)(?:[?#]|$)/i.exec(raw);
  if (plain) return Number(plain[1]);
  const preset = /mp3_([1-2])_0/.exec(raw);
  if (preset) return preset[1] === "2" ? 128 : 64;
  const kbps = /(?:aac|opus)_(\d{2,3})k?(?:_\d)?$/.exec(raw);
  return kbps ? Number(kbps[1]) : undefined;
}

function best(formats: Info["formats"]): Info["formats"][number] {
  return formats.reduce((a, b) => (abrOf(b) > abrOf(a) ? b : a));
}

function abrOf(f: Info["formats"][number]): number {
  return typeof f.abr === "number" ? f.abr : 0;
}

function guessExt(url: string): string {
  const m = /\.(mp3|m4a|aac|ogg|opus)(?:[?#]|$)/i.exec(url);
  return m ? m[1].toLowerCase() : "mp3";
}

/** SoundCloud's web player ships its public client_id in one of the page's JS assets.
 *  Scrape the id out of the served scripts (same pattern yt-dlp uses; no OAuth involved). */
async function findClientId(trackHtml: string, ctx: Ctx, pageUrl: URL): Promise<string | undefined> {
  // The mobile-UA page variant often ships no a-v2.sndcdn.com asset bundles at
  // all — refetch with a desktop UA for the asset grep when that happens.
  let html = trackHtml;
  let scriptSrcs = [...html.matchAll(/<script[^>]+src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map((m) => m[1]).reverse();
  if (scriptSrcs.length === 0) {
    try {
      const desktop = await ctx.http.text(pageUrl.href, { headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "accept-language": "en" } });
      scriptSrcs = [...desktop.text.matchAll(/<script[^>]+src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map((m) => m[1]).reverse();
      if (scriptSrcs.length > 0) html = desktop.text;
    } catch {
      // keep whatever the mobile page gave us
    }
  }
  for (const src of scriptSrcs.slice(0, 15)) {
    try {
      const res = await ctx.http.text(src, { headers: { "user-agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36" } });
      const m = /client_id\s*:\s*"([0-9a-zA-Z]{32})"/.exec(res.text);
      if (m) return m[1];
    } catch {
      // asset fetch failed — try the next one
    }
  }
  return undefined;
}

/** Probe a /media/ endpoint with a candidate client_id; true when it doesn't answer 401/403. */
async function clientAuthorizes(clientId: string, mediaUrl: string, ctx: Ctx): Promise<boolean> {
  try {
    const u = new URL(mediaUrl);
    u.searchParams.set("client_id", clientId);
    const res = await ctx.http.request(u.href, { headers: { "user-agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36" } });
    if (res.status >= 400) { await res.body?.cancel(); return false; }
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

function finish(url: URL, finalUrl: string, metaContent: (prop: string) => string | undefined, html: string, formats: Info["formats"]): Info {
  return {
    id: url.pathname.split("/").filter(Boolean).pop() ?? "track",
    title: metaContent("og:title") ?? /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? "track",
    extractor: "soundcloud",
    webpage_url: finalUrl,
    thumbnail: metaContent("og:image"),
    formats,
  };
}

interface MetaTag {
  property?: string;
  name?: string;
  content?: string;
}

function metaTags(html: string): MetaTag[] {
  const tags: MetaTag[] = [];
  for (const m of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = m[1];
    const pick = (name: string): string | undefined => {
      const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
      const hit = re.exec(attrs);
      return hit ? (hit[1] ?? hit[2]) : undefined;
    };
    tags.push({ property: pick("property"), name: pick("name"), content: pick("content") });
  }
  return tags;
}

function jsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      out.push(JSON.parse(m[1]));
    } catch {
      // malformed JSON-LD on the page: skip it, keep the rest
    }
  }
  return out;
}

function flattenJsonLd(json: unknown): Record<string, unknown>[] {
  if (Array.isArray(json)) return json.flatMap(flattenJsonLd);
  if (!json || typeof json !== "object") return [];
  const obj = json as Record<string, unknown>;
  if (Array.isArray(obj["@graph"])) return (obj["@graph"] as unknown[]).flatMap(flattenJsonLd);
  return [obj];
}
