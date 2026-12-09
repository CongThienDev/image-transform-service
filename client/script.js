import { isImage, isVideo, compressImage, processVideo, preloadVideoEngine, videoInfo, estimateVideoSize, MAX_IMAGE_MB, MAX_VIDEO_MB } from './engine.js'

const MAX_FILES = 20
const FFLATE = 'https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js'
const $ = (s) => document.querySelector(s)
const items = [] // { id, file, kind, url, el, result?, outUrl? }
let nextId = 0
let running = false
let showResults = false // step 3 view; 'Đổi tuỳ chọn' goes back to step 2
let step = 1
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches

$('#max-img').textContent = MAX_IMAGE_MB
$('#max-vid').textContent = MAX_VIDEO_MB

// ── Helpers ───────────────────────────────────────────────────────────────────
const fmt = (b) => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(2) + ' MB'
const val = (name) => document.querySelector(`input[name="${name}"]:checked`).value
const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

function setStep(n) {
  for (let i = 1; i <= 3; i++) {
    const li = $('#st-' + i)
    li.classList.toggle('active', i === n)
    li.classList.toggle('done', i < n)
    li.toggleAttribute('aria-current', i === n)
  }
}

function notice(msg) {
  const n = $('#notice')
  n.textContent = msg
  n.hidden = !msg
}

// Show sub-options matching the selected goal radios.
function syncOptions() {
  document.querySelectorAll('[data-for]').forEach((el) => {
    const [name, v] = el.dataset.for.split('=')
    el.hidden = val(name) !== v
  })
  document.querySelectorAll('[data-hide-for]').forEach((el) => {
    const [name, v] = el.dataset.hideFor.split('=')
    el.hidden = val(name) === v
  })
}
document.addEventListener('change', () => { syncOptions(); updateEstimates() })
$('#vid-max').addEventListener('input', () => updateEstimates())
syncOptions()

// ── Adding files ──────────────────────────────────────────────────────────────
function addFiles(list) {
  const skipped = []
  for (const file of list) {
    const kind = isImage(file) ? 'image' : isVideo(file) ? 'video' : null
    if (!kind) { skipped.push(`"${file.name}" không phải ảnh hoặc video`); continue }
    const max = kind === 'image' ? MAX_IMAGE_MB : MAX_VIDEO_MB
    if (file.size > max * 1048576) { skipped.push(`"${file.name}" lớn hơn ${max} MB`); continue }
    if (items.length >= MAX_FILES) { skipped.push(`Chỉ xử lý tối đa ${MAX_FILES} file mỗi lần, các file còn lại đã bỏ qua`); break }
    const it = { id: nextId++, file, kind, url: URL.createObjectURL(file) }
    items.push(it)
    renderCard(it)
    if (kind === 'video') {
      preloadVideoEngine()
      videoInfo(file).then((info) => { it.info = info; updateEstimates() }, () => {})
    }
  }
  updateEstimates()
  notice(skipped.length ? 'Một số file chưa được thêm: ' + skipped.join('; ') + '.' : '')
  refresh()
}

function renderCard(it) {
  const li = document.createElement('li')
  li.className = 'item'
  const media = it.kind === 'video'
    ? `<video src="${it.url}" muted playsinline preload="metadata"></video>`
    : `<img src="${it.url}" alt="">`
  li.innerHTML = `
    <div class="thumb">${media}<span class="ok-badge" aria-hidden="true"><svg><use href="#i-check"/></svg></span></div>
    <div class="info">
      <p class="name" title="${esc(it.file.name)}">${esc(it.file.name)}</p>
      <p class="meta"><span class="tag">${it.kind === 'video' ? 'Video' : 'Ảnh'}</span> ${fmt(it.file.size)}<span class="out"></span></p>
      <p class="est muted" aria-live="polite"></p>
      <div class="bar" hidden><div></div></div>
      <p class="status muted" aria-live="polite"></p>
    </div>
    <div class="item-actions">
      <a class="btn primary dl" hidden><svg aria-hidden="true"><use href="#i-down"/></svg> Tải về</a>
      <button class="btn ghost rm" aria-label="Xoá ${esc(it.file.name)}"><svg aria-hidden="true"><use href="#i-x"/></svg></button>
    </div>
    <div class="preview" hidden></div>`
  li.querySelector('.rm').onclick = () => removeItem(it)
  it.el = li
  $('#results').append(li)
}

function removeItem(it) {
  URL.revokeObjectURL(it.url)
  if (it.outUrl) URL.revokeObjectURL(it.outUrl)
  it.el.remove()
  items.splice(items.indexOf(it), 1)
  refresh()
}

