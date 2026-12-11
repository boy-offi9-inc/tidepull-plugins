# @boy-offi9-inc/tidepull-plugin-tiktok

TikTok extractor for [Tidepull](https://github.com/boy-offi9-inc/Tidepull).

Extracts video URLs from **public** TikTok video pages
(`tiktok.com/@user/video/<id>`, `m.tiktok.com`, `vm/vt.tiktok.com` short
links). The data is read from what the served HTML already contains, in
order of trust: `__UNIVERSAL_DATA_FOR_REHYDRATION__` hydration JSON
(current layout), then the legacy `SIGI_STATE` blob. Emits the main
`playAddr` format plus every `bitRateList` variant the page carries.

## Limitations (read this first)

- **No bot-wall bypass.** If TikTok serves a captcha / slardar challenge
  or redirects to `status?status=N` (common on datacenter IPs), the
  plugin throws a coded `RATE_LIMITED` error with a remedy — it never
  tries to defeat the wall.
- **Logged-out visitors are gated (Dec 2026).** TikTok now withholds video
  data from anonymous web visitors (`api-data` statusCode 10204). The plugin
  throws a coded `AUTH_REQUIRED` error — export cookies.txt from a signed-in
  browser and pass it to tidepull (see the core README, Cookies).
- **Public videos only.** Private and followers-only content is never
  touched.
- **Photo posts are `UNSUPPORTED`** — an honest coded error, not a
  broken extractor.
- Short links are followed by Tidepull's HTTP layer before the
  extractor sees them, so a bot-gated redirect on a short link surfaces
  as the same `RATE_LIMITED` error.

## Test

```bash
npm install
npm run typecheck && npm test
```

Tests run fully offline against fixture pages; no network access. Live
verification against real TikTok URLs is done manually (CI runners and
many VPS ranges are bot-gated).

## Contract-testing your own plugin

Use [`@boy-offi9-inc/tidepull-helpers`](../../helpers/) —
`testPlugin(plugin)` gives you `contract()`, `suitability()`,
`extract()` and `extractFails()` against a mock Ctx. See
[docs/PLUGINS.md](../../docs/PLUGINS.md).
