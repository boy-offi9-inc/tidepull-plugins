/**
 * testPlugin — contract-testing helper for Tidepull plugin authors.
 *
 * Runs the standard contract every plugin must satisfy (apiVersion, name,
 * suitable/extract symmetry) plus per-fixture extraction assertions you supply.
 * Designed for node:test but framework-agnostic: plain assertions, no runner
 * coupling. The mock Ctx records every URL requested so tests can assert the
 * exact fetch sequence.
 *
 *   import { testPlugin } from "@boy-offi9-inc/tidepull-helpers"; (relative in-repo: ../../helpers/src/index.ts)
 *   import plugin from "../index.ts";
 *
 *   const t = testPlugin(plugin);
 *   t.contract();                       // apiVersion, name, extractor shape
 *   t.extracts(fixtureHtml, url, (info) => { assert.equal(info.title, "..."); });
 */
/**
 * Structural types — deliberately NOT imported from the core. A plugin built
 * against a different core copy (separate node_modules tree, different minor)
 * is still structurally compatible: `Http` has a private class field, so
 * nominal imports would reject valid plugins in monorepos with duplicated
 * installs.
 */
export interface PluginLike {
  name: string;
  apiVersion: number;
  version?: string;
  npmPackage?: string;
  extractors?: Array<{
    name?: string;
    suitable: (url: URL) => boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    extract: (url: URL, ctx: any) => Promise<unknown>;
  }>;
}

