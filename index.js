// lastfm-unofficial: read a PUBLIC Last.fm profile's now playing + recent tracks without an API key.
// Unofficial. Not affiliated with, endorsed by or supported by Last.fm. It reads the public profile page, not the
// official API, so it can break whenever Last.fm changes its markup. Server-side use only. See README for the caveats.

const BASE = 'https://www.last.fm';
const DEFAULT_UA = 'lastfm-unofficial/0.1 (+https://github.com/smolvivek/lastfm-unofficial)';
const BLANK_IMAGE = '2a96cbd8b46e442fc41c2b86b821562f'; // Last.fm's grey "no artwork" placeholder
const USER_RE = /^[A-Za-z][A-Za-z0-9_-]{1,14}$/;      // Last.fm usernames: 2-15 chars, letters/digits/-/_

/** Every failure is one of these, with a stable `code` you can switch on. */
export class LastfmUnofficialError extends Error {
  constructor(code, message, extra = {}) { super(message); this.name = 'LastfmUnofficialError'; this.code = code; Object.assign(this, extra); }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
  return ENTITIES[e.toLowerCase()] ?? m;
});
const text = (html) => decode(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i')); return m ? decode(m[2] ?? m[3]) : null; };
const hasClass = (classAttr, c) => !!classAttr && classAttr.split(/\s+/).includes(c);
const abs = (href) => (href ? new URL(href, BASE).href : null);

/** Returns the inner HTML of the first <td> carrying `cls`, or null. */
function cell(rowHtml, cls) {
  const re = /<td\b([^>]*)>/gi; let m;
  while ((m = re.exec(rowHtml))) {
    if (!hasClass(attr(m[1], 'class'), cls)) continue;
    const end = rowHtml.indexOf('</td>', re.lastIndex);
    return rowHtml.slice(re.lastIndex, end === -1 ? undefined : end);
  }
  return null;
}
function link(html) {
  const m = html?.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
  return m ? { href: attr(m[1], 'href'), title: attr(m[1], 'title'), text: text(m[2]) } : null;
}

/**
 * Pure parser: the HTML of /user/<name>/partial/recenttracks -> tracks, newest first.
 * Throws ParseError if the page does not look like a recent-tracks list at all (private profile, or Last.fm changed).
 */
export function parseRecentTracks(html) {
  if (typeof html !== 'string' || !html.includes('chartlist')) {
    throw new LastfmUnofficialError('ParseError', 'Not a Last.fm recent-tracks list (profile may be private, or the page layout changed).');
  }
  const tracks = [];
  const trRe = /<tr\b([^>]*)>/gi; let m;
  while ((m = trRe.exec(html))) {
    const rowClass = attr(m[1], 'class');
    if (!hasClass(rowClass, 'chartlist-row')) continue;
    const end = html.indexOf('</tr>', trRe.lastIndex);
    const row = html.slice(trRe.lastIndex, end === -1 ? undefined : end);
    const name = link(cell(row, 'chartlist-name'));
    const artist = link(cell(row, 'chartlist-artist'));
    if (!name || !artist) continue;                       // not a track row we understand: skip, never guess
    const art = cell(row, 'chartlist-image');
    const img = art?.match(/<img\b([^>]*)>/i);
    const src = img ? attr(img[1], 'src') : null;
    const album = link(art);
    const ts = Number(attr(m[1], 'data-timestamp'));
    tracks.push({
      name: name.title || name.text,
      artist: artist.title || artist.text,
      album: img ? attr(img[1], 'alt') || null : null,
      url: abs(name.href),
      artistUrl: abs(artist.href),
      albumUrl: abs(album?.href),
      image: src && !src.includes(BLANK_IMAGE) ? src : null,
      nowPlaying: hasClass(rowClass, 'chartlist-row--now-scrobbling') || /\bchartlist-now-scrobbling\b/.test(row),
      playedAt: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString() : null,
    });
  }
  return tracks;
}

const cache = new Map(); // user(lowercase) -> { at, promise }

async function fetchHtml(user, { fetch: f, userAgent, timeoutMs }) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await f(`${BASE}/user/${encodeURIComponent(user)}/partial/recenttracks?ajax=1`, {
      headers: { 'user-agent': userAgent, accept: 'text/html', 'accept-language': 'en' }, signal: ctl.signal, redirect: 'follow',
    });
  } catch (e) {
    throw new LastfmUnofficialError(e?.name === 'AbortError' ? 'Timeout' : 'NetworkError', `Could not reach Last.fm: ${e?.message || e}`);
  } finally { clearTimeout(timer); }
  const body = await res.text();
  if (res.status === 404) throw new LastfmUnofficialError('UserNotFound', `No Last.fm user "${user}".`, { status: 404 });
  if (res.status === 429) throw new LastfmUnofficialError('RateLimited', 'Last.fm asked us to slow down.', { status: 429, retryAfter: Number(res.headers.get('retry-after')) || null });
  if (res.status === 403 || res.status === 503 || /Just a moment|cf-challenge|Attention Required/i.test(body.slice(0, 4000))) {
    throw new LastfmUnofficialError('Blocked', 'Last.fm refused this request (bot protection). Try again later or from another network.', { status: res.status });
  }
  if (!res.ok) throw new LastfmUnofficialError('HttpError', `Last.fm answered HTTP ${res.status}.`, { status: res.status });
  return body;
}

/**
 * Recent tracks of a public profile, newest first (the first page only, at most `limit`).
 * Results are cached per user for `cacheMs` (default 15 s) and concurrent calls share one request,
 * so a busy page cannot hammer Last.fm. Do not lower the cache to hammer it either.
 * @param {string} user
 * @param {{ limit?: number, cacheMs?: number, timeoutMs?: number, userAgent?: string, fetch?: typeof fetch }} [opts]
 */
export async function getRecentTracks(user, opts = {}) {
  const { limit = 10, cacheMs = 15000, timeoutMs = 8000, userAgent = DEFAULT_UA, fetch: f = globalThis.fetch } = opts;
  if (typeof user !== 'string' || !USER_RE.test(user)) throw new LastfmUnofficialError('InvalidUser', 'Last.fm usernames are 2-15 characters: letters, digits, "-" or "_".');
  const key = user.toLowerCase(); const hit = cache.get(key);
  let p;
  if (hit && Date.now() - hit.at < cacheMs) p = hit.promise;
  else {
    p = fetchHtml(user, { fetch: f, userAgent, timeoutMs }).then(parseRecentTracks);
    const entry = { at: Date.now(), promise: p }; cache.set(key, entry);
    p.catch(() => { if (cache.get(key) === entry) cache.delete(key); }); // never cache a failure
  }
  return (await p).slice(0, Math.max(1, Math.min(50, limit)));
}

/** The newest track plus whether it is playing right now. `null` if the profile has no scrobbles. */
export async function getNowPlaying(user, opts = {}) {
  const [t] = await getRecentTracks(user, { ...opts, limit: 1 });
  return t ? { playing: t.nowPlaying, ...t } : null;
}

/** Test helper. */
export const _clearCache = () => cache.clear();