function refresh() {
  const done = items.filter((i) => i.result)
  const next = !items.length ? 1 : showResults && (running || done.length) ? 3 : 2
  // View Transitions animate the screen swap natively; skip when unsupported or motion is reduced.
  // A newer transition skips the previous one; that rejection is expected, not an error.
  if (next !== step && document.startViewTransition && !reduceMotion) document.startViewTransition(() => render(next, done)).ready.catch(() => {})
  else render(next, done)
}

function render(next, done) {
  step = next
  const has = (k) => items.some((i) => i.kind === k)
  $('.page').dataset.step = step
  $('#landing').hidden = step !== 1
  $('#work').hidden = step === 1
  $('#dock').hidden = step === 1
  $('#options').hidden = step === 3
  $('#img-opts').hidden = !has('image')
  $('#vid-opts').hidden = !has('video')
  $('#start').hidden = step === 3
  $('#start').disabled = running
  $('#start').textContent = running ? 'Đang xử lý…' : done.length ? 'Chạy lại' : 'Bắt đầu'
  $('#zip').hidden = step !== 3
  $('#zip').disabled = running || !done.length
  $('#zip').lastChild.textContent = done.length === 1 ? ' Tải về' : ' Tải tất cả (ZIP)'
  $('#again').hidden = step !== 3
  $('#reset').disabled = running
  $('#h-res').textContent = step === 3 ? 'Kết quả' : `File của bạn (${items.length})`
  if (step === 3) {
    const before = done.reduce((s, i) => s + i.file.size, 0)
    const after = done.reduce((s, i) => s + i.result.blob.size, 0)
    if (running || !done.length) { $('#summary-label').textContent = 'Đang xử lý'; $('#summary').textContent = `${done.length}/${items.length} file xong` }
    else setSummary('Đã xong', before, after, '')
  } else refreshEstTotal()
  setStep(step)
}

// Size line in the dock; the new size counts up/down to its value so the change is felt.
let shownAfter = 0, countRaf
function setSummary(label, before, after, approx) {
  $('#summary-label').textContent = label
  const pct = Math.round((1 - after / before) * 100)
  $('#summary').innerHTML = `<span class="from">${fmt(before)}</span><span class="arrow" aria-hidden="true">→</span><b class="to">${approx}<span>${fmt(after)}</span></b>` +
    (pct > 0 ? `<span class="pct good">−${pct}%</span>` : pct < 0 ? `<span class="pct warn">+${-pct}%</span>` : '')
  const span = $('#summary .to span'), from = shownAfter
  shownAfter = after
  cancelAnimationFrame(countRaf)
  if (reduceMotion || !from) return
  const t0 = performance.now()
  const tick = (t) => {
    const k = Math.min((t - t0) / 500, 1), e = 1 - (1 - k) ** 3
    span.textContent = fmt(Math.round(from + (after - from) * e))
    if (k < 1) countRaf = requestAnimationFrame(tick)
  }
  countRaf = requestAnimationFrame(tick)
}

const drop = $('#drop')
$('#file-input').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = '' })
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#file-input').click() } })
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over') })
drop.addEventListener('dragleave', () => drop.classList.remove('over'))
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files) })
window.addEventListener('dragover', (e) => e.preventDefault())
window.addEventListener('drop', (e) => e.preventDefault())

// ── Processing ────────────────────────────────────────────────────────────────
function imageOpts() {
  const goal = val('img-goal'), quality = +val('img-q')
  if (goal === 'convert') return { format: val('img-format'), quality, width: 0 }
  if (goal === 'resize') return { format: 'auto', quality, width: +val('img-width') }
  return { format: 'auto', quality, width: 0 }
}

function videoOpts() {
  const goal = val('vid-goal'), quality = val('vid-q'), muted = $('#vid-muted').checked
  if (goal === 'gif') return { format: 'gif', start: +$('#gif-start').value || 0, duration: Math.max(1, +$('#gif-dur').value || 5), width: +$('#gif-width').value, fps: +$('#gif-fps').value }
  if (goal === 'convert') return { format: val('vid-format'), quality, muted, width: 0 }
  if (goal === 'resize') return { format: 'mp4', quality, muted, width: +val('vid-width') }
  const cap = val('vid-cap'), maxMB = Math.max(+(cap === 'custom' ? $('#vid-max').value : cap) || 0, 0)
  if (goal === 'convert') return { format: val('vid-format'), quality, muted, width: 0, maxMB }
  if (goal === 'resize') return { format: 'mp4', quality, muted, width: +val('vid-width'), maxMB }
  return { format: 'mp4', quality, muted, width: 0, maxMB }
}

