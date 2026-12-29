/**
 * @boy-offi9-inc/tidepull-plugins — meta-package for the official plugins.
 *
 * One import for library embedders; the core already provides the chainable
 * API, this package just packages the plugins with factory functions:
 *
 *   import { createTidepull } from "@boy-offi9-inc/tidepull";
 *   import { youtube, soundcloud } from "@boy-offi9-inc/tidepull-plugins";
 *
 *   export const tide = createTidepull()
 *     .use(youtube())
 *     .use(soundcloud());
 *
 * Versioning stays per-plugin: this package has peerDependencies on the
 * individual `@boy-offi9-inc/tidepull-plugin-*` packages, it never bundles
 * their code. CLI users do not need this package — `tidepull plugin install`
 * puts plugins on disk directly.
 */
import type { Tidepull, TidepullPlugin } from "@boy-offi9-inc/tidepull";
import examplePlugin from "@boy-offi9-inc/tidepull-plugin-example";
import redditPlugin from "@boy-offi9-inc/tidepull-plugin-reddit";
import soundcloudPlugin from "@boy-offi9-inc/tidepull-plugin-soundcloud";
import tiktokPlugin from "@boy-offi9-inc/tidepull-plugin-tiktok";
import youtubePlugin from "@boy-offi9-inc/tidepull-plugin-youtube";

/** Factory options: shallow overrides applied over the plugin's defaults. */
export type PluginOverrides = Partial<TidepullPlugin>;

/** The official plugins, as plain objects (usable directly: `.use(youtubePlugin)`). */
export { examplePlugin, redditPlugin, soundcloudPlugin, tiktokPlugin, youtubePlugin };

/** Option-taking factories — the ergonomic shape for `.use(youtube({...}))`. */
export const example = (overrides: PluginOverrides = {}): TidepullPlugin => ({ ...examplePlugin, ...overrides });
export const reddit = (overrides: PluginOverrides = {}): TidepullPlugin => ({ ...redditPlugin, ...overrides });
export const soundcloud = (overrides: PluginOverrides = {}): TidepullPlugin => ({ ...soundcloudPlugin, ...overrides });
export const tiktok = (overrides: PluginOverrides = {}): TidepullPlugin => ({ ...tiktokPlugin, ...overrides });
export const youtube = (overrides: PluginOverrides = {}): TidepullPlugin => ({ ...youtubePlugin, ...overrides });

/** Register every official plugin in one call. */
export function useAll(tide: Tidepull): Tidepull {
  return tide.use(example()).use(reddit()).use(soundcloud()).use(tiktok()).use(youtube());
}
