# @boy-offi9-inc/tidepull-plugins

Meta-package for [Tidepull](https://github.com/boy-offi9-inc/Tidepull)'s official plugins: one import, option-taking factories, chainable `.use()`. Built for **library embedders** — if you use the CLI, you don't need this package (`tidepull plugin install <pkg>` puts plugins on disk directly).

## Usage

```ts
import { createTidepull } from "@boy-offi9-inc/tidepull";
import { youtube, soundcloud } from "@boy-offi9-inc/tidepull-plugins";

const tide = createTidepull()
  .use(youtube())
  .use(soundcloud());
```

Register everything official in one call:

```ts
import { createTidepull } from "@boy-offi9-inc/tidepull";
import { useAll } from "@boy-offi9-inc/tidepull-plugins";

const tide = useAll(createTidepull());
```

Each factory takes shallow overrides: `youtube({ name: "yt-mirror" })`. The plain plugin objects are exported too (`youtubePlugin`, `soundcloudPlugin`, `examplePlugin`) if you prefer `.use(youtubePlugin)`.

## Included plugins

| Export | Package | What it does |
|---|---|---|
| `youtube` | [@boy-offi9-inc/tidepull-plugin-youtube](https://www.npmjs.com/package/@boy-offi9-inc/tidepull-plugin-youtube) | Progressive + adaptive formats from YouTube watch/short URLs |
| `soundcloud` | [@boy-offi9-inc/tidepull-plugin-soundcloud](https://www.npmjs.com/package/@boy-offi9-inc/tidepull-plugin-soundcloud) | Public SoundCloud track pages |
| `tiktok` | [@boy-offi9-inc/tidepull-plugin-tiktok](https://www.npmjs.com/package/@boy-offi9-inc/tidepull-plugin-tiktok) | Public TikTok video pages (hydration JSON) |
| `reddit` | [@boy-offi9-inc/tidepull-plugin-reddit](https://www.npmjs.com/package/@boy-offi9-inc/tidepull-plugin-reddit) | Public Reddit video posts (multi-door, v.redd.it) |
| `example` | [@boy-offi9-inc/tidepull-plugin-example](https://www.npmjs.com/package/@boy-offi9-inc/tidepull-plugin-example) | og:video / JSON-LD template plugin |

The list grows as official plugins ship — new plugins appear here in the release that adds them.

## Versioning

This package never bundles plugin code: it declares the individual `@boy-offi9-inc/tidepull-plugin-*` packages as `peerDependencies` (`>=x <1` ranges), so every plugin keeps its own version line. Install the peer range you want (npm 7+ auto-installs peers).

## Runtime note (TS source)

The plugin packages ship TypeScript source (`main: ./index.ts`) — that's what keeps the CLI's `plugin install` a plain file copy. If you import them from `node_modules`, plain `node` cannot type-strip files there; run your app with a TS runner (`tsx`, `ts-node`, `bun`) or a bundler, like any TS-first dependency. This package's own tests run under `tsx` for exactly that reason.
