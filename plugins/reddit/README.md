# tidepull-plugin-reddit

Reddit video posts for [Tidepull](https://github.com/boy-offi9-inc/Tidepull), via the public `.json` API — no scraping tricks, no auth.

```bash
tidepull plugin install @boy-offi9-inc/tidepull-plugin-reddit
tidepull https://www.reddit.com/r/videos/comments/<id>/<slug>/
```

Serves the post's HLS manifest (recommended, audio muxed), DASH manifest, and the video-only fallback MP4. Crossposts resolve to the parent's media. Galleries/image posts are not supported (honest error).

Public content only — no private-content bypass.
