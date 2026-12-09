// Browser-side processing engine: images via Canvas (+ wasm AVIF), video via ffmpeg.wasm.
// Nothing is uploaded; everything runs on the user's machine.
import { FFmpeg } from './vendor/ffmpeg/index.js'
import { fetchFile, toBlobURL } from './vendor/ffmpeg-util/index.js'

// shortcut: single-thread core (no COOP/COEP needed); switch to @ffmpeg/core-mt + headers if video speed matters.
const CORE_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm'
// ffmpeg.wasm heap tops out around 2 GB; input + output must fit in it.
export const MAX_VIDEO_MB = 500
export const MAX_IMAGE_MB = 50

const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp', avif: 'avif', mp4: 'mp4', webm: 'webm', gif: 'gif' }
// PNG → WebP: browsers only write lossless PNG, so PNG can't shrink by quality; WebP keeps transparency.
const IMAGE_AUTO = { 'image/jpeg': 'jpeg', 'image/png': 'webp', 'image/webp': 'webp', 'image/avif': 'avif' }

export const isVideo = (file) => file.type.startsWith('video/')
export const isImage = (file) => file.type.startsWith('image/')

const rename = (name, fmt) => name.replace(/\.[^.]+$/, '') + '.' + EXT[fmt]

// ── Images ────────────────────────────────────────────────────────────────────

/**
 * @param {File} file
 * @param {{format?: 'auto'|'webp'|'avif'|'jpeg'|'png', quality?: number, width?: number}} opts
 * @returns {Promise<{blob: Blob, name: string, format: string, keptOriginal: boolean}>}
 */
export async function compressImage(file, { format = 'webp', quality = 80, width = 0 } = {}) {
  // shortcut: animated GIF/WebP keep only the first frame here; route them to processVideo(gif) if animation matters.
  const fmt = format === 'auto' ? (IMAGE_AUTO[file.type] || 'webp') : format
  const bmp = await createImageBitmap(file)
  const scale = width && bmp.width > width ? width / bmp.width : 1
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale)
  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  if (fmt === 'jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h) } // JPEG has no alpha
  ctx.drawImage(bmp, 0, 0, w, h)
  bmp.close()

  const q = Math.min(Math.max(quality, 1), 100) / 100
  let blob = await canvas.convertToBlob({ type: 'image/' + fmt, quality: q })
  if (blob.type !== 'image/' + fmt) {
    if (fmt !== 'avif') throw new Error(`Your browser cannot encode ${fmt.toUpperCase()}`)
    blob = await encodeAvif(ctx.getImageData(0, 0, w, h), quality)
  }
  // Re-encoding an already-small file in the same format can grow it; never hand back something bigger.
  if (blob.size >= file.size && file.type === 'image/' + fmt && scale === 1) {
    return { blob: file, name: file.name, format: fmt, keptOriginal: true }
  }
  return { blob, name: rename(file.name, fmt), format: fmt, keptOriginal: false }
}

let avifEncode
async function encodeAvif(imageData, quality) {
  avifEncode ??= (await import('./vendor/avif/encode.js')).default
  const buf = await avifEncode(imageData, { quality: Math.min(quality, 70), speed: 6 })
  return new Blob([buf], { type: 'image/avif' })
}

// ── Video ─────────────────────────────────────────────────────────────────────

let ffmpegReady
let chain = Promise.resolve() // one ffmpeg instance, jobs run one at a time

