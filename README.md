# Media Convert — image & video converter

Compress, convert and resize images and videos **in the browser**. Files never leave the user's machine; the site is plain static files hosted on Cloudflare (Workers static assets).

## Features

- **Images**: compress / convert to WebP, AVIF, JPEG, PNG, resize by width (Canvas + wasm AVIF encoder).
- **Videos**: compress, convert to MP4 (H.264) or WebM (VP8), resize (1080p/720p/480p), video → GIF (ffmpeg.wasm).
- Before/after compare, per-file download, ZIP download of everything.

## How it works

| File | Role |
|------|------|
| `client/engine.js` | Processing: `compressImage()`, `processVideo()` |
| `client/index.html`, `script.js`, `styles.css` | UI |
| `client/vendor/ffmpeg*` | `@ffmpeg/ffmpeg` 0.12.15 + `@ffmpeg/util` (must be same-origin for the worker) |
| `client/vendor/avif` | `@jsquash/avif` single-thread encoder (fallback when the browser can't encode AVIF) |
| `wrangler.jsonc` | Cloudflare config, serves `client/` |

The ffmpeg core (~30 MB wasm) loads from jsDelivr on first video use: Cloudflare caps a static asset at 25 MiB.

Limits: images ≤ 50 MB, videos ≤ 500 MB (wasm memory), 20 files at a time. Video runs single-threaded, so long or 4K videos are slow.

## Develop

```bash
npx wrangler dev        # http://localhost:8787
```

## Deploy

```bash
npx wrangler login      # once
npx wrangler deploy
```

## License

MIT
