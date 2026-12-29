import { test } from "node:test";
import assert from "node:assert/strict";
import { createTidepull } from "@boy-offi9-inc/tidepull";
import { example, soundcloud, tiktok, youtube, useAll, examplePlugin } from "../index.ts";

test("factories return plugin objects with their extractors", () => {
  for (const make of [example, soundcloud, tiktok, youtube]) {
    const p = make();
    assert.equal(typeof p.name, "string");
    assert.ok(Array.isArray(p.extractors) && p.extractors.length > 0, `${p.name} has extractors`);
    assert.equal(p.apiVersion, 1);
  }
});

test("factory overrides replace fields shallowly", () => {
  const p = youtube({ name: "yt-test" });
  assert.equal(p.name, "yt-test");
  // untouched fields survive
  assert.ok(Array.isArray(p.extractors) && p.extractors.length > 0);
});

test("plain plugin objects are exported too", () => {
  assert.equal(typeof examplePlugin.name, "string");
});

test("factories plug into the real chainable core", () => {
  const tide = useAll(createTidepull());
  const names = tide.extractors;
  assert.ok(names.includes("youtube"), `youtube registered, got ${names.join(",")}`);
  assert.ok(names.includes("soundcloud"), `soundcloud registered, got ${names.join(",")}`);
  assert.ok(names.includes("tiktok"), `tiktok registered, got ${names.join(",")}`);
  assert.ok(names.includes("reddit"), `reddit registered, got ${names.join(",")}`);
});

test("useAll returns the same chainable instance", () => {
  const tide = createTidepull();
  assert.equal(useAll(tide), tide);
});