/** The Info shape we read back (formats/title/…); plugins may return more. */
export interface InfoLike {
  title?: string;
  formats?: Array<{ url: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

/** The Ctx shape the mock provides. */
export interface CtxLike {
  http: { text: (url: string) => Promise<{ text: string; finalUrl: string; status?: number }> };
  log: (...a: unknown[]) => void;
  emit: (...a: unknown[]) => void;
  extractors: readonly unknown[];
}

/** A recorded HTTP fetch made by the plugin under test. */
export interface RecordedRequest {
  url: string;
}

/** The mock HTTP response a fixture maps to. */
export interface MockResponse {
  text: string;
  finalUrl?: string;
  status?: number;
}

export interface TestPluginOptions {
  /** Map a requested URL to a canned response. Default: every URL gets `default`. */
  route?: (url: string) => MockResponse;
  /** Response used when `route` is not given or returns undefined. */
  default?: MockResponse;
}

export interface ContractResult {
  name: string;
  apiVersion: number;
  extractors: string[];
  problems: string[];
}

export interface ExtractCall {
  /** Canned response the mock served. */
  response: MockResponse;
  /** URLs the plugin actually requested, in order. */
  requests: string[];
  /** The Info the extractor returned. */
  info: InfoLike;
}

export function testPlugin(plugin: PluginLike, options: TestPluginOptions = {}) {
  const resolve = (url: string): MockResponse =>
    options.route?.(url) ?? options.default ?? { text: "", finalUrl: url, status: 200 };

  function mockCtx(): { ctx: CtxLike; requests: string[] } {
    const requests: string[] = [];
    const ctx = {
      http: {
        // eslint-disable-next-line require-await
        text: async (url: string) => {
          requests.push(url);
          const r = resolve(url);
          return { text: r.text, finalUrl: r.finalUrl ?? url, status: r.status ?? 200 };
        },
        // B5: plugins that use ctx.http.request (e.g. soundcloud's client_id
        // probes) need a mock too — the old mock threw TypeError on first use.
        // eslint-disable-next-line require-await
        request: async (url: string, init?: { signal?: AbortSignal }) => {
          requests.push(url);
          const r = resolve(url);
          const status = r.status ?? 200;
          init?.signal?.throwIfAborted?.();
          return {
            ok: status < 400,
            status,
            headers: { get: (_n: string) => null },
            // eslint-disable-next-line require-await
            text: async () => r.text,
            // eslint-disable-next-line require-await
            json: async () => JSON.parse(r.text || "null"),
            body: { cancel: async () => {} },
          };
        },
      } as unknown as CtxLike["http"],
      log: {
        debug: () => {},
        info: () => {},
        warn: () => {},
        error: () => {},
      },
      emit: () => {},
      extractors: [],
    } as unknown as CtxLike;
    return { ctx, requests };
  }

  return {
    /**
     * The static contract: apiVersion present, name present, every extractor
     * has suitable + extract. Returns a problems list (empty = pass) so both
     * node:test (`assert.deepEqual(r.problems, [])`) and hand-rolled checks work.
     */
    contract(): ContractResult {
      const problems: string[] = [];
      if (typeof plugin.name !== "string" || !plugin.name) problems.push("plugin.name missing");
      if (plugin.apiVersion !== 1) problems.push(`plugin.apiVersion must be 1, got ${String(plugin.apiVersion)}`);
      if (!Array.isArray(plugin.extractors) || plugin.extractors.length === 0) {
        problems.push("plugin.extractors must be a non-empty array");
        return { name: plugin.name, apiVersion: plugin.apiVersion, extractors: [], problems };
      }
      const names: string[] = [];
      for (const ex of plugin.extractors) {
        const n = String((ex as { name?: unknown }).name ?? "<unnamed>");
        names.push(n);
        if (typeof (ex as { suitable?: unknown }).suitable !== "function") problems.push(`extractor "${n}": suitable() missing`);
        if (typeof (ex as { extract?: unknown }).extract !== "function") problems.push(`extractor "${n}": extract() missing`);
      }
      return { name: plugin.name, apiVersion: plugin.apiVersion, extractors: names, problems };
    },

    /** suitable() truth table: [url, expected] pairs, all must match. */
    suitability(cases: Array<[string, boolean]>): Array<[string, boolean, boolean]> {
      const failures: Array<[string, boolean, boolean]> = [];
      for (const [urlStr, expected] of cases) {
        const actual = plugin.extractors!.some((ex) =>
          (ex as { suitable: (u: URL) => boolean }).suitable(new URL(urlStr)),
        );
        if (actual !== expected) failures.push([urlStr, expected, actual]);
      }
      return failures;
    },

    /**
     * Run the FIRST extractor against a fixture served for every request.
     * Returns the Info plus the recorded request list for sequence assertions.
     */
    async extract(url: string, response: MockResponse): Promise<ExtractCall> {
      const { ctx, requests } = mockCtx();
      options.route = options.route; // keep options shape stable
      const ex = plugin.extractors![0] as { extract: (u: URL, c: unknown) => Promise<unknown> };
      const info = (await ex.extract(new URL(url), { ...ctx, http: {
        // Preserve the mock's request() (client_id probes etc.); only the text
        // fetch is overridden with this call's canned response. Both record URLs.
        ...(ctx.http as unknown as Record<string, unknown>),
        text: async (u: string) => {
          requests.push(u);
          return { text: response.text, finalUrl: response.finalUrl ?? u, status: response.status ?? 200 };
        },
      } } as unknown as CtxLike)) as InfoLike;
      return { response, requests, info };
    },

    /** Same as extract() but asserts the extractor throws with the given code. */
    async extractFails(url: string, response: MockResponse, expectedCode: string): Promise<{ code?: string; remedy?: string; message: string }> {
      const { ctx } = mockCtx();
      const ex = plugin.extractors![0] as { extract: (u: URL, c: unknown) => Promise<unknown> };
      try {
        await ex.extract(new URL(url), { ...ctx, http: {
          // Same merge as extract(): keep request(), override text() only.
          ...(ctx.http as unknown as Record<string, unknown>),
          text: async (u: string) => ({ text: response.text, finalUrl: response.finalUrl ?? u, status: response.status ?? 200 }),
        } } as unknown as CtxLike);
      } catch (e) {
        const err = e as { code?: string; remedy?: string; message: string };
        if (expectedCode && err.code !== expectedCode) {
          throw new Error(`expected error code ${expectedCode}, got ${String(err.code)} (${err.message})`);
        }
        return err;
      }
      throw new Error(`expected extractor to throw ${expectedCode || "an error"}, but it resolved`);
    },
  };
}
