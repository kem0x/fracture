// Small DOM helpers shared by the editors.

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

export function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

let toastTimer;
export function toast(message, action) {
  const box = $('#toast');
  box.innerHTML = `<span>${esc(message)}</span>` + (action ? `<button type="button">${esc(action.label)}</button>` : '');
  if (action) box.querySelector('button').onclick = () => {action.run(); box.classList.remove('visible');};
  box.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('visible'), action ? 7000 : 3600);
}

// A small floating menu anchored to an element or a point.
export function popover(anchor, html, {onOpen, className = ''} = {}) {
  closePopover();
  const box = document.createElement('div');
  box.className = 'popover ' + className;
  box.innerHTML = html;
  document.body.append(box);
  const rect = anchor instanceof Element ? anchor.getBoundingClientRect() : {left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 0};
  const width = box.offsetWidth, height = box.offsetHeight;
  let left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.left));
  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
  box.style.left = left + 'px';
  box.style.top = top + 'px';
  const close = event => {
    if (event.type === 'keydown' && event.key !== 'Escape') return;
    if (event.type === 'pointerdown' && box.contains(event.target)) return;
    closePopover();
  };
  setTimeout(() => {
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', close, true);
  });
  box._close = () => {
    document.removeEventListener('pointerdown', close, true);
    document.removeEventListener('keydown', close, true);
  };
  onOpen?.(box);
  box.querySelector('input,button,select')?.focus({preventScroll: true});
  return box;
}

export function closePopover() {
  for (const box of $$('.popover')) {box._close?.(); box.remove();}
}

export function sizeCanvas(canvas) {
  const box = canvas.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(box.width * ratio)), height = Math.max(1, Math.round(box.height * ratio));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return {ctx, width, height, ratio};
}

export function drawWave(canvas, buffer, color, start = 0, end = buffer?.duration, reverse = false) {
  const {ctx, width, height, ratio} = sizeCanvas(canvas);
  ctx.clearRect(0, 0, width, height);
  if (!buffer) return;
  const data = buffer.getChannelData(0);
  const a = Math.max(0, Math.floor(start * buffer.sampleRate));
  const b = Math.min(data.length, Math.floor(end * buffer.sampleRate));
  const stride = Math.max(1, (b - a) / width);
  ctx.fillStyle = color;
  for (let x = 0; x < width; x++) {
    let high = 0;
    const px = reverse ? width - 1 - x : x;
    const from = Math.floor(a + px * stride), to = Math.min(b, Math.floor(from + stride));
    const skip = Math.max(1, Math.floor((to - from) / 24));
    for (let i = from; i < to; i += skip) high = Math.max(high, Math.abs(data[i]));
    const h = Math.max(ratio, high * height * 0.92);
    ctx.fillRect(x, (height - h) / 2, Math.max(1, ratio * 0.8), h);
  }
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob), anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export const safeName = value => String(value).replace(/[^a-z0-9_ -]/gi, '').trim().replace(/\s+/g, '-').slice(0, 70) || 'fracture';

// Pointer drag helper: calls move(dx, dy, event) and end(event) with pointer capture.
export function drag(event, {move, end, cursor}) {
  const target = event.currentTarget instanceof Element ? event.currentTarget : event.target;
  const x0 = event.clientX, y0 = event.clientY;
  try {target.setPointerCapture(event.pointerId);} catch {}
  if (cursor) document.body.style.cursor = cursor;
  const onMove = e => move?.(e.clientX - x0, e.clientY - y0, e);
  const onUp = e => {
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', onUp);
    target.removeEventListener('pointercancel', onUp);
    document.body.style.cursor = '';
    end?.(e, e.clientX - x0, e.clientY - y0);
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onUp);
  target.addEventListener('pointercancel', onUp);
}
