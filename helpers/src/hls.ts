export interface M3u8Segment {
  uri: string;
  duration: number;
  title?: string;
  discontinuity: boolean;
  byteRange?: { length: number; offset?: number };
  key?: { method: string; uri?: string; iv?: string };
  /** EXT-X-MAP init segment (fMP4 playlists); persists until the next EXT-X-MAP tag. */
  map?: { uri: string };
}

export interface M3u8Playlist {
  targetDuration: number;
  version?: number;
  endlist: boolean;
  segments: M3u8Segment[];
}

/** Parse a media playlist (#EXTM3U). Master playlists are out of scope here. */
export function parseM3u8(text: string): M3u8Playlist {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (!lines.includes("#EXTM3U")) throw new Error("not an m3u8 playlist");
  const pl: M3u8Playlist = { targetDuration: 0, endlist: false, segments: [] };
  let dur = 0;
  let title: string | undefined;
  let disc = false;
  let br: M3u8Segment["byteRange"];
  let key: M3u8Segment["key"];
  let map: M3u8Segment["map"];
  for (const line of lines) {
    if (!line || line.startsWith("#EXTM3U")) continue;
    if (line.startsWith("#EXT-X-VERSION:")) pl.version = Number(line.slice(15));
    else if (line.startsWith("#EXT-X-TARGETDURATION:")) pl.targetDuration = Number(line.slice(22));
    else if (line.startsWith("#EXT-X-ENDLIST")) pl.endlist = true;
    else if (line.startsWith("#EXT-X-DISCONTINUITY")) disc = true;
    else if (line.startsWith("#EXT-X-BYTERANGE:")) {
      const [len, off] = line.slice(17).split("@");
      br = { length: Number(len), offset: off !== undefined ? Number(off) : undefined };
    } else if (line.startsWith("#EXT-X-KEY:")) {
      const attrs = parseAttrs(line.slice(11));
      key = { method: attrs.METHOD ?? "NONE", uri: attrs.URI, iv: attrs.IV };
    } else if (line.startsWith("#EXT-X-MAP:")) {
      // fMP4 init segment — without this, fMP4 HLS playlists (most modern
      // YouTube/SoundCloud streams) produce unplayable output (B6).
      const attrs = parseAttrs(line.slice(11));
      if (attrs.URI !== undefined && !attrs.URI) {
        throw new Error("EXT-X-MAP with an empty URI (would silently inherit a stale init segment)");
      }
      if (attrs.URI) map = { uri: attrs.URI };
    } else if (line.startsWith("#EXTINF:")) {
      const v = line.slice(8);
      const i = v.indexOf(",");
      const parsed = Number(i === -1 ? v : v.slice(0, i));
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`invalid EXT-X-INF duration: ${JSON.stringify(v.slice(0, i === -1 ? undefined : i))}`);
      }
      dur = parsed;
      if (i !== -1 && v.slice(i + 1)) title = v.slice(i + 1);
    } else if (!line.startsWith("#")) {
      pl.segments.push({ uri: line, duration: dur, title, discontinuity: disc, byteRange: br, key, map });
      dur = 0;
      title = undefined;
      disc = false;
      br = undefined;
      key = undefined;
      // NOTE: map persists across segments until a new EXT-X-MAP (per the HLS spec)
    }
  }
  return pl;
}

/** Quote-aware tag attribute parser: `URI="a,b",IV=0x12` → { URI: "a,b", IV: "0x12" }.
 * Handles escaped quotes (`\"`) inside quoted values and stray spaces before the
 * separating comma — the previous index-based scan desynced on both. */
export function parseAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < raw.length) {
    const eq = raw.indexOf("=", i);
    if (eq === -1) break;
    const name = raw.slice(i, eq).trim();
    i = eq + 1;
    let value = "";
    if (raw[i] === '"') {
      i += 1;
      while (i < raw.length) {
        const ch = raw[i];
        if (ch === "\\" && raw[i + 1] === '"') {
          value += '"';
          i += 2;
          continue;
        }
        if (ch === '"') {
          i += 1;
          break;
        }
        value += ch;
        i += 1;
      }
      // tolerate whitespace between the closing quote and the next comma
      while (i < raw.length && raw[i] !== ",") i += 1;
      if (raw[i] === ",") i += 1;
    } else {
      const end = raw.indexOf(",", i);
      value = raw.slice(i, end === -1 ? raw.length : end).trim();
      i = end === -1 ? raw.length : end + 1;
    }
    if (name) out[name] = value;
  }
  return out;
}
