# @boy-offi9-inc/tidepull-plugin-example

The documented starting template for [Tidepull](https://github.com/boy-offi9-inc/Tidepull)
plugins. It extracts direct media URLs from a page's own metadata, in
order of trust:

1. Open Graph `og:video*` / `og:audio*` meta tags
2. schema.org JSON-LD `VideoObject` / `AudioObject` (`contentUrl`, `embedUrl`)
3. a bare `<video src=...>` tag

`suitable()` only claims one hostname on purpose — a plugin that claims
every URL would shadow the core's generic extractor. Point it at your
site.

## What v0.2.0 teaches

- **Coded errors.** The "nothing found" failure throws
  `codedError("EXTRACTOR_BROKEN", …, remedy)` so the CLI can print the
  right exit code and a hint instead of a bare message.
- **Contract-tested.** The test suite is built on
  [`testPlugin()`](../../helpers/) from the helpers package —
  `contract()`, `suitability()`, `extract()`, `extractFails()`. Copy
  this suite as the starting point for your own plugin.

## Test

```bash
npm install
npm run typecheck && npm test
```

Tests are fully offline (inline fixture HTML, mock Ctx).

## Credits

- **[lily-keys](https://github.com/lily-keys)** — ideas and feedback
  that shaped the plugin template and the helpers contract.
- **[Unknown-user207](https://github.com/Unknown-user207)** — feedback
  and moral support. Silence is gold! 🤫
- **[Boy-Offi9](https://github.com/Boy-Offi9)** — author.