function getFFmpeg() {
  ffmpegReady ??= (async () => {
    const ff = new FFmpeg()
    await ff.load({
      coreURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.js`, 'text/javascript'),
      wasmURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
    })
    return ff
  })().catch((e) => { ffmpegReady = null; throw e })
  return ffmpegReady
}

/** Start downloading the ~30 MB video engine early (e.g. when the user picks a video). */
export const preloadVideoEngine = () => getFFmpeg().catch(() => {})

const CRF = {
  mp4: { high: 23, medium: 28, low: 32 },
  webm: { high: 31, medium: 37, low: 43 },
}
// Typical bits per pixel per frame for real footage at each CRF preset (used only for estimates).
const BPP = { high: 0.1, medium: 0.06, low: 0.035 }
const AUDIO_BPS = { mp4: 128_000, webm: 96_000 }
const MB = 1024 * 1024

/** Read duration and size of a video without decoding it. @returns {Promise<{duration:number,width:number,height:number}>} */
export function videoInfo(file) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video')
    const url = URL.createObjectURL(file)
    v.preload = 'metadata'
    v.onloadedmetadata = () => { resolve({ duration: v.duration || 0, width: v.videoWidth, height: v.videoHeight }); URL.revokeObjectURL(url) }
    v.onerror = () => { reject(new Error('Cannot read video metadata')); URL.revokeObjectURL(url) }
    v.src = url
  })
}

function clipSeconds(info, { format = 'mp4', start = 0, duration } = {}) {
  const left = Math.max(info.duration - start, 0)
  const d = duration ?? (format === 'gif' ? 5 : 0)
  return d ? Math.min(d, left) : left
}

/**
 * Rough output size in bytes, for showing the user before they convert.
 * @param {{duration:number,width:number,height:number}} info from videoInfo()
 * @param {number} srcBytes original file size
 * @param {object} opts same opts as processVideo
 */
export function estimateVideoSize(info, srcBytes, opts = {}) {
  const { format = 'mp4', quality = 'medium', width = 0, fps = 12, muted = false, maxMB = 0 } = opts
  if (!info.width || !info.duration) return 0
  const secs = clipSeconds(info, opts)
  const outW = Math.min(width || (format === 'gif' ? 480 : info.width), info.width)
  const outH = info.height * outW / info.width
  if (format === 'gif') return Math.round(outW * outH * fps * secs * 0.12) // ~1 byte per 8 px per frame after LZW
  const model = BPP[quality] * (format === 'webm' ? 1.3 : 1) * outW * outH * 30 * secs / 8
    + (muted ? 0 : AUDIO_BPS[format] * secs / 8)
  // A CRF re-encode rarely beats the source by much less than its own bitrate; scale the source by clip and pixels.
  const fromSource = srcBytes * (secs / info.duration) * ((outW * outH) / (info.width * info.height))
  const est = Math.min(model, fromSource)
  return Math.round(maxMB ? Math.min(est, maxMB * MB) : est)
}

/**
 * @param {File} file
 * @param {{format?: 'mp4'|'webm'|'gif', quality?: 'high'|'medium'|'low', width?: number,
 *          start?: number, duration?: number, fps?: number, muted?: boolean}} opts
 *   width 0 = keep original. start/duration (seconds) trim the clip; GIF defaults to the first 5 s.
 * @param {(ratio: number) => void} [onProgress] 0..1
 * @returns {Promise<{blob: Blob, name: string, format: string}>}
 */
export function processVideo(file, opts = {}, onProgress = () => {}) {
  if (file.size > MAX_VIDEO_MB * 1024 * 1024) {
    return Promise.reject(new Error(`Video too large for in-browser processing (max ${MAX_VIDEO_MB} MB)`))
  }
  const job = chain.then(() => runVideo(file, opts, onProgress))
  chain = job.catch(() => {})
  return job
}

async function runVideo(file, opts, onProgress) {
  const { format = 'mp4', maxMB = 0 } = opts
  if (!maxMB || format === 'gif') return encodeVideo(file, opts, onProgress)

  // Size cap: CRF keeps the chosen quality, a bitrate ceiling keeps it under maxMB; re-encode lower if it still overshoots.
  const limit = maxMB * MB
  const info = await videoInfo(file)
  const secs = clipSeconds(info, opts) || 1
  let audio = opts.muted ? 0 : AUDIO_BPS[format]
  if (audio * secs / 8 > limit * 0.25) audio = 48_000 // tiny budgets: give the picture the bits
  let vbps = (limit * 8 * 0.92) / secs - audio
  let width = Math.min(opts.width || info.width, info.width)
  for (let attempt = 0; attempt < 4; attempt++) {
    if (vbps < 50_000 || width < 160) break
    const out = await encodeVideo(file, { ...opts, width, vbps: Math.round(vbps), abps: audio }, onProgress)
    if (out.blob.size <= limit) return out
    // Encoders hit a quality floor on detailed footage, so lower the resolution too, not only the bitrate.
    const ratio = (limit / out.blob.size) * 0.9
    vbps *= Math.max(ratio, 0.7)
    width = Math.round(width * Math.sqrt(ratio))
  }
  throw new Error(`Target too small: cannot fit ${secs.toFixed(0)} s of video into ${maxMB} MB`)
}

async function encodeVideo(file, opts, onProgress) {
  const { format = 'mp4', quality = 'medium', width = 0, start = 0, fps = 12, muted = false, vbps = 0, abps = 0 } = opts
  const duration = opts.duration ?? (format === 'gif' ? 5 : 0)
  const ff = await getFFmpeg()
  const input = 'in.' + (file.name.split('.').pop() || 'mp4')
  const output = 'out.' + EXT[format]
  const onProg = ({ progress }) => onProgress(Math.min(Math.max(progress, 0), 1))
  ff.on('progress', onProg)

  // Even dimensions are required by yuv420p encoders; width 0 keeps the source size.
  const maxW = width || 'iw'
  const scale = `scale='trunc(min(${maxW},iw)/2)*2':-2`
  const trim = [...(start ? ['-ss', String(start)] : []), ...(duration ? ['-t', String(duration)] : [])]

  let args
  if (format === 'gif') {
    const gifW = width || 480
    args = [...trim, '-i', input,
      '-vf', `fps=${fps},scale='min(${gifW},iw)':-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`,
      '-loop', '0', output]
  } else if (format === 'webm') {
    // libvpx: -crf with -b:v = constrained quality, -b:v acts as the ceiling.
    args = [...trim, '-i', input, '-vf', scale,
      '-c:v', 'libvpx', '-crf', String(CRF.webm[quality]), '-b:v', String(vbps || 2_000_000),
      ...(vbps ? ['-maxrate', String(vbps), '-bufsize', String(vbps * 2), '-qmax', '63'] : []), '-deadline', 'realtime', '-cpu-used', '8',
      ...(muted ? ['-an'] : ['-c:a', 'libopus', '-b:a', String(abps || AUDIO_BPS.webm)]), output]
  } else {
    args = [...trim, '-i', input, '-vf', scale,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(CRF.mp4[quality]), '-pix_fmt', 'yuv420p',
      ...(vbps ? ['-maxrate', String(vbps), '-bufsize', String(vbps * 2)] : []),
      ...(muted ? ['-an'] : ['-c:a', 'aac', '-b:a', String(abps || AUDIO_BPS.mp4)]), '-movflags', '+faststart', output]
  }

  try {
    await ff.writeFile(input, await fetchFile(file))
    const code = await ff.exec(args)
    if (code !== 0) throw new Error('Video conversion failed (unsupported codec or corrupted file)')
    const data = await ff.readFile(output)
    onProgress(1)
    const mime = format === 'gif' ? 'image/gif' : 'video/' + format
    return { blob: new Blob([data.buffer], { type: mime }), name: rename(file.name, format), format }
  } finally {
    ff.off('progress', onProg)
    await ff.deleteFile(input).catch(() => {})
    await ff.deleteFile(output).catch(() => {})
  }
}
