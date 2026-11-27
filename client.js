/**
 * Client half of dsh-image-edit.
 *
 * Takes over the composer attachment rail through the
 * conversation.input.attachments slot (lowest priority renders) and keeps the
 * shipped rail behavior — thumbnails, upload progress, retry, refusal
 * tooltips, file cards, drop overlay — while turning a click on a ready
 * image thumbnail into an annotation editor instead of the plain lightbox.
 *
 * Editor tools mirror Claude Desktop's image markup: pen, line, arrow,
 * rectangle, ellipse, numbered step, redact (pixelate), text; color and
 * stroke width pickers; undo / redo / clear; Save re-encodes the flattened
 * canvas and swaps the draft attachment through the composer's own intake.
 *
 * Loaded through window.__ModuleLoader__; only shared React is required.
 */
window.__ModuleLoader__.load({
  id: 'dsh-image-edit',
  factory(require) {
    'use strict'
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    const SLOT = 'conversation.input.attachments'
    const CONFIG_URL = '/dsh-image-edit/config.json'
    const DEFAULT_CONFIG = { format: 'png' }
    const FORMATS = ['png', 'webp', 'jpeg']
    const FILE_DRAG_TOKEN_TYPE = 'application/x-dsh-file'
    const MIME = { png: 'image/png', webp: 'image/webp', jpeg: 'image/jpeg' }
    const EXT = { png: 'png', webp: 'webp', jpeg: 'jpg' }
    const PALETTE = ['#FF3B30', '#FF9500', '#FFCC00', '#34C759', '#007AFF', '#AF52DE', '#1F2328', '#FFFFFF']
    const WIDTH_FACTORS = [2, 4, 7]
    const FONT_SIZES_CSS = [14, 18, 24, 32]
    const SHAPE_TOOLS = ['line', 'arrow', 'rect', 'ellipse', 'step', 'redact']
    const MAX_HISTORY = 100
    let measureCtx = null
    function measureTextWidth(text, px) {
      if (measureCtx === null) measureCtx = document.createElement('canvas').getContext('2d')
      measureCtx.font = '600 ' + Math.round(px) + 'px -apple-system, "Segoe UI", system-ui, sans-serif'
      return measureCtx.measureText(text).width
    }

    const STRINGS = {
      zh: {
        editImage: '编辑图片', pen: '画笔', shape: '形状', text: '文字', color: '颜色', width: '粗细',
        undo: '撤销', redo: '重做', clear: '清空标注', save: '保存', close: '关闭',
        line: '直线', arrow: '箭头', rect: '矩形', ellipse: '椭圆', step: '序号', redact: '马赛克',
        saving: '保存中…', loadFailed: '图片加载失败',
        fontSize: '字号', fsSmall: '小', fsMedium: '中', fsLarge: '大', fsXLarge: '特大',
        thin: '细', medium: '中', thick: '粗', textPlaceholder: '输入文字，Enter 完成',
      },
      en: {
        editImage: 'Edit image', pen: 'Pen', shape: 'Shape', text: 'Text', color: 'Color', width: 'Stroke width',
        undo: 'Undo', redo: 'Redo', clear: 'Clear annotations', save: 'Save', close: 'Close',
        line: 'Line', arrow: 'Arrow', rect: 'Rectangle', ellipse: 'Ellipse', step: 'Step', redact: 'Redact',
        saving: 'Saving…', loadFailed: 'Image failed to load',
        fontSize: 'Font size', fsSmall: 'Small', fsMedium: 'Medium', fsLarge: 'Large', fsXLarge: 'X-Large',
        thin: 'Thin', medium: 'Medium', thick: 'Thick', textPlaceholder: 'Type text, Enter to finish',
      },
    }

    /* ---------- pure helpers (unit-tested through apply.__test) ---------- */

    function normalizeConfig(raw) {
      const format = raw && typeof raw.format === 'string' && FORMATS.indexOf(raw.format) !== -1 ? raw.format : DEFAULT_CONFIG.format
      return { format }
    }

    function editedName(original, ext) {
      const clean = String(original || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim()
      const dot = clean.lastIndexOf('.')
      const base = (dot > 0 ? clean.slice(0, dot) : clean).replace(/-edited$/, '') || 'image'
      return base + '-edited.' + ext
    }

    function fileSizeText(bytes) {
      if (!Number.isFinite(bytes) || bytes < 0) return ''
      if (bytes < 1024) return bytes + ' B'
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1).replace(/\.0$/, '') + ' KB'
      return (bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '') + ' MB'
    }

    function fileExtension(name) {
      const clean = String(name || '')
      const dot = clean.lastIndexOf('.')
      return dot > 0 && dot < clean.length - 1 ? clean.slice(dot + 1) : ''
    }

    /** History reducer: present is the committed annotation list. */
    function historyReducer(state, action) {
      switch (action.type) {
        case 'commit': {
          const past = state.past.length >= MAX_HISTORY ? state.past.slice(state.past.length - MAX_HISTORY + 1) : state.past
          return { past: past.concat([state.present]), present: action.shapes, future: [] }
        }
        case 'undo': {
          if (state.past.length === 0) return state
          const previous = state.past[state.past.length - 1]
          return { past: state.past.slice(0, -1), present: previous, future: [state.present].concat(state.future) }
        }
        case 'redo': {
          if (state.future.length === 0) return state
          const next = state.future[0]
          return { past: state.past.concat([state.present]), present: next, future: state.future.slice(1) }
        }
        default: return state
      }
    }

    /** Clamp a drag region to the image bounds; returns null when empty. */
    function clampRegion(a, b, width, height) {
      const x = Math.max(0, Math.min(a.x, b.x))
      const y = Math.max(0, Math.min(a.y, b.y))
      const right = Math.min(width, Math.max(a.x, b.x))
      const bottom = Math.min(height, Math.max(a.y, b.y))
      const w = right - x
      const hh = bottom - y
      if (w < 1 || hh < 1) return null
      return { x, y, w, h: hh }
    }

    function countSteps(shapes) {
      let n = 0
      for (const s of shapes) if (s.kind === 'step') n += 1
      return n
    }

    function unitFor(width, height) {
      return Math.max(2, Math.min(width, height) / 300)
    }

    /* ---------- drawing ---------- */

    function drawShape(ctx, shape, unit, stepNumber, baseImage, preview) {
      ctx.save()
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.strokeStyle = shape.color
      ctx.fillStyle = shape.color
      ctx.lineWidth = shape.w
      switch (shape.kind) {
        case 'pen': {
          const pts = shape.points
          if (pts.length < 2) break
          ctx.beginPath()
          ctx.moveTo(pts[0].x, pts[0].y)
          for (let i = 1; i < pts.length - 1; i += 1) {
            const mx = (pts[i].x + pts[i + 1].x) / 2
            const my = (pts[i].y + pts[i + 1].y) / 2
            ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my)
          }
          ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y)
          ctx.stroke()
          break
        }
        case 'line': {
          ctx.beginPath()
          ctx.moveTo(shape.a.x, shape.a.y)
          ctx.lineTo(shape.b.x, shape.b.y)
          ctx.stroke()
          break
        }
        case 'arrow': {
          const dx = shape.b.x - shape.a.x
          const dy = shape.b.y - shape.a.y
          const len = Math.hypot(dx, dy)
          if (len < 1) break
          const head = Math.max(unit * 3, shape.w * 3.5)
          const ang = Math.atan2(dy, dx)
          const spread = 0.46
          const bx = shape.b.x - Math.cos(ang) * head * 0.7
          const by = shape.b.y - Math.sin(ang) * head * 0.7
          ctx.beginPath()
          ctx.moveTo(shape.a.x, shape.a.y)
          ctx.lineTo(bx, by)
          ctx.stroke()
          ctx.beginPath()
          ctx.moveTo(shape.b.x, shape.b.y)
          ctx.lineTo(shape.b.x - Math.cos(ang - spread) * head, shape.b.y - Math.sin(ang - spread) * head)
          ctx.lineTo(shape.b.x - Math.cos(ang + spread) * head, shape.b.y - Math.sin(ang + spread) * head)
          ctx.closePath()
          ctx.fill()
          break
        }
        case 'rect': {
          const r = clampRegion(shape.a, shape.b, ctx.canvas.width, ctx.canvas.height)
          if (!r) break
          const radius = Math.min(unit * 1.5, r.w / 2, r.h / 2)
          ctx.beginPath()
          if (typeof ctx.roundRect === 'function') ctx.roundRect(r.x, r.y, r.w, r.h, radius)
          else ctx.rect(r.x, r.y, r.w, r.h)
          ctx.stroke()
          break
        }
        case 'ellipse': {
          const r = clampRegion(shape.a, shape.b, ctx.canvas.width, ctx.canvas.height)
          if (!r) break
          ctx.beginPath()
          ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2)
          ctx.stroke()
          break
        }
        case 'step': {
          const radius = unit * 3.4
          ctx.beginPath()
          ctx.arc(shape.at.x, shape.at.y, radius, 0, Math.PI * 2)
          ctx.fill()
          ctx.fillStyle = '#FFFFFF'
          ctx.font = '700 ' + Math.round(radius * 1.15) + 'px -apple-system, "Segoe UI", system-ui, sans-serif'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(String(stepNumber), shape.at.x, shape.at.y + radius * 0.06)
          break
        }
        case 'redact': {
          const region = clampRegion(shape.a, shape.b, ctx.canvas.width, ctx.canvas.height)
          if (!region) break
          if (preview) {
            // While dragging, only outline the area — the pixelation lands on
            // release, and the frame is never baked into the saved image.
            // Marching ants: a dark rail under white dashes stays visible on
            // any image content.
            ctx.setLineDash([])
            ctx.lineWidth = Math.max(2, unit * 0.55)
            ctx.strokeStyle = 'rgba(0,0,0,0.7)'
            ctx.strokeRect(region.x, region.y, region.w, region.h)
            ctx.lineWidth = Math.max(1, unit * 0.3)
            ctx.strokeStyle = 'rgba(255,255,255,0.95)'
            ctx.setLineDash([unit * 2, unit * 1.6])
            ctx.strokeRect(region.x, region.y, region.w, region.h)
            ctx.setLineDash([])
            break
          }
          if (!baseImage) break
          const r = region
          const block = Math.max(6, unit * 2.5)
          const tw = Math.max(1, Math.round(r.w / block))
          const th = Math.max(1, Math.round(r.h / block))
          ctx.imageSmoothingEnabled = false
          ctx.drawImage(baseImage, r.x, r.y, r.w, r.h, r.x, r.y, tw, th)
          ctx.drawImage(ctx.canvas, r.x, r.y, tw, th, r.x, r.y, r.w, r.h)
          ctx.imageSmoothingEnabled = true
          break
        }
        case 'text': {
          ctx.font = '600 ' + shape.fontPx + 'px -apple-system, "Segoe UI", system-ui, sans-serif'
          ctx.textAlign = 'left'
          ctx.textBaseline = 'top'
          const lines = String(shape.text).split('\n')
          const lineHeight = shape.fontPx * 1.25
          for (let i = 0; i < lines.length; i += 1) ctx.fillText(lines[i], shape.x, shape.y + i * lineHeight)
          break
        }
      }
      ctx.restore()
    }

    /** Build one data-URI CSS cursor from an SVG and a hotspot. */
    function svgCursor(svg, hotX, hotY, fallback) {
      return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '") ' + hotX + ' ' + hotY + ', ' + (fallback || 'auto')
    }

    /** Brush preview: a dot at the exact stroke width the pen will draw. */
    function penCursorCss(color, cssWidth) {
      const d = Math.max(3, Math.min(60, Math.round(cssWidth)))
      const box = d + 4
      const c = box / 2
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + box + '" height="' + box + '">'
        + '<circle cx="' + c + '" cy="' + c + '" r="' + d / 2 + '" fill="' + color + '" stroke="rgba(255,255,255,0.95)" stroke-width="1.5"/>'
        + '<circle cx="' + c + '" cy="' + c + '" r="' + (d / 2 + 1) + '" fill="none" stroke="rgba(0,0,0,0.35)" stroke-width="0.8"/>'
        + '</svg>'
      return svgCursor(svg, c, c, 'crosshair')
    }

    function paintCanvas(canvas, baseImage, shapes, draft, unit) {
      const ctx = canvas.getContext('2d')
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      if (baseImage) ctx.drawImage(baseImage, 0, 0)
      let step = 0
      for (const s of shapes) {
        if (s.kind === 'step') step += 1
        drawShape(ctx, s, unit, step, baseImage)
      }
      if (draft) drawShape(ctx, draft, unit, draft.kind === 'step' ? step + 1 : 0, baseImage, true)
    }

    /* ---------- ui state (dark / lang) ---------- */

    function readUi() {
      const dark = document.body.hasAttribute('data-ds-dark-theme')
      const lang = String(document.documentElement.lang || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en'
      return { dark, lang }
    }

    function createUiStore() {
      let snapshot = readUi()
      const listeners = new Set()
      const emit = () => {
        const next = readUi()
        if (next.dark === snapshot.dark && next.lang === snapshot.lang) return
        snapshot = next
        for (const listener of Array.from(listeners)) listener()
      }
      const observer = new MutationObserver(emit)
      observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
      return {
        getSnapshot() { return snapshot },
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
        dispose() { observer.disconnect(); listeners.clear() },
      }
    }

    function useUi(store) {
      return React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
    }

    function loadConfig() {
      return fetch(CONFIG_URL, { cache: 'no-store' })
        .then((response) => (response.ok ? response.json() : null))
        .then((raw) => normalizeConfig(raw))
        .catch(() => DEFAULT_CONFIG)
    }

    /* ---------- icons ---------- */

    function icon(paths, size) {
      return h('svg', {
        width: size || 18, height: size || 18, viewBox: '0 0 18 18', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      }, paths)
    }
    const Icons = {
      pen: () => icon([h('path', { key: 1, d: 'M3.2 14.8l.9-3.6 7.6-7.6a1.6 1.6 0 012.3 0l.4.4a1.6 1.6 0 010 2.3l-7.6 7.6-3.6.9z' }), h('path', { key: 2, d: 'M10.6 4.7l2.7 2.7' })]),
      line: () => icon([h('path', { key: 1, d: 'M4 14L14 4' })]),
      arrow: () => icon([h('path', { key: 1, d: 'M4 14L14 4' }), h('path', { key: 2, d: 'M8.5 4H14v5.5' })]),
      rect: () => icon([h('rect', { key: 1, x: 3.5, y: 5, width: 11, height: 8, rx: 1.5 })]),
      ellipse: () => icon([h('ellipse', { key: 1, cx: 9, cy: 9, rx: 6, ry: 4.6 })]),
      step: () => icon([h('circle', { key: 1, cx: 9, cy: 9, r: 6.2 }), h('path', { key: 2, d: 'M8.2 6.8l1.3-.8v6' })]),
      redact: () => icon([h('path', { key: 1, d: 'M2.5 9s2.4-4.2 6.5-4.2S15.5 9 15.5 9s-2.4 4.2-6.5 4.2S2.5 9 2.5 9z' }), h('circle', { key: 2, cx: 9, cy: 9, r: 1.8 }), h('path', { key: 3, d: 'M3.5 14.5l11-11' })]),
      text: () => icon([h('path', { key: 1, d: 'M4 5.2V4h10v1.2' }), h('path', { key: 2, d: 'M9 4v10' }), h('path', { key: 3, d: 'M7 14h4' })]),
      undo: () => icon([h('path', { key: 1, d: 'M7 4.5L3.5 8 7 11.5' }), h('path', { key: 2, d: 'M3.5 8h7a4 4 0 010 8H8' })]),
      redo: () => icon([h('path', { key: 1, d: 'M11 4.5L14.5 8 11 11.5' }), h('path', { key: 2, d: 'M14.5 8h-7a4 4 0 000 8H10' })]),
      trash: () => icon([h('path', { key: 1, d: 'M3.5 5h11' }), h('path', { key: 2, d: 'M7.5 5V3.8h3V5' }), h('path', { key: 3, d: 'M5 5l.7 9.2h6.6L13 5' }), h('path', { key: 4, d: 'M7.6 7.5v4.5M10.4 7.5v4.5' })]),
      close: () => icon([h('path', { key: 1, d: 'M4.5 4.5l9 9M13.5 4.5l-9 9' })]),
      check: () => icon([h('path', { key: 1, d: 'M3.5 9.5l3.5 3.5 7.5-8' })], 16),
      chevronLeft: () => icon([h('path', { key: 1, d: 'M11 4.5L6.5 9l4.5 4.5' })], 16),
      chevronRight: () => icon([h('path', { key: 1, d: 'M7 4.5L11.5 9 7 13.5' })], 16),
      warning: () => icon([h('path', { key: 1, d: 'M9 2.8L16 15H2L9 2.8z' }), h('path', { key: 2, d: 'M9 7v3.4' }), h('circle', { key: 3, cx: 9, cy: 12.8, r: 0.4, fill: 'currentColor' })], 16),
      refresh: () => icon([h('path', { key: 1, d: 'M14.5 9a5.5 5.5 0 11-1.6-3.9' }), h('path', { key: 2, d: 'M14.7 2.8v2.7H12' })], 16),
      file: () => icon([h('path', { key: 1, d: 'M4.5 2.5h6L14 6v9.5h-9.5z' }), h('path', { key: 2, d: 'M10.5 2.5V6H14' })], 22),
    }

    /* ---------- ported rail pieces ---------- */

    function Rail(props) {
      const railRef = React.useRef(null)
      const countRef = React.useRef(null)
      const [edges, setEdges] = React.useState({ left: false, right: false })
      const updateEdges = React.useCallback(() => {
        const el = railRef.current
        if (el === null) return
        const left = el.scrollLeft > 1
        const right = el.scrollLeft < el.scrollWidth - el.clientWidth - 1
        setEdges(prev => prev.left === left && prev.right === right ? prev : { left, right })
      }, [])
      React.useLayoutEffect(() => {
        const grew = countRef.current !== null && props.items.length > countRef.current
        countRef.current = props.items.length
        const el = railRef.current
        if (el === null) return
        if (grew) el.scrollLeft = el.scrollWidth - el.clientWidth
        updateEdges()
      }, [props.items.length, updateEdges])
      React.useEffect(() => {
        const el = railRef.current
        if (el === null) return undefined
        let disconnect = () => {}
        if (typeof ResizeObserver !== 'undefined') {
          const observer = new ResizeObserver(updateEdges)
          observer.observe(el)
          disconnect = () => { observer.disconnect() }
        }
        const onWheel = (event) => {
          if (event.deltaY === 0) return
          const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1
          event.preventDefault()
          el.scrollBy({
            left: event.deltaX !== 0 ? event.deltaX * scale : Math.sign(event.deltaY) * Math.min(Math.abs(event.deltaY) * scale, 60),
            behavior: 'auto',
          })
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => { disconnect(); el.removeEventListener('wheel', onWheel) }
      }, [updateEdges])
      const page = (direction) => {
        const el = railRef.current
        if (el === null) return
        const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        el.scrollBy({ left: direction * Math.max(el.clientWidth - 64, 200), behavior: reduced ? 'auto' : 'smooth' })
      }
      return h('div', { className: 'dshie-railroot' },
        edges.left && h('button', { type: 'button', className: 'dshie-arrow dshie-arrowleft', 'aria-label': props.labels.scrollLeft, onClick: () => { page(-1) } }, h(Icons.chevronLeft)),
        h('div', { ref: railRef, className: 'dshie-rail', role: 'group', 'aria-label': props.labels.group, onScroll: updateEdges },
          props.items.map(item => h('div', { key: item.id, className: 'dshie-railitem' }, props.renderItem(item)))),
        edges.right && h('button', { type: 'button', className: 'dshie-arrow dshie-arrowright', 'aria-label': props.labels.scrollRight, onClick: () => { page(1) } }, h(Icons.chevronRight)))
    }

    function FileCardView(props) {
      const extension = fileExtension(props.name).toUpperCase().slice(0, 8)
      const meta = props.state === 'uploading' ? props.labels.uploading
        : props.state === 'error' ? props.labels.failed
        : [extension, fileSizeText(props.bytes)].filter(part => part !== '').join(' ')
      const retryable = props.state === 'error'
      return h('div', { className: 'dshie-card' + (retryable ? ' dshie-cardfailed' : ''), title: props.name },
        h('span', { className: 'dshie-cardicon', 'aria-hidden': true },
          props.state === 'uploading' ? h('span', { className: 'dshie-spinner' }) : h(Icons.file)),
        retryable
          ? h('button', { type: 'button', className: 'dshie-cardbody dshie-cardretry', 'aria-label': props.labels.retry, onClick: props.onRetry },
              h('span', { className: 'dshie-cardname' }, props.name),
              h('span', { className: 'dshie-cardmeta dshie-cardmetafailed' }, meta))
          : h('span', { className: 'dshie-cardbody', 'aria-label': props.labels.label },
              h('span', { className: 'dshie-cardname' }, props.name),
              h('span', { className: 'dshie-cardmeta' }, meta)),
        h('button', { type: 'button', className: 'dshie-cardremove' + (retryable ? ' dshie-cardremovefailed' : ''), 'aria-label': props.labels.remove, onClick: props.onRemove }, h(Icons.close)),
        props.state === 'uploading' && h('span', { className: 'dshie-progress', 'aria-hidden': true },
          h('span', { className: 'dshie-progressbar', style: props.progress === undefined ? undefined : { width: (Math.min(1, Math.max(0, props.progress)) * 100) + '%' } })))
    }

    function DropOverlayView(props) {
      return ReactDOM.createPortal(
        h('div', { className: 'dshie-dropmask', role: 'status' },
          h('div', { className: 'dshie-dropwrap' },
            h('svg', { width: 96, height: 72, viewBox: '0 0 96 72', fill: 'none', 'aria-hidden': true },
              h('rect', { x: 8, y: 14, width: 40, height: 40, rx: 10, transform: 'rotate(-12 8 14)', fill: props.disabled ? '#979DA6' : '#9CE5ED' }),
              h('rect', { x: 52, y: 8, width: 36, height: 44, rx: 8, transform: 'rotate(10 52 8)', fill: props.disabled ? '#979DA6' : '#679EFE' }),
              h('rect', { x: 26, y: 26, width: 44, height: 42, rx: 10, fill: props.disabled ? '#F59E0B' : '#3964FE' }),
              props.disabled
                ? h('path', { d: 'M38 38l20 20M58 38l-20 20', stroke: '#fff', strokeWidth: 3.5, strokeLinecap: 'round' })
                : h('path', { d: 'M48 56V38m0 0l-8 8m8-8l8 8', stroke: '#fff', strokeWidth: 3.5, strokeLinecap: 'round', strokeLinejoin: 'round' })),
            h('div', { className: 'dshie-droptitle' }, props.labels.title),
            !props.disabled && props.labels.desc !== undefined && h('div', { className: 'dshie-dropdesc' }, props.labels.desc))),
        document.body)
    }

    function droppedDirectories(dataTransfer, files) {
      const directories = new Set()
      let fileIndex = 0
      for (const item of dataTransfer.items) {
        if (item.kind !== 'file') continue
        const file = files[fileIndex++]
        if (typeof item.webkitGetAsEntry !== 'function') continue
        const entry = item.webkitGetAsEntry()
        if (entry && entry.isDirectory === true && file !== undefined) directories.add(file)
      }
      return directories
    }

    function installDocumentDropEvents(canAcceptDrop, onAddFiles, dragDepth, setDragActive, readFileDrag) {
      const fileTransfer = (event) => {
        const dataTransfer = event.dataTransfer
        if (dataTransfer === null || (!dataTransfer.types.includes('Files') && !dataTransfer.types.includes(FILE_DRAG_TOKEN_TYPE))) return null
        if (dataTransfer.types.includes(FILE_DRAG_TOKEN_TYPE)
          && (!(event.target instanceof Element) || event.target.closest('[data-composer-card]') === null)) return null
        return dataTransfer
      }
      const reset = () => { dragDepth.current = 0; setDragActive(false) }
      const onDragEnter = (event) => {
        const dataTransfer = fileTransfer(event)
        if (dataTransfer === null) return
        event.preventDefault()
        dragDepth.current += 1
        if (!dataTransfer.types.includes(FILE_DRAG_TOKEN_TYPE)) setDragActive(true)
      }
      const onDragOver = (event) => {
        const dataTransfer = fileTransfer(event)
        if (dataTransfer === null) return
        event.preventDefault()
        dataTransfer.dropEffect = canAcceptDrop ? 'copy' : 'none'
      }
      const onDragLeave = (event) => {
        if (fileTransfer(event) === null) return
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setDragActive(false)
        const leftViewport = event.clientX <= 0 || event.clientY <= 0 || event.clientX >= window.innerWidth || event.clientY >= window.innerHeight
        if ((event.target === document.documentElement || event.target === document.body) && leftViewport) reset()
      }
      const onDrop = (event) => {
        const dataTransfer = fileTransfer(event)
        if (dataTransfer === null) return
        event.preventDefault()
        reset()
        if (canAcceptDrop) {
          const image = dataTransfer.types.includes(FILE_DRAG_TOKEN_TYPE) ? readFileDrag(dataTransfer) : undefined
          const files = image === undefined ? Array.from(dataTransfer.files) : [image]
          if (files.length > 0) onAddFiles(files, droppedDirectories(dataTransfer, files))
        }
      }
      document.addEventListener('dragenter', onDragEnter)
      document.addEventListener('dragover', onDragOver)
      document.addEventListener('dragleave', onDragLeave)
      document.addEventListener('drop', onDrop)
      window.addEventListener('dragend', reset)
      return () => {
        document.removeEventListener('dragenter', onDragEnter)
        document.removeEventListener('dragover', onDragOver)
        document.removeEventListener('dragleave', onDragLeave)
        document.removeEventListener('drop', onDrop)
        window.removeEventListener('dragend', reset)
      }
    }

    /* ---------- editor ---------- */

    function ToolButton(props) {
      return h('button', {
        type: 'button',
        className: 'dshie-tool' + (props.active ? ' dshie-toolactive' : ''),
        title: props.label, 'aria-label': props.label, 'aria-pressed': props.active === true,
        disabled: props.disabled === true,
        onClick: props.onClick,
        'data-dshie-poptrigger': props.popTrigger || undefined,
      }, props.children)
    }

    function ImageEditor(props) {
      const attachment = props.attachment
      const t = props.t
      const ui = useUi(props.ui)
      const config = props.config
      const [status, setStatus] = React.useState('loading')
      const [hist, dispatch] = React.useReducer(historyReducer, { past: [], present: [], future: [] })
      const [draft, setDraft] = React.useState(null)
      const [tool, setTool] = React.useState('pen')
      const [shapeTool, setShapeTool] = React.useState('rect')
      const [color, setColor] = React.useState(PALETTE[0])
      const [widthIdx, setWidthIdx] = React.useState(1)
      const [fontIdx, setFontIdx] = React.useState(1)
      const [popover, setPopover] = React.useState(null)
      const [textDraft, setTextDraft] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const [scale, setScale] = React.useState(0)
      const [zoom, setZoom] = React.useState(1)
      const canvasRef = React.useRef(null)
      const baseRef = React.useRef(null)
      const stageRef = React.useRef(null)
      const overlayRef = React.useRef(null)
      const textDraftRef = React.useRef(null)
      const dragRef = React.useRef(null)
      textDraftRef.current = textDraft

      const natW = baseRef.current ? baseRef.current.naturalWidth : 0
      const natH = baseRef.current ? baseRef.current.naturalHeight : 0
      const unit = unitFor(natW || 1000, natH || 1000)
      const strokeW = unit * WIDTH_FACTORS[widthIdx]
      // Font sizes are defined on screen and stored in image pixels, so the same
      // preset looks identical regardless of the image resolution.
      const fontPx = scale > 0 ? Math.max(1, Math.round(FONT_SIZES_CSS[fontIdx] / scale)) : FONT_SIZES_CSS[fontIdx]
      const textWidth = React.useMemo(() => {
        if (textDraft === null) return 0
        return measureTextWidth(textDraft.value || t.textPlaceholder, fontPx * scale)
      }, [textDraft, fontPx, scale, t])

      /* load the base image from the browser-owned preview URL */
      React.useEffect(() => {
        let cancelled = false
        const image = new Image()
        image.onload = () => {
          if (cancelled) return
          baseRef.current = image
          setStatus('ready')
        }
        image.onerror = () => { if (!cancelled) setStatus('error') }
        image.src = attachment.previewUrl
        return () => { cancelled = true }
      }, [attachment.previewUrl])

      /* fit the image into the stage */
      React.useEffect(() => {
        if (status !== 'ready') return undefined
        const compute = () => {
          const stage = stageRef.current
          const image = baseRef.current
          if (stage === null || image === null) return
          // clientWidth/Height include the stage padding; subtract it so a
          // downscaled image can never spill into the window's top strip.
          const cs = getComputedStyle(stage)
          const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
          const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
          const availW = Math.max(80, stage.clientWidth - padX)
          const availH = Math.max(80, stage.clientHeight - padY)
          // Zoom is a PIXEL ratio: 100% means one image pixel maps to one
          // device pixel. On a Retina display that is half the CSS size, so a
          // small image is never stretched past its native resolution.
          const dpr = window.devicePixelRatio || 1
          const zoom = Math.min((availW * dpr) / image.naturalWidth, (availH * dpr) / image.naturalHeight, 1)
          setZoom(zoom)
          setScale(zoom / dpr)
        }
        compute()
        let observer
        if (typeof ResizeObserver !== 'undefined' && stageRef.current !== null) {
          observer = new ResizeObserver(compute)
          observer.observe(stageRef.current)
        }
        window.addEventListener('resize', compute)
        return () => { if (observer) observer.disconnect(); window.removeEventListener('resize', compute) }
      }, [status])

      /* repaint */
      React.useEffect(() => {
        if (status !== 'ready' || canvasRef.current === null) return
        paintCanvas(canvasRef.current, baseRef.current, hist.present, draft, unit)
      }, [status, hist.present, draft, unit, scale])

      /* focus + scroll lock + keyboard */
      React.useEffect(() => {
        const previous = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        if (overlayRef.current !== null) overlayRef.current.focus()
        const onKey = (event) => {
          const target = event.target
          const inText = target instanceof Element && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')
          if (event.key === 'Escape') {
            if (inText) return
            event.preventDefault()
            props.onClose()
            return
          }
          if (inText) return
          const mod = event.metaKey || event.ctrlKey
          if (mod && event.key.toLowerCase() === 'z') {
            event.preventDefault()
            dispatch({ type: event.shiftKey ? 'redo' : 'undo' })
          } else if (mod && event.key.toLowerCase() === 'y') {
            event.preventDefault()
            dispatch({ type: 'redo' })
          }
        }
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('keydown', onKey)
          document.body.style.overflow = previous
        }
      }, [props.onClose])

      const toImage = (event) => {
        const canvas = canvasRef.current
        const rect = canvas.getBoundingClientRect()
        return {
          x: Math.max(0, Math.min(natW, (event.clientX - rect.left) / scale)),
          y: Math.max(0, Math.min(natH, (event.clientY - rect.top) / scale)),
        }
      }

      const commitText = () => {
        const current = textDraftRef.current
        if (current === null) return
        textDraftRef.current = null
        const value = current.value.replace(/\s+$/, '')
        if (value !== '') {
          dispatch({ type: 'commit', shapes: hist.present.concat([{ kind: 'text', x: current.x, y: current.y, text: current.value, color, fontPx }]) })
        }
        setTextDraft(null)
      }
      const commitTextRef = React.useRef(commitText)
      commitTextRef.current = commitText

      const onPointerDown = (event) => {
        if (status !== 'ready' || saving) return
        if (event.button !== 0 && event.pointerType === 'mouse') return
        setPopover(null)
        const p = toImage(event)
        if (tool === 'text') {
          // Suppress the mousedown default focus action: it would focus the
          // mask after React flushes and blur the freshly mounted input.
          event.preventDefault()
          commitTextRef.current()
          setTextDraft({ x: p.x, y: p.y, value: '' })
          return
        }
        if (textDraftRef.current !== null) commitTextRef.current()
        event.currentTarget.setPointerCapture(event.pointerId)
        if (tool === 'step') {
          dispatch({ type: 'commit', shapes: hist.present.concat([{ kind: 'step', at: p, color }]) })
          return
        }
        const base = { color, w: strokeW }
        const next = tool === 'pen'
          ? Object.assign({ kind: 'pen', points: [p] }, base)
          : Object.assign({ kind: tool, a: p, b: p }, base)
        dragRef.current = next
        setDraft(next)
      }
      const onPointerMove = (event) => {
        const current = dragRef.current
        if (current === null) return
        const p = toImage(event)
        let next
        if (current.kind === 'pen') {
          const last = current.points[current.points.length - 1]
          if (Math.hypot(p.x - last.x, p.y - last.y) < 0.6) return
          next = Object.assign({}, current, { points: current.points.concat([p]) })
        } else {
          next = Object.assign({}, current, { b: p })
        }
        dragRef.current = next
        setDraft(next)
      }
      const onPointerUp = () => {
        const current = dragRef.current
        dragRef.current = null
        setDraft(null)
        if (current === null) return
        if (current.kind === 'pen') {
          if (current.points.length >= 2) dispatch({ type: 'commit', shapes: hist.present.concat([current]) })
          return
        }
        const moved = Math.hypot(current.b.x - current.a.x, current.b.y - current.a.y)
        if (moved >= 3) dispatch({ type: 'commit', shapes: hist.present.concat([current]) })
      }

      const doSave = () => {
        if (saving || hist.present.length === 0) return
        commitTextRef.current()
        setSaving(true)
        const canvas = canvasRef.current
        const finish = (format) => {
          const out = document.createElement('canvas')
          out.width = canvas.width
          out.height = canvas.height
          const octx = out.getContext('2d')
          if (format === 'jpeg') { octx.fillStyle = '#FFFFFF'; octx.fillRect(0, 0, out.width, out.height) }
          octx.drawImage(canvas, 0, 0)
          out.toBlob((blob) => {
            if (blob === null) {
              if (format !== 'png') { finish('png'); return }
              setSaving(false)
              return
            }
            const used = blob.type === MIME[format] ? format : 'png'
            const file = new File([blob], editedName(attachment.file.name, EXT[used]), { type: blob.type })
            props.onSave(file)
          }, MIME[format], 0.92)
        }
        finish(config.format)
      }

      const displayW = natW * scale
      const displayH = natH * scale
      const penCursor = React.useMemo(() => penCursorCss(color, strokeW * scale), [color, strokeW, scale])
      const canSave = hist.present.length > 0 && !saving

      return ReactDOM.createPortal(
        h('div', {
          ref: overlayRef, className: 'dshie-mask', tabIndex: -1, role: 'dialog', 'aria-modal': true,
          'aria-label': t.editImage, 'data-dshie-editor': true,
        },
          h('div', {
            ref: stageRef,
            className: 'dshie-stage',
            style: { cursor: 'default' },
            onPointerDown: (event) => {
              if (tool !== 'text' || status !== 'ready' || saving) return
              const target = event.target
              if (target instanceof Element && (target.closest('.dshie-canvas') !== null || target.closest('.dshie-textinput') !== null)) return
              event.preventDefault()
              const p = toImage(event)
              commitTextRef.current()
              setTextDraft({ x: p.x, y: p.y, value: '' })
            },
          },
            status === 'loading' && h('div', { className: 'dshie-status' }, '…'),
            status === 'error' && h('div', { className: 'dshie-status' }, t.loadFailed),
            status === 'ready' && h('div', { className: 'dshie-zoom', 'aria-label': 'zoom' }, Math.round(zoom * 100) + '%'),
            status === 'ready' && h('div', { className: 'dshie-canvaswrap', style: { width: displayW, height: displayH } },
              h('canvas', {
                ref: canvasRef, width: natW, height: natH,
                className: 'dshie-canvas',
                style: { width: displayW, height: displayH, cursor: tool === 'text' ? 'default' : tool === 'pen' ? penCursor : 'crosshair' },
                onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp,
              }),
              textDraft !== null && h('input', {
                type: 'text',
                className: 'dshie-textinput',
                style: {
                  left: textDraft.x * scale, top: textDraft.y * scale,
                  color, fontSize: fontPx * scale, lineHeight: 1,
                  width: textWidth + 2, height: fontPx * scale,
                },
                value: textDraft.value,
                placeholder: t.textPlaceholder,
                autoFocus: true,
                onChange: (event) => { setTextDraft(Object.assign({}, textDraftRef.current, { value: event.target.value })) },
                onKeyDown: (event) => {
                  event.stopPropagation()
                  if (event.key === 'Enter') { event.preventDefault(); commitTextRef.current() }
                  else if (event.key === 'Escape') { event.preventDefault(); setTextDraft(null) }
                },
                onBlur: () => { commitTextRef.current() },
              }))),
          status === 'ready' && h('div', { className: 'dshie-toolbarwrap' },
            popover !== null && h('div', { className: 'dshie-popbackdrop', onClick: () => { setPopover(null) } }),
            h('div', { className: 'dshie-toolbar' },
              h(ToolButton, { label: t.pen, active: tool === 'pen', onClick: () => { setTool('pen'); setPopover(null) } }, h(Icons.pen)),
              h('div', { className: 'dshie-popanchor' },
                h(ToolButton, {
                  label: t.shape, active: SHAPE_TOOLS.indexOf(tool) !== -1, popTrigger: 'shape',
                  onClick: () => { setTool(shapeTool); setPopover(popover === 'shape' ? null : 'shape') },
                }, h(Icons[shapeTool] || Icons.rect)),
                popover === 'shape' && h('div', { className: 'dshie-pop dshie-shapepop', role: 'menu' },
                  SHAPE_TOOLS.map(name => h('button', {
                    key: name, type: 'button', role: 'menuitem', className: 'dshie-popitem',
                    onClick: () => { setShapeTool(name); setTool(name); setPopover(null) },
                  }, h(Icons[name]), h('span', { className: 'dshie-poplabel' }, t[name]),
                    shapeTool === name && h('span', { className: 'dshie-popcheck' }, h(Icons.check)))))),
              h(ToolButton, { label: t.text, active: tool === 'text', onClick: () => { setTool('text'); setPopover(null) } }, h(Icons.text)),
              h('div', { className: 'dshie-popanchor' },
                h(ToolButton, { label: t.color, popTrigger: 'color', onClick: () => { setPopover(popover === 'color' ? null : 'color') } },
                  h('span', { className: 'dshie-colordot', style: { background: color } })),
                popover === 'color' && h('div', { className: 'dshie-pop dshie-colorpop' },
                  h('div', { className: 'dshie-swatches' }, PALETTE.map(c => h('button', {
                    key: c, type: 'button', className: 'dshie-swatch' + (c === color ? ' dshie-swatchactive' : ''),
                    style: { background: c }, 'aria-label': c,
                    onClick: () => { setColor(c); setPopover(null) },
                  }))))),
              tool !== 'text' && h('div', { className: 'dshie-popanchor' },
                h(ToolButton, { label: t.width, popTrigger: 'width', onClick: () => { setPopover(popover === 'width' ? null : 'width') } },
                  h('span', { className: 'dshie-widthsample', style: { height: [2, 4, 7][widthIdx] } })),
                popover === 'width' && h('div', { className: 'dshie-pop dshie-widthpop' },
                  WIDTH_FACTORS.map((factor, idx) => h('button', {
                    key: idx, type: 'button', className: 'dshie-popitem' + (idx === widthIdx ? ' dshie-popitemactive' : ''),
                    onClick: () => { setWidthIdx(idx); setPopover(null) },
                  }, h('span', { className: 'dshie-widthline', style: { height: [2, 4, 7][idx] } }),
                    h('span', { className: 'dshie-poplabel' }, [t.thin, t.medium, t.thick][idx]),
                    idx === widthIdx && h('span', { className: 'dshie-popcheck' }, h(Icons.check)))))),
              tool === 'text' && h('div', { className: 'dshie-popanchor' },
                h(ToolButton, { label: t.fontSize, popTrigger: 'font', onClick: () => { setPopover(popover === 'font' ? null : 'font') } },
                  h('span', { className: 'dshie-fontsample' }, 'A')),
                popover === 'font' && h('div', { className: 'dshie-pop dshie-fontpop' },
                  FONT_SIZES_CSS.map((factor, idx) => h('button', {
                    key: idx, type: 'button', className: 'dshie-popitem' + (idx === fontIdx ? ' dshie-popitemactive' : ''),
                    onClick: () => { setFontIdx(idx); setPopover(null) },
                  }, h('span', { className: 'dshie-fontglyph', style: { fontSize: [13, 16, 20, 26][idx] } }, 'A'),
                    h('span', { className: 'dshie-poplabel' }, [t.fsSmall, t.fsMedium, t.fsLarge, t.fsXLarge][idx]),
                    idx === fontIdx && h('span', { className: 'dshie-popcheck' }, h(Icons.check)))))),
              h('span', { className: 'dshie-sep' }),
              h(ToolButton, { label: t.undo, disabled: hist.past.length === 0, onClick: () => { dispatch({ type: 'undo' }) } }, h(Icons.undo)),
              h(ToolButton, { label: t.redo, disabled: hist.future.length === 0, onClick: () => { dispatch({ type: 'redo' }) } }, h(Icons.redo)),
              h(ToolButton, { label: t.clear, disabled: hist.present.length === 0, onClick: () => { dispatch({ type: 'commit', shapes: [] }) } }, h(Icons.trash)),
              h('span', { className: 'dshie-sep' }),
              h('button', { type: 'button', className: 'dshie-save', disabled: !canSave, onClick: doSave }, saving ? t.saving : t.save),
              h(ToolButton, { label: t.close, onClick: props.onClose }, h(Icons.close))))),
        document.body)
    }

    /* ---------- composer attachment rail with edit-on-click ---------- */

    function ComposerAttachmentsWithEdit(props) {
      const ui = useUi(props.ui)
      const t = props.t
      const strings = STRINGS[ui.lang]
      const [editing, setEditing] = React.useState(null)
      const [dragActive, setDragActive] = React.useState(false)
      const [pendingSwap, setPendingSwap] = React.useState(null)
      const dragDepth = React.useRef(0)
      const closeEditor = React.useCallback(() => { setEditing(null) }, [])

      /* close the editor when its attachment disappears */
      React.useEffect(() => {
        if (editing !== null && !props.attachments.some(a => a.id === editing.id)) setEditing(null)
      }, [props.attachments, editing])

      /* remove the original only after the edited replacement was admitted */
      React.useEffect(() => {
        if (pendingSwap === null) return
        if (!props.attachments.some(a => a.id === pendingSwap.oldId)) { setPendingSwap(null); return }
        const added = props.attachments.some(a => a.kind === 'image' && a.id !== pendingSwap.oldId && a.file.name === pendingSwap.name)
        if (added) {
          props.onRemoveAttachment(pendingSwap.oldId)
          setPendingSwap(null)
        }
      }, [props.attachments, pendingSwap, props.onRemoveAttachment])

      React.useEffect(() => {
        return installDocumentDropEvents(props.canAcceptDrop, props.onAddFiles, dragDepth, setDragActive, props.readFileDrag)
      }, [props.canAcceptDrop, props.onAddFiles, props.readFileDrag])

      const onSave = React.useCallback((file) => {
        const current = editing
        if (current === null) return
        props.onAddFiles([file])
        setPendingSwap({ oldId: current.id, name: file.name })
        setEditing(null)
      }, [editing, props.onAddFiles])

      const railItems = React.useMemo(() => props.attachments.map(attachment => ({ id: attachment.id, attachment })), [props.attachments])

      return h(React.Fragment, null,
        dragActive && h(DropOverlayView, {
          disabled: !props.canAcceptDrop,
          labels: props.canAcceptDrop
            ? { title: t('attachment.dropTitle'), desc: props.dropLimits === undefined ? undefined : t('attachment.dropDesc', props.dropLimits) }
            : { title: t('attachment.dropBlocked') },
        }),
        railItems.length > 0 && h('div', { className: 'dshie-railouter' },
          h(Rail, {
            items: railItems,
            labels: { group: t('attachment.pending'), scrollLeft: t('attachment.scrollLeft'), scrollRight: t('attachment.scrollRight') },
            renderItem: (item) => {
              const attachment = item.attachment
              if (attachment.kind === 'file') {
                const upload = props.uploads[attachment.id]
                return h(FileCardView, {
                  name: attachment.file.name || t('file.label'),
                  bytes: attachment.file.size,
                  state: upload === undefined || upload.status === 'uploading' ? 'uploading' : upload.status === 'ready' ? 'ready' : 'error',
                  progress: upload && upload.status === 'uploading' && upload.total !== undefined && upload.total > 0 ? upload.loaded / upload.total : undefined,
                  labels: {
                    label: t('file.pending'), remove: t('file.remove', { name: attachment.file.name }),
                    uploading: t('file.uploading'), failed: t('file.uploadFailed'), retry: t('file.retry', { name: attachment.file.name }),
                  },
                  onRemove: () => { props.onRemoveAttachment(attachment.id) },
                  onRetry: () => { props.onRetryFile(attachment.id) },
                })
              }
              const upload = props.uploads[attachment.id]
              const name = attachment.file.name || t('image.pending')
              const refusal = upload && upload.status === 'error' && upload.reason !== undefined ? props.uploadFailureText(upload.reason) : undefined
              const editable = upload === undefined || upload.status === 'ready'
              return h('div', { className: 'dshie-imageitem' },
                refusal !== undefined
                  ? h('button', { type: 'button', className: 'dshie-thumb dshie-thumbfailed dshie-thumbrefused', title: refusal, 'aria-label': refusal },
                      h('img', { src: attachment.previewUrl, alt: '' }),
                      h('span', { className: 'dshie-failureglyph', 'aria-hidden': true }, h(Icons.warning)))
                  : upload && upload.status === 'error'
                    ? h('button', { type: 'button', className: 'dshie-thumb dshie-thumbfailed', title: t('file.uploadFailed'), 'aria-label': t('file.retry', { name }), onClick: () => { props.onRetryFile(attachment.id) } },
                        h('img', { src: attachment.previewUrl, alt: '' }),
                        h('span', { className: 'dshie-failureglyph', 'aria-hidden': true }, h(Icons.refresh)))
                    : h('button', {
                        type: 'button', className: 'dshie-thumb', title: strings.editImage,
                        'aria-label': strings.editImage + ': ' + name,
                        'aria-busy': upload !== undefined && upload.status === 'uploading',
                        'data-dshie-editable': editable ? 'true' : undefined,
                        onClick: () => { if (editable) setEditing(attachment) },
                      }, h('img', { src: attachment.previewUrl, alt: name })),
                upload !== undefined && upload.status === 'uploading' && h('span', { className: 'dshie-progress dshie-imageprogress', 'aria-hidden': true },
                  h('span', { className: 'dshie-progressbar', style: upload.total === undefined || upload.total <= 0 ? undefined : { width: (Math.min(1, upload.loaded / upload.total) * 100) + '%' } })),
                h('button', { type: 'button', className: 'dshie-remove', 'aria-label': t('image.remove', { name }), onClick: () => { props.onRemoveAttachment(attachment.id) } },
                  h(Icons.close)))
            },
          })),
        editing !== null && h(ImageEditor, {
          attachment: editing, ui: props.ui, config: props.config, t: strings,
          onClose: closeEditor, onSave,
        }))
    }

    /* ---------- styles ---------- */

    const STYLES = [
      '.dshie-railouter{min-width:0;padding:2px 10px 0;margin-bottom:-6px}',
      '.dshie-railroot{position:relative;min-width:0}',
      '.dshie-rail{display:flex;align-items:stretch;gap:10px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}',
      '.dshie-rail::-webkit-scrollbar{display:none}',
      '.dshie-railitem{flex:none;height:64px}',
      '.dshie-imageitem{position:relative;width:64px;height:64px}',
      '.dshie-thumb{width:64px;height:64px;padding:0;overflow:hidden;border:0.5px solid var(--dsw-alias-border-l2-darkmode-thin,rgba(128,128,128,.3));border-radius:var(--dsw-radius-xl,12px);background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08));cursor:pointer}',
      '.dshie-thumb img{display:block;width:100%;height:100%;object-fit:cover}',
      '.dshie-thumbfailed{border-color:var(--dsw-alias-state-error-primary,#e5484d)}',
      '.dshie-thumbfailed img{opacity:.4}',
      '.dshie-thumbrefused{cursor:default}',
      '.dshie-failureglyph{position:absolute;inset:0;display:grid;place-items:center;color:var(--dsw-alias-state-error-primary,#e5484d)}',
      '.dshie-progress{position:absolute;right:8px;bottom:6px;left:8px;overflow:hidden;height:2px;border-radius:1px;background:var(--dsw-specific-file-upload-track,rgba(128,128,128,.25));pointer-events:none}',
      '.dshie-progressbar{display:block;width:35%;height:100%;border-radius:inherit;background:var(--dsw-alias-brand-primary,#3964FE);animation:dshie-progress 1.2s ease-in-out infinite alternate}',
      '.dshie-progressbar[style]{animation:none}',
      '@keyframes dshie-progress{from{transform:translateX(-70%)}to{transform:translateX(220%)}}',
      '.dshie-remove{position:absolute;top:4px;right:4px;z-index:1;display:grid;place-items:center;width:18px;height:18px;padding:0;border:none;border-radius:50%;background:var(--dsw-alias-button-contrast-fill,rgba(0,0,0,.6));color:var(--dsw-alias-label-primary-inverted,#fff);cursor:pointer;opacity:0;transition:opacity .2s ease-in-out}',
      '.dshie-remove:focus-visible{opacity:1}',
      '@media (hover:hover){.dshie-imageitem:hover .dshie-remove{opacity:1}.dshie-card:hover .dshie-cardremove{opacity:1}}',
      '@media (hover:none),(pointer:coarse){.dshie-remove{opacity:1}.dshie-cardremove{opacity:1}}',
      '.dshie-arrow{position:absolute;top:50%;z-index:2;display:grid;place-items:center;width:24px;height:24px;padding:0;border:0;border-radius:999px;background:var(--dsw-specific-input-major,#fff);color:var(--dsw-alias-label-secondary,#8a8f98);box-shadow:var(--dsw-elevation-panel,0 2px 8px rgba(0,0,0,.15));cursor:pointer;transform:translateY(-50%)}',
      '.dshie-arrowleft{left:4px}.dshie-arrowright{right:4px}',
      '.dshie-card{position:relative;display:inline-flex;align-items:center;gap:10px;width:240px;height:64px;padding:0 12px;border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.28));border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-specific-input-major,transparent);box-sizing:border-box;text-align:left}',
      '.dshie-cardfailed{border-color:var(--dsw-alias-state-error-primary,#e5484d)}',
      '.dshie-cardicon{display:inline-flex;flex:none;align-items:center;justify-content:center;width:28px;height:28px;color:var(--dsw-alias-label-secondary,#8a8f98)}',
      '.dshie-spinner{width:20px;height:20px;border:2px solid currentColor;border-top-color:transparent;border-radius:50%;animation:dshie-spin .8s linear infinite}',
      '@keyframes dshie-spin{to{transform:rotate(360deg)}}',
      '.dshie-cardbody{display:flex;flex:1;flex-direction:column;min-width:0;padding:8px 0}',
      '.dshie-cardretry{padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}',
      '.dshie-cardname{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--dsw-alias-label-primary,#1f2328);font-size:14px;font-weight:500;line-height:22px}',
      '.dshie-cardmeta{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--dsw-alias-label-tertiary,#a0a4ab);font-size:12px;line-height:15px}',
      '.dshie-cardmetafailed{color:var(--dsw-alias-state-error-primary,#e5484d)}',
      '.dshie-cardremove{position:absolute;top:6px;right:6px;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:none;border-radius:50%;background:var(--dsw-alias-button-contrast-fill,rgba(0,0,0,.6));color:var(--dsw-alias-label-primary-inverted,#fff);opacity:0;cursor:pointer;transition:opacity .2s ease-in-out}',
      '.dshie-cardremovefailed{background:var(--dsw-alias-state-error-primary,#e5484d);opacity:1}',
      '.dshie-card .dshie-progress{right:12px;bottom:5px;left:12px}',
      '.dshie-dropmask{position:fixed;inset:0;z-index:2147482900;display:flex;align-items:center;justify-content:center;pointer-events:none;background-color:var(--dsw-alias-bg-mask-drop,rgba(255,255,255,.7));backdrop-filter:blur(10px);animation:dshie-fade .16s ease-out}',
      '.dshie-dropwrap{display:flex;flex-direction:column;align-items:center;margin-top:-3%;padding:0 40px;color:var(--dsw-alias-label-primary,#1f2328);text-align:center}',
      '.dshie-droptitle{margin-top:16px;font-size:20px;line-height:28px}',
      '.dshie-dropdesc{margin-top:16px;font-size:14px;color:var(--dsw-alias-label-tertiary,#a0a4ab);white-space:pre-wrap}',
      '@keyframes dshie-fade{from{opacity:0}to{opacity:1}}',
      /* editor */
      '.dshie-mask{position:fixed;inset:0;z-index:2147483000;display:flex;flex-direction:column;background:rgba(0,0,0,.86);animation:dshie-fade .16s ease-out;outline:none;overscroll-behavior:contain}',
      '.dshie-stage{position:relative;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:hidden;padding:var(--dsh-frame-overlay-top,24px) 24px 96px}',
      '.dshie-status{color:#e8edf3;font-size:14px}',
      '.dshie-zoom{position:absolute;top:calc(var(--dsh-frame-overlay-top,24px) + 8px);left:20px;z-index:2;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,.12);color:#e8edf3;font-size:12px;font-variant-numeric:tabular-nums;pointer-events:none}',
      '.dshie-canvaswrap{position:relative;box-shadow:0 12px 48px rgba(0,0,0,.5)}',
      '.dshie-canvas{display:block;touch-action:none;user-select:none;-webkit-user-select:none}',
      '.dshie-textinput{position:absolute;z-index:2;background:transparent;border:0;padding:0;outline:1px dashed currentColor;outline-offset:2px;border-radius:2px;font-family:-apple-system,"Segoe UI",system-ui,sans-serif;font-weight:600;line-height:1;box-sizing:content-box;white-space:nowrap}',
      '.dshie-textinput::placeholder{color:currentColor;opacity:.5}',
      '.dshie-toolbarwrap{position:absolute;bottom:22px;left:50%;transform:translateX(-50%);z-index:3}',
      '.dshie-popbackdrop{position:fixed;inset:0;z-index:1}',
      '.dshie-toolbar{position:relative;z-index:2;display:flex;align-items:center;gap:2px;padding:5px 6px;border-radius:999px;background:rgba(255,255,255,.95);color:#1f2328;box-shadow:0 10px 36px rgba(0,0,0,.35);backdrop-filter:blur(10px)}',
      'body[data-ds-dark-theme] .dshie-toolbar{background:rgba(28,32,38,.94);color:#e8edf3}',
      '.dshie-tool{display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:9px;background:transparent;color:inherit;cursor:pointer}',
      '.dshie-tool:hover{background:rgba(0,0,0,.07)}',
      'body[data-ds-dark-theme] .dshie-tool:hover{background:rgba(255,255,255,.12)}',
      '.dshie-tool:disabled{opacity:.32;cursor:default}',
      '.dshie-tool:disabled:hover{background:transparent}',
      '.dshie-toolactive{background:#3964FE;color:#fff}',
      '.dshie-toolactive:hover{background:#3964FE}',
      'body[data-ds-dark-theme] .dshie-toolactive:hover{background:#3964FE}',
      '.dshie-colordot{display:block;width:18px;height:18px;border-radius:50%;border:1.5px solid rgba(128,128,128,.35)}',
      '.dshie-widthsample{display:block;width:18px;border-radius:2px;background:currentColor}',
      '.dshie-sep{width:1px;height:20px;margin:0 4px;background:rgba(128,128,128,.3)}',
      '.dshie-save{height:32px;padding:0 14px;border:0;border-radius:9px;background:transparent;color:inherit;font:inherit;font-size:14px;font-weight:600;cursor:pointer}',
      '.dshie-save:hover{background:rgba(0,0,0,.07)}',
      'body[data-ds-dark-theme] .dshie-save:hover{background:rgba(255,255,255,.12)}',
      '.dshie-save:disabled{opacity:.35;cursor:default}',
      '.dshie-save:disabled:hover{background:transparent}',
      '.dshie-popanchor{position:relative}',
      '.dshie-pop{position:absolute;bottom:calc(100% + 12px);left:50%;transform:translateX(-50%);z-index:3;max-height:calc(100vh - var(--dsh-frame-overlay-top,0px) - 120px);overflow-y:auto;background:#fff;color:#1f2328;border-radius:14px;box-shadow:0 10px 36px rgba(0,0,0,.3);padding:6px;animation:dshie-fade .12s ease-out}',
      'body[data-ds-dark-theme] .dshie-pop{background:#23272e;color:#e8edf3}',
      '.dshie-shapepop{min-width:0;max-width:none}',
      '.dshie-shapepop .dshie-popitem svg{width:15px;height:15px}',
      '.dshie-popitem{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:13px;cursor:pointer;text-align:left}',
      '.dshie-popitem:hover{background:rgba(0,0,0,.06)}',
      'body[data-ds-dark-theme] .dshie-popitem:hover{background:rgba(255,255,255,.1)}',
      '.dshie-poplabel{flex:1;white-space:nowrap}',
      '.dshie-popcheck{display:inline-flex;color:var(--dsw-alias-brand-primary,#3964FE);margin-left:8px}',
      '.dshie-colorpop{padding:10px}',
      '.dshie-swatches{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}',
      '.dshie-swatch{width:26px;height:26px;border-radius:50%;border:1.5px solid rgba(128,128,128,.35);cursor:pointer;padding:0}',
      '.dshie-swatchactive{outline:2px solid var(--dsw-alias-brand-primary,#3964FE);outline-offset:2px}',
      '.dshie-widthpop{min-width:150px}',
      '.dshie-fontpop{min-width:150px}',
      '.dshie-fontsample{display:inline-flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;line-height:1}',
      '.dshie-fontglyph{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;font-weight:700;line-height:1}',
      '.dshie-widthline{display:block;width:56px;border-radius:2px;background:currentColor}',
      '@media (max-width:720px){.dshie-stage{padding:12px 8px 88px}.dshie-toolbarwrap{bottom:12px}}',
      '@media (prefers-reduced-motion:reduce){.dshie-mask,.dshie-pop,.dshie-dropmask{animation:none}.dshie-remove,.dshie-cardremove{transition:none}.dshie-progressbar{animation:none}}',
    ].join('\n')

    function mountStyles() {
      const style = document.createElement('style')
      style.setAttribute('data-plugin', 'dsh-image-edit')
      style.textContent = STYLES
      document.head.appendChild(style)
      return () => { style.remove() }
    }

    /* ---------- plugin ---------- */

    function apply(ctx) {
      const ui = createUiStore()
      ctx.effect(() => () => { ui.dispose() }, 'dsh-image-edit: ui observer')
      ctx.effect(() => mountStyles(), 'dsh-image-edit: styles')
      const configPromise = loadConfig()
      function AttachmentSeat(props) {
        const [config, setConfig] = React.useState(DEFAULT_CONFIG)
        React.useEffect(() => {
          let cancelled = false
          configPromise.then((value) => { if (!cancelled) setConfig(value) })
          return () => { cancelled = true }
        }, [])
        return h(ComposerAttachmentsWithEdit, Object.assign({}, props, { ui, config }))
      }
      ctx.slots.inject(SLOT, () => ctx.slots.register({
        name: SLOT,
        priority: -100,
        inject: () => ({ readFileDrag: ctx.fileDrag.read }),
        locale: 'conversation',
      }, AttachmentSeat))
    }

    apply.__test = {
      STRINGS, normalizeConfig, editedName, fileSizeText, fileExtension,
      historyReducer, clampRegion, countSteps, unitFor, penCursorCss,
    }

    return { name: 'dsh-image-edit', inject: ['slots', 'fileDrag'], apply }
  },
})
