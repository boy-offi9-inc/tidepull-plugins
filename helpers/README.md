# @boy-offi9-inc/tidepull-helpers

Utility package for [Tidepull](https://github.com/boy-offi9-inc/Tidepull)
plugin authors. Never imported by the core — plugin-only sugar.

## What's inside

### `parseM3u8(text)` — HLS media playlists

Parses `#EXTM3U` media playlists: segments, durations, titles,
byte ranges, `#EXT-X-KEY` entries, discontinuity markers. Master
playlists are out of scope.

### `testPlugin(plugin)` — contract testing

Runs the standard plugin contract against a mock `Ctx`, fully offline:

```ts
import { testPlugin } from "../../helpers/src/index.ts"; // relative, in-repo
import plugin from "../index.ts";

const t = testPlugin(plugin);

t.contract();     // → { name, apiVersion, extractors, problems: [] }
t.suitability([   // → [] means every [url, expected] pair matched
  ["https://mysite.example/v/1", true],
  ["https://other.example/v/1", false],
]);

await t.extract("https://mysite.example/v/1", { text: fixtureHtml });
// → { info, requests, response } — requests records every fetch your
//   extractor made, in order.

await t.extractFails("https://mysite.example/v/1", { text: "<botwall/>" },
  "RATE_LIMITED"); // → throws unless the error code matches
```

The official plugins' suites (`plugins/example`, `plugins/tiktok`, …)
are built on it — read them as worked examples.

Note: this package is private (not published to npm). Import it
relatively inside this repo.

## Credits

- **[lily-keys](https://github.com/lily-keys)** — ideas and feedback
  that shaped the helpers contract.
- **[Unknown-user207](https://github.com/Unknown-user207)** — feedback
  and moral support. Silence is gold! 🤫
- **[Boy-Offi9](https://github.com/Boy-Offi9)** — author.
