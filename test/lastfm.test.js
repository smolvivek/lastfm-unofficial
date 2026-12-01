import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseRecentTracks, getRecentTracks, getNowPlaying, LastfmUnofficialError, _clearCache } from '../index.js';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}.html`, import.meta.url), 'utf8');
const resp = (body, status = 200, headers = {}) => new Response(body, { status, headers });
const mockFetch = (r) => { const calls = []; const f = async (url, init) => { calls.push({ url, init }); return typeof r === 'function' ? r(url, init) : r.clone(); }; f.calls = calls; return f; };
const code = (c) => (e) => e instanceof LastfmUnofficialError && e.code === c;

test('parses an idle profile: newest first, not playing', () => {
  const t = parseRecentTracks(fx('idle'));
  assert.equal(t.length, 3);
  assert.deepEqual(t[0], {
    name: 'Example Track', artist: 'Example Artist', album: 'Example Album',
    url: 'https://www.last.fm/music/Example+Artist/_/Example+Track',
    artistUrl: 'https://www.last.fm/music/Example+Artist',
    albumUrl: 'https://www.last.fm/music/Example+Artist/Example+Album',
    image: 'https://lastfm-img.freetls.fastly.net/i/u/64s/6c2a5cd45a01eeab7ec98d63b7092cdd.jpg',
    nowPlaying: false, playedAt: '2026-12-01T15:28:48.000Z',
  });
  assert.ok(t.every((x) => x.nowPlaying === false));
});

test('detects the track that is playing right now', () => {
  const t = parseRecentTracks(fx('live'));
  assert.equal(t[0].nowPlaying, true);
  assert.equal(t[0].name, 'Live Track');
  assert.equal(t[1].nowPlaying, false);
});

test('decodes HTML entities and drops the blank placeholder artwork', () => {
  const t = parseRecentTracks(fx('idle'));
  assert.equal(t[1].artist, 'Simon & Garfunkel');
  assert.equal(t[1].album, 'Greatest "Hits"');
  assert.equal(t[1].image, null);
  assert.equal(t[2].name, "Don't Stop");
  assert.equal(t[2].artist, "Guns N' Roses");
});

test('an empty list is [], not an error', () => assert.deepEqual(parseRecentTracks(fx('empty')), []));

test('skips rows it does not understand instead of guessing', () => {
  const html = fx('idle').replace(/<td class="chartlist-artist">[\s\S]*?<\/td>/, '<td class="chartlist-artist"></td>');
  assert.equal(parseRecentTracks(html).length, 2);
});

test('unrecognised pages are a ParseError', () => {
  assert.throws(() => parseRecentTracks('<html><body>nope</body></html>'), code('ParseError'));
  assert.throws(() => parseRecentTracks(undefined), code('ParseError'));
});

test('getNowPlaying returns the newest track with playing flag, or null', async () => {
  _clearCache();
  const np = await getNowPlaying('someone', { fetch: mockFetch(resp(fx('live'))) });
  assert.equal(np.playing, true); assert.equal(np.name, 'Live Track');
  _clearCache();
  assert.equal(await getNowPlaying('someone', { fetch: mockFetch(resp(fx('empty'))) }), null);
});

test('requests the public partial with an identifying User-Agent', async () => {
  _clearCache(); const f = mockFetch(resp(fx('idle')));
  await getRecentTracks('Some_One-1', { fetch: f, userAgent: 'my-app/1.0' });
  assert.equal(f.calls[0].url, 'https://www.last.fm/user/Some_One-1/partial/recenttracks?ajax=1');
  assert.equal(f.calls[0].init.headers['user-agent'], 'my-app/1.0');
});

test('limit is honoured and clamped', async () => {
  _clearCache(); const f = mockFetch(resp(fx('idle')));
  assert.equal((await getRecentTracks('someone', { fetch: f, limit: 2 })).length, 2);
  assert.equal((await getRecentTracks('someone', { fetch: f, limit: 0 })).length, 1);
});

test('caches per user and shares concurrent requests', async () => {
  _clearCache(); const f = mockFetch(resp(fx('idle')));
  await Promise.all([getRecentTracks('someone', { fetch: f }), getRecentTracks('SomeOne', { fetch: f }), getRecentTracks('someone', { fetch: f })]);
  await getRecentTracks('someone', { fetch: f });
  assert.equal(f.calls.length, 1);
  await getRecentTracks('another', { fetch: f });
  assert.equal(f.calls.length, 2);
});

test('failures are not cached', async () => {
  _clearCache(); let n = 0;
  const f = mockFetch(() => (++n === 1 ? resp('x', 500) : resp(fx('idle'))));
  await assert.rejects(getRecentTracks('someone', { fetch: f }), code('HttpError'));
  assert.equal((await getRecentTracks('someone', { fetch: f })).length, 3);
});

test('maps HTTP problems to stable error codes', async () => {
  const cases = [[404, 'UserNotFound'], [429, 'RateLimited'], [403, 'Blocked'], [503, 'Blocked'], [500, 'HttpError']];
  for (const [status, c] of cases) { _clearCache(); await assert.rejects(getRecentTracks('someone', { fetch: mockFetch(resp('x', status, { 'retry-after': '7' })) }), code(c), String(status)); }
  _clearCache(); await assert.rejects(getRecentTracks('someone', { fetch: mockFetch(resp(fx('blocked'))) }), code('Blocked'));
  _clearCache();
  await assert.rejects(getRecentTracks('someone', { fetch: mockFetch(resp('x', 429, { 'retry-after': '7' })) }), (e) => e.code === 'RateLimited' && e.retryAfter === 7);
});

test('network failures and timeouts', async () => {
  _clearCache(); await assert.rejects(getRecentTracks('someone', { fetch: async () => { throw new TypeError('boom'); } }), code('NetworkError'));
  _clearCache(); await assert.rejects(getRecentTracks('someone', { timeoutMs: 20, fetch: (u, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))) }), code('Timeout'));
});

test('rejects usernames that could alter the URL', async () => {
  for (const bad of ['', 'a', '../etc', 'a/b', 'a?x=1', 'x'.repeat(16), '1abc', null, 42]) await assert.rejects(getRecentTracks(bad, { fetch: mockFetch(resp('')) }), code('InvalidUser'), String(bad));
});
