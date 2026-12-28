import assert from "node:assert/strict";
import test from "node:test";
import type { Ctx } from "@boy-offi9-inc/tidepull";
import plugin from "../index.ts";

const extractor = plugin.extractors![0];
const VIDEO_URL = "https://www.tiktok.com/@duolingo/video/7459895174467177774";

interface Page { text: string; finalUrl: string; status: number }

function mockCtx(page: Page): Ctx {
  return {
    http: {
      // eslint-disable-next-line require-await
      text: async () => page,
    } as unknown as Ctx["http"],
    log: { debug() {}, info() {}, warn() {}, error() {} },
    emit: () => {},
    extractors: [],
  } as unknown as Ctx;
}

// The 2026-12 anonymous-view gate: shell loads, media data withheld, only an
// api-data stub remains. Captured verbatim from a live phone probe.
const GATED_HTML = `<!DOCTYPE html><html lang="en"><head>
<script id="tiktok-environment" type="application/json">{"region":"sg-tiktok"}</script>
<script id="UNIVERSAL_DATA_FOR_REHYDRATION" type="application/json">{"__DEFAULT_SCOPE__":{"webapp.app-context":{}}}</script>
<script id="api-data" type="application/json">{"videoDetail":{"statusCode":10204,"statusMessage":"","extra_info":{"web_visit_cnt_more_than_3":"0"}}}</script>
</head><body></body></html>`;

test("api-data stub statusCode 10204 throws coded AUTH_REQUIRED with a cookies remedy", async () => {
  await assert.rejects(
    extractor.extract(new URL(VIDEO_URL), mockCtx({ text: GATED_HTML, finalUrl: VIDEO_URL, status: 200 })),
    (e: import("@boy-offi9-inc/tidepull").TidepullError) => {
      assert.equal(e.code, "AUTH_REQUIRED");
      assert.equal(e.exitCode, 77);
      assert.match(e.message, /10204/);
      assert.match(e.remedy ?? "", /cookies/i);
      return true;
    },
    "the anonymous-view gate must surface as AUTH_REQUIRED, not EXTRACTOR_BROKEN",
  );
});

test("a page with neither hydration JSON nor api-data still throws EXTRACTOR_BROKEN (layout drift)", async () => {
  await assert.rejects(
    extractor.extract(new URL(VIDEO_URL), mockCtx({ text: "<html><body>unknown future layout</body></html>", finalUrl: VIDEO_URL, status: 200 })),
    (e: import("@boy-offi9-inc/tidepull").TidepullError) => {
      assert.equal(e.code, "EXTRACTOR_BROKEN");
      return true;
    },
  );
});