// ── Size estimates (before converting) ────────────────────────────────────────
// Images: a real trial encode (exact, reused by run()). Videos: a model from duration × pixels × preset.
let estGen = 0, estTimer
function updateEstimates() {
  clearTimeout(estTimer)
  estTimer = setTimeout(runEstimates, 300)
}

async function runEstimates() {
  const gen = ++estGen, io = imageOpts(), vo = videoOpts(), key = JSON.stringify(io)
  const show = (it, bytes, extra = '') => {
    it.est = bytes
    const d = Math.round((bytes / it.file.size - 1) * 100)
    it.el.querySelector('.est').innerHTML = `Dự kiến: <b>${vo.maxMB && it.kind === 'video' ? '≤' : '≈'} ${fmt(bytes)}</b> ` +
      (d < 0 ? `<span class="good">−${-d}%</span>` : d > 0 ? `<span class="warn">+${d}%</span>` : '') + extra
    refreshEstTotal()
  }
  for (const it of items.filter((i) => i.kind === 'video')) {
    if (!it.info) continue
    const secs = Math.max(Math.min(vo.duration ?? Infinity, it.info.duration - (vo.start || 0)), 0)
    const tooSmall = vo.maxMB && vo.format !== 'gif' && (vo.maxMB * 1048576 * 8 * 0.92) / secs - 48000 < 50000
    show(it, estimateVideoSize(it.info, it.file.size, vo),
      tooSmall ? ` <span class="warn">— ${vo.maxMB} MB quá nhỏ cho video dài ${Math.round(secs)} giây, hãy tăng giới hạn hoặc chọn Resize nhỏ hơn</span>` : '')
  }
  for (const it of items.filter((i) => i.kind === 'image')) {
    if (gen !== estGen) return // options changed again, a newer pass is running
    if (it.preview?.key !== key) {
      it.el.querySelector('.est').textContent = 'Đang tính dung lượng dự kiến…'
      try { it.preview = { key, result: await compressImage(it.file, io) } } catch { it.el.querySelector('.est').textContent = ''; continue }
      if (gen !== estGen) return
    }
    show(it, it.preview.result.blob.size, it.preview.result.keptOriginal ? ' <span class="warn">— định dạng này không nhẹ hơn được, hãy chọn WebP hoặc giảm kích thước</span>' : '')
  }
}

function refreshEstTotal() {
  if (step === 3 || running) return
  const known = items.filter((i) => i.est)
  if (!known.length) { $('#summary-label').textContent = 'Dự kiến'; $('#summary').textContent = 'Đang tính…'; return }
  const before = known.reduce((s, i) => s + i.file.size, 0), after = known.reduce((s, i) => s + i.est, 0)
  setSummary('Dung lượng dự kiến', before, after, '≈ ')
}

function friendlyError(e, kind) {
  const m = String(e?.message || e)
  if (/cannot encode/i.test(m)) return 'Trình duyệt này chưa hỗ trợ định dạng đã chọn. Hãy thử WebP hoặc dùng Chrome bản mới.'
  if (/target too small/i.test(m)) return `Không nén được xuống dưới ${videoOpts().maxMB} MB vì video quá dài. Hãy tăng giới hạn, chọn Resize nhỏ hơn hoặc bỏ âm thanh.`
  if (/too large/i.test(m)) return `Video quá lớn để xử lý trên trình duyệt (tối đa ${MAX_VIDEO_MB} MB).`
  if (/fetch|network|load/i.test(m)) return 'Không tải được bộ xử lý video. Kiểm tra mạng rồi bấm chạy lại.'
  if (kind === 'video') return 'Không xử lý được video này (định dạng lạ hoặc file hỏng). Thử file khác hoặc chọn MP4.'
  return 'Không đọc được ảnh này (file hỏng hoặc định dạng chưa hỗ trợ). Thử ảnh JPG/PNG khác.'
}

async function processItem(it, opts) {
  const el = it.el, status = el.querySelector('.status'), bar = el.querySelector('.bar'), fill = bar.firstElementChild
  if (it.outUrl) URL.revokeObjectURL(it.outUrl)
  it.result = it.outUrl = null
  el.className = 'item busy'
  el.querySelector('.dl').hidden = true
  el.querySelector('.preview').hidden = true
  el.querySelector('.out').textContent = ''
  bar.hidden = false
  fill.style.width = '0%'
  try {
    if (it.kind === 'image') {
      status.textContent = 'Đang xử lý…'
      fill.style.width = '60%'
      it.result = it.preview?.key === JSON.stringify(opts) ? it.preview.result : await compressImage(it.file, opts)
    } else {
      status.textContent = 'Đang chờ / tải bộ xử lý video (lần đầu ~30 MB)…'
      it.result = await processVideo(it.file, opts, (r) => {
        fill.style.width = Math.round(r * 100) + '%'
        status.textContent = `Đang chuyển đổi… ${Math.round(r * 100)}%`
      })
    }
    fill.style.width = '100%'
    showResult(it)
  } catch (e) {
    console.warn(e)
    el.className = 'item error'
    status.textContent = friendlyError(e, it.kind)
  }
  bar.hidden = true
  refresh()
}

