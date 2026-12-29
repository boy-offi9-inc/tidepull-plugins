# Writing Tidepull plugins

Everything you need to add a site to [Tidepull](https://github.com/boy-offi9-inc/Tidepull). The `reddit` plugin in this repo is the complete worked example — read `plugins/reddit/index.ts` alongside this guide.

## Quick start (2 minutes)

```bash
tidepull plugin init mysite ~/code
cd ~/code/tidepull-plugin-mysite
tidepull plugin lint .          # scaffold loads — you're set up
$EDITOR index.ts                # fill in suitable() and extract()
tidepull plugin lint .          # re-check after every change
```

The scaffold links the running CLI's own package into `node_modules`, so `lint` works before any `npm install`.

## Plugin anatomy

```ts
import { definePlugin, codedError } from "@boy-offi9-inc/tidepull";

export default definePlugin({
  version: "0.1.0",                          // semver; bump for every release
  npmPackage: "@you/tidepull-plugin-mysite", // where `plugin install` fetches from
  name: "mysite",                            // shows in the banner + debug logs
  apiVersion: 1,                             // Tidepull plugin API version
  extractors: [
    {
      name: "mysite",
      suitable(url: URL): boolean,           // ONLY your site's URLs — see lint
      async extract(url: URL, ctx) {
        // return an Info: { id, title, extractor, formats, webpage_url }
      },
    },
  ],
});
```

- **`suitable` must be narrow.** `tidepull plugin lint` flags any extractor whose `suitable` claims URLs outside your domain (it probes a plain `https://example.com` URL — claiming that means you'll fight the generic extractor for every site on earth).
- **`extract` returns one `Info`** with a `formats` array. Format shape:

```ts
{ format_id: "mysite-720", url, ext: "mp4", protocol: "https" | "hls" | "dash",
  vcodec, acodec, resolution?, tbr?, filesize?, format_note? }
```

## The rules that save you a debugging round

1. **Use a current desktop Chrome UA.** Stale UAs are the #1 "site changed" failure: pages arrive empty/shell-shaped with no error marker. One UA constant at the top of the plugin.
2. **Log what arrived before erroring.** One `ctx.log.debug(\`page: ${page.text.length} bytes, marker=${/marker/.test(page.text)}\`)` ahead of every `codedError` answers "layout drift vs bot-wall vs transport" from a single `-v` run.
3. **Honest errors only.** Throw `codedError("UPSTREAM_FAILED", …)` when the site blocked you, `codedError("EXTRACTOR_BROKEN", …)` when the page shape changed or the content isn't supported. Never return fake/empty formats. Third argument of `codedError` is the user-facing hint.
4. **Before a bot-wall verdict, try the doors** (see reddit's implementation):
   - a session warm-up request that makes the site set its anonymous cookie — the core cookie jar replays it for free on every later request;
   - alternate front doors (www / old / api hosts);
   - the server-rendered HTML page itself — stream URLs are often embedded there, sometimes as HTML-escaped JSON (`&quot;`, `\u0026`, `\u0022`) — normalize escapes before regexing.
5. **Master playlists are your job.** Core treats a format's `m3u8` URL as a *media* playlist. If your URL is a master (`#EXT-X-STREAM-INF`), fetch it and expand into per-variant formats (`mysite-hls-<bandwidth>`), resolving variant URIs with `new URL(uri, manifestUrl)`.
6. **Guard against hijacked data.** If the site's response carries its own post id, refuse (don't serve) when it doesn't match the requested URL.
7. **Test every door separately with mocked `ctx`.** The `log` mock must be a full object (`{ debug(){}, info(){}, warn(){}, error(){} }`) — a bare function breaks the moment the extractor logs anything. Cast `extract()` results: the API returns `Info | Playlist`.

## Testing

```bash
npm test        # node --test over test/*.test.ts — plain node, no build step
npm run typecheck
```

A good suite covers: the `suitable` matrix, the happy path, each fallback door, the honest-failure paths (blocked page, wrong content type, id mismatch). Nested JSON fixtures: write them multiline — brace-counted one-liners hide missing `}`.

## Verify before publish

```bash
npm run typecheck && npm test
tidepull plugin lint .          # real load check
npm publish --access public     # version must be bumped in package.json AND index.ts
```

The repo's CI publishes any workspace whose `package.json` version is new on npm. Never ship a version that lies about what it contains.

## Ethics, one line

Public content only: no auth bypass, no private-content scraping, no DRM circumvention. If a site needs a login to see the video, that's out of scope — say so in the error.
