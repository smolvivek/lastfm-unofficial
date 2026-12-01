# lastfm-unofficial

**An unofficial, third-party, key-less way to show what someone is listening to on Last.fm.**
Zero dependencies. About 150 lines. Node 18+, Vercel, Cloudflare Workers, Deno and Bun.

> **Not affiliated with Last.fm.** This project is not made, endorsed or supported by Last.fm or its owners.
> "Last.fm" is a trademark of its owner and is used here only to say what this works with.

> **Status, 2 December 2026 (please read):** the parser is verified against live Last.fm profile pages, including one that was
> scrobbling at the time. **Fetching from a server is not.** The first request from a Vercel serverless function was answered
> with `HTTP 406` (this library throws `HttpError` with `status: 406`), even though the same page loads fine in a browser.
> This library identifies itself honestly and does not pretend to be a browser, so it will not get past that. It may work from
> other hosts or networks, or later. Test from your own host before relying on it, and tell me what you see in an issue.

## Why this exists

On 1 December 2026 Last.fm began requiring a paid **Pro** subscription for the owner of an API key. Every free key now gets:

```
error 33: Pro Required - The owner of this API key must have an active Pro subscription to call this method
```

A lot of personal sites and widgets that show "now playing" went dark that day. If you are happy to pay for Pro, **the official API is still the right tool**. This library is for the small case where you only want to show *your own public profile's* current track on your own site.

## Use

```js
import { getNowPlaying, getRecentTracks } from 'lastfm-unofficial';

const np = await getNowPlaying('bumvee');
// { playing: true, name: 'Alchemy', artist: 'Shane Eagle', album: 'Never Meet Your Heroes',
//   url, artistUrl, albumUrl, image, nowPlaying: true, playedAt: '2026-12-01T15:28:48.000Z' }

const recent = await getRecentTracks('bumvee', { limit: 10 }); // newest first
```

As a Vercel function:

```js
import { getNowPlaying } from 'lastfm-unofficial';
export default async (req, res) => {
  try {
    const t = await getNowPlaying('your-username');
    res.setHeader('Cache-Control', 's-maxage=15, stale-while-revalidate=30');
    res.status(t ? 200 : 404).json(t ?? { error: 'no tracks' });
  } catch (e) { res.status(e.code === 'UserNotFound' ? 404 : 502).json({ error: e.code }); }
};
```

`playing` is `true` only while Last.fm itself shows "Scrobbling now". Otherwise the newest track is the last one played, with `playedAt` telling you when.

### Options

| option | default | |
|---|---|---|
| `limit` | `10` | 1 to 50 (this reads one page only) |
| `cacheMs` | `15000` | per-user cache; concurrent calls share one request |
| `timeoutMs` | `8000` | |
| `userAgent` | identifies this project | **set your own** so Last.fm can tell who is calling |
| `fetch` | `globalThis.fetch` | inject your own |

### Errors

Everything throws `LastfmUnofficialError` with a stable `code`: `InvalidUser`, `UserNotFound`, `RateLimited` (with `retryAfter`), `Blocked`, `Timeout`, `NetworkError`, `HttpError`, `ParseError`.

## Read this before you use it

- **It reads a public web page, not the API.** That page is Last.fm's, not a documented interface. It can change or disappear without notice, and then this breaks. `ParseError` means exactly that, so please open an issue with a fresh capture.
- **It may be against Last.fm's Terms of Service.** I am not a lawyer and this is not legal advice. Last.fm's `robots.txt` does not disallow `/user/` pages for generic crawlers, but that is not the same as permission. Read their terms and decide for yourself. You are responsible for how you use this.
- **Be polite.** It is built to be small on purpose: public profiles only, first page only, no login, no pagination, a built-in cache. Do not use it to bulk-collect other people's data, and do not turn the cache off.
- **Public profiles only.** A private profile returns `ParseError`.
- **Last.fm may refuse server requests** (`Blocked`, or `HttpError` with `status: 406`, see Status above). This library will not disguise itself to get around that. Handle the error and fall back gracefully.
- **Best practice:** try the official API first when you have a working Pro key, and use this only as the fallback.

## Tests

```
npm test
```

Parser tests run against fixtures that copy the real markup's structure (`test/fixtures`). The parser was also checked against live profile pages, including one that was scrobbling at the time.

## License

MIT. See [LICENSE](LICENSE).