function showResult(it) {
  const { el, file, result } = it
  it.outUrl = URL.createObjectURL(result.blob)
  const diff = result.blob.size / file.size - 1
  const pct = Math.abs(Math.round(diff * 100))
  el.className = 'item ok'
  el.querySelector('.out').innerHTML = ` → <b>${fmt(result.blob.size)}</b> ` +
    (!pct ? "" : diff < 0 ? `<span class="good">−${pct}%</span>` : diff > 0 ? `<span class="warn">+${pct}%</span>` : '')
  el.querySelector('.status').textContent = result.keptOriginal
    ? 'Ảnh đã tối ưu sẵn, giữ nguyên file gốc.'
    : pct && diff > 0 ? `Xong — file mới lớn hơn bản gốc (thường gặp với GIF hoặc file gốc đã nhẹ). Muốn nhẹ hơn: chọn "Nhẹ nhất" hoặc kích thước nhỏ hơn.` : `Xong · ${result.format.toUpperCase()}`
  const dl = el.querySelector('.dl')
  dl.href = it.outUrl
  dl.download = result.name
  dl.hidden = false
  dl.setAttribute('aria-label', 'Tải về ' + result.name)

  const pv = el.querySelector('.preview')
  pv.hidden = false
  if (it.kind === 'image') {
    pv.innerHTML = `
      <div class="compare">
        <img src="${it.url}" alt="Ảnh gốc">
        <img class="after" src="${it.outUrl}" alt="Ảnh sau khi xử lý">
        <span class="lbl l">Gốc</span><span class="lbl r">Mới</span>
        <input type="range" min="0" max="100" value="50" aria-label="Kéo để so sánh ảnh gốc và ảnh mới">
      </div>`
    const cmp = pv.firstElementChild
    const set = (v) => { cmp.style.setProperty('--pos', v + '%') }
    cmp.querySelector('input').addEventListener('input', (e) => set(e.target.value))
    set(50)
  } else if (result.format === 'gif') {
    pv.innerHTML = `<img src="${it.outUrl}" alt="GIF kết quả" class="out-media">`
  } else {
    pv.innerHTML = `<video src="${it.outUrl}" controls playsinline class="out-media"></video>`
  }
}

$('#start').addEventListener('click', run)
$('#again').addEventListener('click', () => { showResults = false; refresh(); $('#options').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' }) })
$('#file-more').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = '' })

async function run() {
  if (running || !items.length) return
  running = true
  showResults = true
  refresh()
  const io = imageOpts(), vo = videoOpts()
  const vids = items.filter((i) => i.kind === 'video').map((i) => processItem(i, vo)) // engine queues them
  for (const it of items.filter((i) => i.kind === 'image')) await processItem(it, io)
  await Promise.all(vids)
  running = false
  showResults = true
  refresh()
  window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' })
}

// ── Download all / reset ──────────────────────────────────────────────────────
$('#zip').addEventListener('click', async () => {
  const btn = $('#zip')
  const done = items.filter((i) => i.result)
  if (done.length === 1) return done[0].el.querySelector('.dl').click()
  btn.disabled = true
  btn.lastChild.textContent = ' Đang gói ZIP…'
  try {
    const { zipSync } = await import(FFLATE)
    const files = {}
    for (const it of items.filter((i) => i.result)) {
      let name = it.result.name, n = 1
      while (files[name]) name = it.result.name.replace(/(\.[^.]+)$/, `-${n++}$1`)
      files[name] = [new Uint8Array(await it.result.blob.arrayBuffer()), { level: 0 }]
    }
    const url = URL.createObjectURL(new Blob([zipSync(files)], { type: 'application/zip' }))
    const a = Object.assign(document.createElement('a'), { href: url, download: 'ket-qua.zip' })
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
  } catch {
    notice('Không tạo được file ZIP (cần mạng để tải thư viện nén). Bạn vẫn có thể tải từng file.')
  }
  refresh()
})

$('#reset').addEventListener('click', () => {
  if (running) return
  ;[...items].forEach(removeItem)
  showResults = false
  notice('')
  window.scrollTo({ top: 0, behavior: 'smooth' })
})

refresh()
