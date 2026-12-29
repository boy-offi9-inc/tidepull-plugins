# tidepull-plugins

Official plugins and authoring helpers for [Tidepull](https://github.com/boy-offi9-inc/Tidepull) — the minimal, zero-dependency media downloader.

[![CI](https://github.com/boy-offi9-inc/tidepull-plugins/actions/workflows/ci.yml/badge.svg)](https://github.com/boy-offi9-inc/tidepull-plugins/actions/workflows/ci.yml)
[![plugin API: v1](https://img.shields.io/badge/plugin%20API-v1-blue)](docs/PLUGINS.md)
[![core: @boy-offi9-inc/tidepull](https://img.shields.io/badge/core-%40boy--offi9--inc%2Ftidepull-00b4d8)](https://github.com/boy-offi9-inc/Tidepull)
[![packages: 5](https://img.shields.io/badge/packages-5-90e0ef)](#plugins)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

## Plugins

Five plugins live here today, all tested offline against fixtures. Each declares
`peerDependencies: @boy-offi9-inc/tidepull >=0.14.0 <1.0.0` — keep your core current.

| Plugin | Extracts | Install today |
|---|---|---|
| [tiktok](plugins/tiktok) | Progressive streams from **public** TikTok video pages, extracted from the page's own hydration JSON (`__UNIVERSAL_DATA_FOR_REHYDRATION__`, current `__DEFAULT_SCOPE__` layout, with `SIGI_STATE` as the legacy fallback). Bitrate variants from `bitRateList` (deduplicated). Honest scope: no bot-wall or captcha bypass — photo posts and challenged pages fail with coded errors saying so | `tidepull plugin install @boy-offi9-inc/tidepull-plugin-tiktok`, or copy `plugins/tiktok/index.ts` into `~/.config/tidepull/plugins/` |
| [example](plugins/example) | Direct media URLs from `og:video` / `og:audio` metas, JSON-LD `VideoObject`/`AudioObject`, bare `<video src>` | `tidepull plugin install @boy-offi9-inc/tidepull-plugin-example` (core ≥ 0.17.0), or copy `plugins/example/index.ts` into `~/.config/tidepull/plugins/` |
| [soundcloud](plugins/soundcloud) | Progressive + HLS streams from **public** SoundCloud track pages (`og:audio`, JSON-LD `AudioObject`, script data — including JSON-escaped URLs). `/media/` endpoints are resolved via the page's inline `client_id` (stale ids are detected and replaced); private tracks and catalog search are out of scope | `tidepull plugin install @boy-offi9-inc/tidepull-plugin-soundcloud`, or copy `plugins/soundcloud/index.ts` into `~/.config/tidepull/plugins/` |
| [youtube](plugins/youtube) | Progressive + adaptive streams from **public** YouTube video pages (`ytInitialPlayerResponse`) with n-challenge + s-signature deciphering (yt-dlp ejs solver, bundled standalone). Honest scope: no bot-wall or age-gate bypass; live/DVR content not supported | `tidepull plugin install @boy-offi9-inc/tidepull-plugin-youtube`, or copy its bundled `dist-youtube.ts` into `~/.config/tidepull/plugins/` |
| [reddit](plugins/reddit) | Video posts from **public** Reddit pages (`v.redd.it`) via a multi-door chain: session warm-up, the shreddit page HTML (escaped-JSON stream URLs), then the `.json` API doors; master playlists expanded per variant. Crossposts resolve to the parent's media; galleries unsupported (honest error). Reddit's wall is per-request flaky — a retry usually passes | `tidepull plugin install @boy-offi9-inc/tidepull-plugin-reddit`, or copy `plugins/reddit/index.ts` into `~/.config/tidepull/plugins/` |

All five are on npm under `@boy-offi9-inc/tidepull-plugin-*`; `tidepull plugin
list` shows what is installed and `tidepull plugin remove <file>` uninstalls.
`tidepull plugin update [--check]` reinstalls plugins at their latest npm
version (one failing install never aborts the rest; `--check` only reports
what is stale).
Each plugin declares `version` and `npmPackage` in its `definePlugin(...)` export —
Tidepull 0.15.0+ checks npm for plugin updates on startup (npm-notice style,
cached 24h, `TIDEPULL_NO_UPDATE_CHECK=1` to disable). Plugins load from
disk (see below). Automatic discovery of npm-installed plugins
(`node_modules/tidepull-plugin-*`) is a planned core-loader addition, not
shipped yet.

## Loading a plugin

Tidepull auto-loads every plugin file from `~/.config/tidepull/plugins/`
(or `TIDEPULL_PLUGIN_DIR`), or load one explicitly:

```bash
tidepull --plugin ./plugins/soundcloud/index.ts -F <url>
```

Or programmatically:

```ts
import { createTidepull } from "@boy-offi9-inc/tidepull";
import example from "./plugins/example/index.ts";
const g = createTidepull({ plugins: [example] });
```

Plugins run before built-ins; the generic fallback is always last. The core
refuses a plugin with a mismatched `apiVersion` with a clear error.

## Meta-package for library embedders

CLI users can stop here. If you're embedding Tidepull in an app/bot, install
`@boy-offi9-inc/tidepull-plugins` (in [plugins/bundle](plugins/bundle)) for one
import with option-taking factories:

```ts
import { createTidepull } from "@boy-offi9-inc/tidepull";
import { youtube, soundcloud } from "@boy-offi9-inc/tidepull-plugins";

const tide = createTidepull()
  .use(youtube())
  .use(soundcloud());
```

`useAll(createTidepull())` registers everything official at once. The
meta-package declares each plugin as a `peerDependency`, so versions stay
per-plugin — it never bundles their code. Plugins ship TypeScript source, so
imports from `node_modules` need a TS runner (`tsx`, `ts-node`, `bun`) or a
bundler. Want to add a site? See [docs/plugin-dev.md](docs/plugin-dev.md) —
`tidepull plugin init <name>` writes a runnable scaffold, and the reddit
plugin is the complete worked example. Caveat: automatic discovery of npm-installed plugins
(`node_modules/tidepull-plugin-*`) is a planned core-loader addition, not
shipped yet.

## Layout

```
plugins/
  example/              @boy-offi9-inc/tidepull-plugin-example 0.2.0
  tiktok/               @boy-offi9-inc/tidepull-plugin-tiktok 0.2.4
  soundcloud/           @boy-offi9-inc/tidepull-plugin-soundcloud 0.2.11
  youtube/              @boy-offi9-inc/tidepull-plugin-youtube 0.4.7
  reddit/               @boy-offi9-inc/tidepull-plugin-reddit 0.1.8
  bundle/               @boy-offi9-inc/tidepull-plugins 0.3.0 (meta-package)
docs/                   plugin-dev.md — author's guide (quick start → publish)
helpers/                @boy-offi9-inc/tidepull-helpers
  src/                  Media-format parsing utilities for plugin authors
                        (parseM3u8 — incl. fMP4 EXT-X-MAP + quote-aware tag
                        attributes — and the testPlugin mock).
                        Plugins may depend on this; the core never.
fixtures/
  hls/                  Sample m3u8 manifests (docs first; manifests to be added)
  dash/                 Sample MPD manifests (docs first; manifests to be added)
docs/
  PLUGINS.md            The plugin contract, authoring guide, promotion policy
.github/workflows/      One CI lane: typecheck + test + pack every plugin
```

## Naming convention

- Official plugins: `@boy-offi9-inc/tidepull-plugin-<name>` (scoped = maintained here)
- Community plugins: `tidepull-plugin-<name>` (unscoped, own repo)
- Authoring helpers: `@boy-offi9-inc/tidepull-helpers`

The core validates `apiVersion` at load and rejects mismatches with a clear
error — see `PLUGIN_API_VERSION` in the core repo.

## The rule that keeps the core thin

Plugins may depend on anything. The core never grows a dependency because a
site is hard — hard sites become plugins. Media-format parsing helpers belong
in `helpers/` here; transport/resilience belongs in
[reqkit](https://github.com/boy-offi9-inc/reqkit).

## Authoring

There is no separate scaffold — `plugins/example/` is the living template.
Copy it, rename the plugin, and follow the contract in
[`docs/PLUGINS.md`](docs/PLUGINS.md):

```bash
cp -r plugins/example plugins/mysite
cd plugins/mysite
npm install
npm test
```

Every plugin declares `apiVersion: 1` and exports `definePlugin({...})` with
extractors following the contract in `docs/PLUGINS.md`.

## License

MIT — same as Tidepull.
