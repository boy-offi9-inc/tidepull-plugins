import { definePlugin, TidepullError, codedError, type Info } from "@boy-offi9-inc/tidepull";
import { solveNChallenges, solveChallenges, encipheredN, applyN } from "./nsig.ts";

/** Extracts stream URLs from public YouTube video pages.
 *
 *  Scope (v0.1.0, honest): public videos and shorts, what the served HTML
 *  embeds — `ytInitialPlayerResponse` JSON and adaptive manifest URLs. No
 *  signature decipher: formats whose URL carries an enciphered `n` parameter
 *  are skipped rather than downloaded broken. No OAuth, no PO tokens, no
 *  botguard — when YouTube serves a consent/bot wall the plugin fails with a
 *  clear error instead of pretending (see README).
 */
export default definePlugin({
  version: "0.4.7",
  npmPackage: "@boy-offi9-inc/tidepull-plugin-youtube",
  name: "youtube",
  apiVersion: 1,
  extractors: [
    {
      name: "youtube",
      suitable: (url) => suitable(url),
      async extract(url, ctx) {
        const canonical = canonicalUrl(url);
        // Send a real browser UA: YouTube serves bot-ish UAs a stripped mweb page whose
        // player response has no streaming data at all.
        const page = await ctx.http.text(canonical.href, {
          headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "accept-language": "en" },
        });
        const html = page.text;

        const player = playerResponse(html);
        if (!player) {
          throw codedError(
            "EXTRACTOR_BROKEN",
            "No player response embedded in the YouTube page. This usually means a consent wall, " +
            "an age gate, or YouTube serving a bot check to this IP. The plugin does not bypass those.",
            "Report persistent failures at https://github.com/boy-offi9-inc/tidepull-plugins/issues",
          );
        }
        if (player.playabilityStatus?.status === "LOGIN_REQUIRED") {
          throw codedError(
            "AUTH_REQUIRED",
            `YouTube is gating this video behind a login/bot check (reason: ${player.playabilityStatus?.reason ?? "LOGIN_REQUIRED"}). ` +
            "The plugin does not bypass bot walls, PO tokens or OAuth — see the README.",
            "Pass cookies.txt from a signed-in browser session (tidepull --cookies <file>), or report persistent failures at https://github.com/boy-offi9-inc/tidepull-plugins/issues",
          );
        }

        const videoId = String(player.videoDetails?.videoId ?? canonical.searchParams.get("v") ?? canonical.pathname);
        const title = String(player.videoDetails?.title ?? /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.replace(/ - YouTube$/, "").trim() ?? "video");
        const thumb = bestThumbnail(player);

        const formats: Info["formats"] = [];

        // Collect raw candidate formats first; decipher n and s in bulk.
        const raw: Array<{ f: any; n?: string; s?: string; sp?: string }> = [];
        const sd = player.streamingData ?? {};
        const seenItags = new Set<string>();
        for (const f of [...(player.formats ?? []), ...(sd.formats ?? []), ...(player.adaptiveFormats ?? []), ...(sd.adaptiveFormats ?? [])]) {
          // A hostile/edge payload can carry null or non-object entries; one
          // must not abort the whole tier-1 extract.
          if (!f || typeof f !== "object") continue;
          // dedupe: the parsed page can alias one format into several arrays —
          // without this every itag shows up twice in -F
          const key = `${f.itag}:${typeof f.url === "string" ? f.url : f.signatureCipher ?? f.cipher ?? ""}`;
          if (seenItags.has(key)) continue;
          seenItags.add(key);
          if (typeof f.url === "string") {
            raw.push({ f, n: encipheredN(f.url) });
            continue;
          }
          // signatureCipher: s must be deciphered, then appended per sp (default "s...&sig=")
          const cipher = f.signatureCipher ?? f.cipher;
          if (typeof cipher !== "string") continue;
          const params = new URLSearchParams(cipher);
          const s = params.get("s") ?? undefined;
          if (!s || s.length <= 2 || !params.get("url")) continue; // nothing to decipher
          raw.push({ f: { ...f, _cipherUrl: params.get("url")! }, s, sp: params.get("sp") ?? "signature" });
        }

        const playerUrl = findPlayerUrl(html);
        ctx.log.debug(`player url: ${playerUrl ?? "(none)"} | raw formats: ${raw.length} | with s: ${raw.filter((r) => r.s).length} | with n: ${raw.filter((r) => r.n).length}`);

        // s-signature deciphering first (rewrites the base URL), then n on the result.
        if (raw.some((r) => r.s) && playerUrl) {
          try {
            const solved = await solveChallenges(raw.filter((r) => r.s).map((r) => r.s!), playerUrl, "sig", ctx.signal);
            for (const r of raw) {
              if (r.s && solved.has(r.s)) {
                let base: URL;
                try {
                  base = new URL((r.f as any)._cipherUrl);
                } catch {
                  continue; // one malformed cipher URL must not abort the whole solve
                }
                base.searchParams.set(r.sp === "sig" ? "sig" : r.sp ?? "sig", solved.get(r.s)!);
                if (r.sp && r.sp !== "sig") base.searchParams.set(r.sp, solved.get(r.s)!);
                r.f = { ...r.f, url: base.toString() };
                delete (r.f as any)._cipherUrl;
                r.s = undefined;
              }
            }
            ctx.log.debug(`s-signature: solved ${solved.size} signature(s) via player JS`);
          } catch (e) {
            ctx.log.debug(`s-signature solving failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }

        // n-challenge on whatever URLs survived (cipher formats only get n after s-decipher).
        // Shared by tier-1 page formats and tier-2 innertube fallback formats —
        // tier-2 previously skipped the n-decipher entirely and handed back
        // enciphered "downloadable" URLs that 403.
        const solveNFor = async (list: Array<{ f: any; n?: string; s?: string }>): Promise<void> => {
          for (const r of list) {
            if (!r.n && !r.s && typeof r.f?.url === "string") r.n = encipheredN(r.f.url);
          }
          if (list.some((r) => r.n) && playerUrl) {
            try {
              const solved = await solveNChallenges(list.filter((r) => r.n).map((r) => r.n!), playerUrl, ctx.signal, (u, sig) =>
                  ctx.http.text(u, { headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36" }, signal: sig ?? ctx.signal }).then((p) => p.text));
              for (const r of list) {
                if (r.n && solved.has(r.n)) {
                  r.f = { ...r.f, url: applyN(r.f.url, solved.get(r.n)!) };
                  r.n = undefined;
                }
              }
              ctx.log.debug(`n-challenge: solved ${solved.size} challenge(s) via player JS`);
            } catch (e) {
              ctx.log.debug(`n-challenge solving failed: ${e instanceof Error ? e.message : String(e)}`);
            }
          }
          for (const { f, n, s } of list) {
            if (s) { ctx.log.debug(`s still enciphered after solving, dropping itag ${f.itag}`); continue; }
            if (n) { ctx.log.debug(`n still enciphered after solving, dropping itag ${f.itag}`); continue; }
            if (!f.url) { ctx.log.debug(`no url after deciphering, dropping itag ${f.itag}`); continue; }
            addFormat(formats, f);
          }
        };
        await solveNFor(raw);

        // DASH/HLS manifests, when the player hands them over unenciphered.
        for (const key of ["dashManifestUrl", "hlsManifestUrl"] as const) {
          const manifest = player.streamingData?.[key];
          if (typeof manifest === "string") {
            formats.push({
              format_id: key === "dashManifestUrl" ? "yt-dash-manifest" : "yt-hls-manifest",
              url: manifest,
              ext: key === "dashManifestUrl" ? "mpd" : "m3u8",
              protocol: key === "dashManifestUrl" ? "dash" : "hls",
              vcodec: "unknown",
              acodec: "unknown",
              format_note: key === "dashManifestUrl" ? "manifest-dash" : "manifest-hls",
            });
          }
        }

        // Tier 2 (always runs, not just when tier 1 came up empty): the public
        // innertube /player endpoint (same public API yt-dlp uses — no bot-wall
        // bypass, no PO-token forgery). Direct googlevideo URLs need a PO token
        // now on every client — they 403 on download. The ANDROID client's HLS
        // manifest is the one exception, so when it serves one it REPLACES the
        // tier-1 URLs; without a manifest the tier-1/innertube direct URLs are
        // kept as a best-effort fallback (n-deciphered, may still 403).
        try {
          const it = await innertubePlayer(ctx, videoId);
          if (it.status === "LOGIN_REQUIRED") {
            if (formats.length === 0) {
              throw codedError(
                "AUTH_REQUIRED",
                `YouTube is gating this video behind a login/bot check (reason: ${it.reason ?? "LOGIN_REQUIRED"}). The plugin does not bypass bot walls.`,
                "Pass cookies.txt from a signed-in browser session (tidepull --cookies <file>), or report persistent failures at https://github.com/boy-offi9-inc/tidepull-plugins/issues",
              );
            }
            ctx.log.debug(`innertube gated (${it.reason ?? "LOGIN_REQUIRED"}) — keeping tier-1 formats`);
          } else {
            // ANDROID's VOD responses don't carry hlsManifestUrl — harvest one
            // from the IOS client, which reliably does. The manifest is the
            // PO-token-free path (ANDROID HLS policy: required=false).
            let manifestUrl = typeof it.hlsManifestUrl === "string" ? it.hlsManifestUrl : undefined;
            for (const probeClient of ["IOS", "TV"] as const) {
              if (manifestUrl) break;
              try {
                const it2 = await innertubePlayer(ctx, videoId, probeClient);
                ctx.log.debug(`${probeClient.toLowerCase()} probe: status=${it2.status ?? "?"} hls=${typeof it2.hlsManifestUrl === "string"} dash=${typeof it2.dashManifestUrl === "string"}`);
                if (it2.status === "OK" && typeof it2.hlsManifestUrl === "string") manifestUrl = it2.hlsManifestUrl;
              } catch (e) {
                ctx.log.debug(`${probeClient.toLowerCase()} manifest probe failed: ${e instanceof Error ? e.message : String(e)}`);
              }
            }
            if (manifestUrl) {
              // the n-challenge applies to manifest urls too — solve it the same way
              const mn = encipheredN(manifestUrl);
              if (mn && playerUrl) {
                try {
                  const solved = await solveNChallenges([mn], playerUrl, ctx.signal, (u, sig) =>
                    ctx.http.text(u, { headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36" }, signal: sig ?? ctx.signal }).then((p) => p.text));
                  if (solved.has(mn)) manifestUrl = applyN(manifestUrl, solved.get(mn)!);
                } catch (e) {
                  ctx.log.debug(`manifest n-challenge failed: ${e instanceof Error ? e.message : String(e)}`);
                }
              }
              formats.length = 0; // direct urls are PO-gated; the manifest is the honest offer
              formats.push({
                format_id: "yt-hls-manifest",
                url: manifestUrl,
                ext: "m3u8",
                protocol: "hls",
                vcodec: "unknown",
                acodec: "unknown",
                format_note: "manifest-hls",
              });
            } else if (formats.length === 0) {
              const rawT2: Array<{ f: any; n?: string }> = [];
              const seenT2 = new Set<string>();
              for (const f of [...(it.formats ?? []), ...(it.adaptiveFormats ?? [])]) {
                if (!f || typeof f !== "object") continue; // one null entry must not abort the fallback
                if (typeof f.url === "string" && f.url) {
                  const k = `${f.itag}:${f.url}`;
                  if (seenT2.has(k)) continue; // youtube duplicates entries — one per itag
                  seenT2.add(k);
                  rawT2.push({ f });
                }
              }
              await solveNFor(rawT2); // tier-2 URLs go through the same n-decipher as tier-1
            }
          }
          ctx.log.debug(`innertube tier-2: ${formats.length} format(s)`);
        } catch (e) {
          // fall through to the honest tier-1 failure unless it IS the coded error
          if (e instanceof Error && e.name === "TidepullError" && typeof (e as any).code === "string") throw e;
          ctx.log.debug(`innertube tier-2 failed: ${e instanceof Error ? e.message : String(e)}`);
        }

        if (formats.length === 0) {
          throw codedError(
            "EXTRACTOR_BROKEN",
            "No downloadable stream found: the page served skeleton formats (no media URLs) and the innertube fallback did not yield any either.",
            "Update the plugin (npm update @boy-offi9-inc/tidepull-plugin-youtube) or see the README",
          );
        }

        return {
          id: videoId,
          title,
          extractor: "youtube",
          webpage_url: page.finalUrl || canonical.href,
          thumbnail: thumb,
          formats: sortByQuality(formats),
        };
      },
    },
  ],
});

function suitable(url: URL): boolean {
  const h = url.hostname.toLowerCase();
  if (h === "youtu.be") return url.pathname.length > 1;
  if (h !== "youtube.com" && h !== "www.youtube.com" && h !== "m.youtube.com" && h !== "music.youtube.com") return false;
  const segs = url.pathname.split("/").filter(Boolean);
  if (segs[0] === "watch") return url.searchParams.has("v");
  if (segs[0] === "shorts" || segs[0] === "live" || segs[0] === "embed") return Boolean(segs[1]);
  return false;
}

/** Normalize the URL shapes YouTube accepts into a watch page on www. */
function canonicalUrl(url: URL): URL {
  const out = new URL("https://www.youtube.com/watch");
  if (url.hostname === "youtu.be") {
    out.searchParams.set("v", url.pathname.split("/").filter(Boolean)[0] ?? "");
    return out;
  }
  const segs = url.pathname.split("/").filter(Boolean);
  if (segs[0] === "shorts" || segs[0] === "live" || segs[0] === "embed") {
    out.searchParams.set("v", segs[1] ?? "");
    return out;
  }
  const v = url.searchParams.get("v");
  if (v && (url.hostname.toLowerCase() !== "www.youtube.com" || segs[0] === "watch")) {
    out.searchParams.set("v", v);
    return out;
  }
  return url;
}

/** Public innertube /player request (ANDROID client returns plain-url formats; IOS
 *  reliably carries hlsManifestUrl for VOD). Tier 2 of the youtube extractor. */
async function innertubePlayer(ctx: { http: { request(u: string, i?: unknown): Promise<{ text(): Promise<string>; status: number }> } }, videoId: string, client: "ANDROID" | "IOS" | "TV" = "ANDROID"): Promise<{
  status?: string; reason?: string; formats?: any[]; adaptiveFormats?: any[]; dashManifestUrl?: string; hlsManifestUrl?: string;
}> {
  const res = await ctx.http.request("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
    method: "POST",
    headers: client === "IOS"
      ? {
          "content-type": "application/json",
          "user-agent": "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;) gzip",
          "x-youtube-client-name": "5",
          "x-youtube-client-version": "21.26.4",
        }
      : client === "TV"
        ? {
            "content-type": "application/json",
            "user-agent": "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
            "x-youtube-client-name": "7",
            "x-youtube-client-version": "7.20260707.07.00",
          }
        : {
            "content-type": "application/json",
            "user-agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
            "x-youtube-client-name": "3",
            "x-youtube-client-version": "20.10.38",
          },
    body: JSON.stringify({
      context: { client: client === "IOS"
        ? { clientName: "IOS", clientVersion: "21.26.4", deviceMake: "Apple", deviceModel: "iPhone16,2", osName: "iPhone", osVersion: "18.3.2.22D82", hl: "en", gl: "US" }
        : client === "TV"
          ? { clientName: "TVHTML5", clientVersion: "7.20260707.07.00", hl: "en", gl: "US" }
          : { clientName: "ANDROID", clientVersion: "20.10.38", androidSdkVersion: 34, hl: "en", gl: "US" } },
      videoId,
      contentCheckOk: true,
      racyCheckOk: true,
    }),
  });
  const j = JSON.parse(await res.text()) as {
    playabilityStatus?: { status?: string; reason?: string };
    streamingData?: { formats?: any[]; adaptiveFormats?: any[]; dashManifestUrl?: string; hlsManifestUrl?: string };
  };
  return {
    status: j.playabilityStatus?.status,
    reason: j.playabilityStatus?.reason,
    formats: j.streamingData?.formats,
    adaptiveFormats: j.streamingData?.adaptiveFormats,
    dashManifestUrl: j.streamingData?.dashManifestUrl,
    hlsManifestUrl: j.streamingData?.hlsManifestUrl,
  };
}

/** Locate the player JS URL: "js":"/s/player/<id>/..." in the page (ytcfg or player response). */
function findPlayerUrl(html: string): string | undefined {
  const m =
    /"js":"(\/s\/player\/[^"]+\.js)"/.exec(html) ??
    /"PLAYER_JS_URL":"(\/s\/player\/[^"]+\.js)"/.exec(html) ??
    /"jsUrl":"(\/s\/player\/[^"]+\.js)"/.exec(html) ??
    /(\/s\/player\/[0-9a-f]{8,}\/player[^"']+\.js)/.exec(html);
  return m?.[1];
}

/** Parse `ytInitialPlayerResponse = {...};` out of the served HTML.
 *  mweb pages embed `= null;` first, then the real JSON — and the real JSON may end
 *  before `;` boundaries the old regex expected. Brace-count every assignment and
 *  prefer the object that actually carries streaming data. */
function playerResponse(html: string): any | undefined {
  const candidates: any[] = [];
  const assign = /ytInitialPlayerResponse\s*=\s*/g;
  for (let m: RegExpExecArray | null; (m = assign.exec(html));) {
    const rest = html.slice(m.index + m[0].length);
    if (!rest.startsWith("{")) continue; // `= null;` etc.
    let json: string;
    try {
      json = balancedJson(html, m.index + m[0].length);
    } catch {
      continue;
    }
    try {
      candidates.push(JSON.parse(json));
    } catch {
      // truncated object — skip
    }
  }
  const withFormats = candidates.find((p) => (p?.streamingData?.formats?.length ?? 0) + (p?.streamingData?.adaptiveFormats?.length ?? 0) > 0);
  return withFormats ?? candidates[0];
}

/** Walk from a `{` to its matching `}` respecting strings and escapes. */
function balancedJson(html: string, start: number): string {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced player response JSON");
}

/** YouTube's `n` challenge: ciphered when the parameter is long and random-looking
 *  (short `n` values like `shortQ` are a handful of chars; challenges are 16+). */
function addFormat(formats: Info["formats"], f: any): void {
  const url = String(f.url);
  if (formats.some((x) => x.url === url)) return;
  const mime = String(f.mimeType ?? "");
  // The old /container=(\w+)/ never matched a real mimeType ("video/webm; codecs=...")
  // so every format got ext "mp4". Parse the MIME subtype instead (B3).
  const container = /^(?:video|audio)\/([\w0-9-]+)/.exec(mime)?.[1]?.toLowerCase() ?? extFromUrl(url) ?? "mp4";
  const codecs = /codecs="([^"]+)"/.exec(mime)?.[1] ?? String(f.codecs ?? "");
  const hasVideo = f.width !== undefined || /video\//.test(mime);
  const hasAudio = f.audioQuality !== undefined || /audio\//.test(mime);
  const itag = f.itag !== undefined ? String(f.itag) : "x";
  formats.push({
    format_id: `yt-${itag}-${f.height ?? (hasVideo ? "v" : "a")}`,
    url,
    ext: container,
    protocol: "https",
    ...(f.width ? { width: Number(f.width) } : {}),
    ...(f.height ? { height: Number(f.height) } : {}),
    ...(f.fps ? { fps: Number(f.fps) } : {}),
    vcodec: hasVideo ? (/av|vp9|vp8|h264/.test(codecs) ? codecs.split(",")[0].trim() : "unknown") : "none",
    acodec: /mp4a/.test(codecs) ? "mp4a" : /opus/.test(codecs) ? "opus" : hasAudio ? "unknown" : hasVideo ? "none" : "unknown",
    ...(f.bitrate ? { tbr: Math.round(Number(f.bitrate) / 1000) } : {}),
    ...(f.averageBitrate ? { tbr: Math.round(Number(f.averageBitrate) / 1000) } : {}),
    format_note: String(f.qualityLabel ?? f.audioQuality ?? "unknown"),
  });
}

function sortByQuality(formats: Info["formats"]): Info["formats"] {
  return [...formats].sort((a, b) => (b.height ?? b.tbr ?? 0) - (a.height ?? a.tbr ?? 0));
}

function extFromUrl(url: string): string | undefined {
  const m = /\.(mp4|webm|m4a|mp3|m3u8|mpd)(?:[?#]|$)/i.exec(url);
  return m?.[1].toLowerCase();
}

function bestThumbnail(player: any): string | undefined {
  const t = player.videoDetails?.thumbnail?.thumbnails;
  if (!Array.isArray(t) || t.length === 0) return undefined;
  return t.reduce((a: any, b: any) => ((b.width ?? 0) > (a.width ?? 0) ? b : a)).url as string;
}
