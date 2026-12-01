// The chop editor: a slice-by-step grid for one chop pattern.

import {$, $$, esc, icon, sizeCanvas, drawWave, drag} from './ui.js';
import {STEPS, cleanStep, blankSteps} from './chopmath.js';
import {beatSeconds} from './engine.js';

const KEYS = 'qwertyuiasdfghjk';
const LABEL_TEXT = {kick: 'Kick', snare: 'Snare', hat: 'Hat', ghost: 'Ghost'};
const ROLLS = [1, 2, 3, 4, 6, 8];

export function createChopEditor(app) {
  let selectedStep = null;
  let activeSlice = 0;
  let root = null, current = null;

  const pattern = () => current && app.project.patterns[current.ref];

  function sources() {
    return app.library.filter(asset => asset.role === 'breaks' || ['imported', 'generated', 'starter'].includes(asset.kind) || asset.role === 'take');
  }

  function defaultLength(p) {return p.count <= 8 ? 4 : p.count <= 16 ? 2 : 1;}

  function render(container, clip) {
    const previous = root && current && current.ref === clip.ref ? root.querySelector('.chop-grid')?.scrollTop : null;
    current = clip;
    root = container;
    const p = pattern();
    if (!p) return;
    if (selectedStep != null && !p.steps[selectedStep]) selectedStep = null;
    activeSlice = Math.min(activeSlice, p.count - 1);
    const bpm = app.engine.sourceBpm(app.project, p.source);
    const list = sources();
    const options = list.map(asset => `<option value="${esc(asset.id)}"${asset.id === p.source ? ' selected' : ''}>${esc(asset.name)}</option>`).join('');
    const buffer = app.engine.buffers.get(p.source);
    const regionSeconds = beatSeconds(p.bars * 4, bpm);
    const regionIndex = Math.round(p.start / regionSeconds);
    const regionCount = buffer ? Math.max(1, Math.floor((buffer.duration + 0.01) / regionSeconds)) : 1;
    container.innerHTML = `<div class="chops" style="--chop-head:120px">
      <div class="toolbar">
        <label>Break <select data-act="source">${options}</select></label>
        <div class="group"><button type="button" class="ghost-icon" data-act="prev" aria-label="Earlier bars" ${p.start <= 0.001 ? 'disabled' : ''}>◀</button>
          <span class="quiet">Bars ${regionIndex * p.bars + 1}–${regionIndex * p.bars + p.bars}${buffer ? ' of ' + Math.round(buffer.duration / beatSeconds(4, bpm)) : ''}</span>
          <button type="button" class="ghost-icon" data-act="next" aria-label="Later bars" ${regionIndex >= regionCount - 1 ? 'disabled' : ''}>▶</button></div>
        <div class="group"><span class="quiet">Slices</span><div class="seg">${[8, 16, 32].map(n => `<button type="button" data-count="${n}" aria-pressed="${p.count === n}">${n}</button>`).join('')}</div></div>
        <label title="The tempo the break was played at">Break tempo <input type="number" data-act="bpm" min="40" max="320" step="0.5" value="${+bpm.toFixed(2)}"></label>
        <div class="group" title="Pitch the whole break so its kick and snare sit in the key"><span class="quiet">Tune</span><button type="button" class="ghost-icon" data-tune="-1" aria-label="Tune down">−</button><strong style="min-width:26px;text-align:center">${p.tune > 0 ? '+' : ''}${p.tune || 0}</strong><button type="button" class="ghost-icon" data-tune="1" aria-label="Tune up">+</button></div>
        <button type="button" class="chip" data-act="snap" aria-pressed="${p.snap !== false}" title="Start each slice exactly on its drum hit">Lock slices to hits</button>
      </div>
      <div class="chop-main">
        <div class="chop-left">
          <div class="chop-wave">
            <div class="source-strip" title="Click to hear a slice"><canvas></canvas></div>
            <div class="overview" title="Click to choose which bars to chop"><canvas></canvas><span class="window"></span></div>
          </div>
          <div class="chop-grid" style="--slice-row:${p.count > 16 ? 10 : p.count > 8 ? 14 : 22}px">
            <span></span><div class="step-head">${Array.from({length: STEPS}, (_, i) => `<span data-head="${i}">${i % 4 === 0 ? (i < 16 ? '1.' : '2.') + (i % 16 / 4 + 1) : ''}</span>`).join('')}</div>
            ${rowsHtml(p)}
          </div>
        </div>
        <aside class="chop-side">
          <div class="side-title">Moves</div>
          <div class="moves">
            <button type="button" class="secondary" data-move="original" title="Every slice in its original place">Original</button>
            <button type="button" class="secondary" data-move="shuffle" title="Swap hits for others of the same kind">${icon('dice')}Shuffle</button>
            <button type="button" class="secondary" data-move="roll" title="A rising snare roll over the last beat">Snare roll</button>
            <button type="button" class="secondary" data-move="stutter" title="Stutter the last half bar">Stutter</button>
            <button type="button" class="secondary" data-move="half" title="Stretch the first bar over two">Half-time</button>
            <button type="button" class="secondary" data-move="clear">Clear</button>
          </div>
          <div class="step-inspector">${inspectorHtml(p)}</div>
        </aside>
      </div>
    </div>`;
    drawStrip(p);
    bind(container);
    if (previous) container.querySelector('.chop-grid').scrollTop = previous;
  }

  function rowsHtml(p) {
    const slices = app.engine.slices(app.project, p);
    let html = '';
    for (let slice = 0; slice < p.count; slice++) {
      const label = slices?.labels[slice] || '';
      const cells = [];
      for (let step = 0; step < STEPS; step++) {
        const hit = p.steps[step];
        let inner = '';
        if (hit && hit.slice === slice) {
          const next = nextHit(p, step);
          const length = Math.min(hit.length, next - step);
          const roll = hit.repeats > 1 ? `<span class="roll">${'<i></i>'.repeat(Math.min(hit.repeats, 8))}</span>` : '';
          const pitch = hit.pitch ? (hit.pitch > 0 ? '+' : '') + hit.pitch : '';
          inner = `<span class="hit${step === selectedStep ? ' selected' : ''}${hit.reverse ? ' reverse' : ''}" style="width:calc(${length * 100}% - 2px);opacity:${0.45 + 0.55 * Math.min(1, hit.velocity)}">${roll}${pitch}</span>`;
        }
        cells.push(`<button type="button" class="cell" data-step="${step}" data-slice="${slice}" tabindex="-1" aria-label="Step ${step + 1}, slice ${slice + 1}${inner ? ', on' : ''}">${inner}</button>`);
      }
      html += `<button type="button" class="slice-head" data-slice="${slice}" title="Hear slice ${slice + 1}"><span class="tag tag-${label}">${LABEL_TEXT[label] || ''}</span>${String(slice + 1).padStart(2, '0')}${KEYS[slice] ? `<kbd>${KEYS[slice].toUpperCase()}</kbd>` : ''}</button>`;
      html += `<div class="step-row${slice % 2 ? ' alt' : ''}" style="--track:${app.trackColor(current)}">${cells.join('')}</div>`;
    }
    return html;
  }

  function nextHit(p, step) {
    for (let i = step + 1; i < STEPS; i++) if (p.steps[i]) return i;
    return STEPS;
  }

  function inspectorHtml(p) {
    if (selectedStep == null || !p.steps[selectedStep]) {
      return `<div class="side-title">Selected hit</div><p class="quiet">Click the grid to place a slice; click it again to remove it. Shift-click a hit for a roll, Alt-click to reverse it, right-click to delete.</p>`;
    }
    const hit = p.steps[selectedStep];
    const slices = app.engine.slices(app.project, p);
    const label = slices?.labels[hit.slice];
    const where = `${selectedStep < 16 ? 1 : 2}.${Math.floor(selectedStep % 16 / 4) + 1}.${selectedStep % 4 + 1}`;
    return `<div class="side-title">Hit at ${where} <span class="quiet">slice ${hit.slice + 1}${label ? ', ' + LABEL_TEXT[label].toLowerCase() : ''}</span></div>
      <div class="side-row"><span>Roll</span><div class="seg">${ROLLS.map(n => `<button type="button" data-roll="${n}" aria-pressed="${hit.repeats === n}">${n === 1 ? 'Off' : '×' + n}</button>`).join('')}</div></div>
      <div class="side-row"><span>Length</span><div class="seg">${[1, 2, 3, 4, 8].map(n => `<button type="button" data-length="${n}" aria-pressed="${hit.length === n}">${n}</button>`).join('')}</div></div>
      <div class="side-row"><span>Pitch</span><div class="group"><button type="button" class="ghost-icon" data-pitch="-1" aria-label="Pitch down">−</button><strong style="min-width:28px;text-align:center">${hit.pitch > 0 ? '+' : ''}${hit.pitch}</strong><button type="button" class="ghost-icon" data-pitch="1" aria-label="Pitch up">+</button></div></div>
      <div class="side-row"><span>Level</span><input type="range" data-act="velocity" min="0.1" max="1.2" step="0.05" value="${hit.velocity}"></div>
      <div class="side-row"><button type="button" class="chip" data-act="reverse" aria-pressed="${hit.reverse}">Reverse</button><button type="button" class="text-button danger" data-act="delete">${icon('trash')}Remove</button></div>`;
  }

  function drawStrip(p) {
    const buffer = app.engine.buffers.get(p.source);
    const strip = $('.source-strip', root), overview = $('.overview', root);
    if (!buffer) {
      app.engine.loadAsset(p.source).then(() => app.refresh(['editor', 'lanes'])).catch(error => app.report(error));
      return;
    }
    const slices = app.engine.slices(app.project, p);
    const start = p.start, end = p.start + slices.regionDuration;
    drawWave($('canvas', strip), buffer, '#8f97c2', start, end);
    for (let i = 0; i < p.count; i++) {
      const line = document.createElement('span');
      line.className = 'slice-line' + (Math.abs(slices.starts[i] - (p.start + i * slices.regionDuration / p.count)) > 0.0015 ? ' hit' : '');
      line.style.left = (slices.starts[i] - start) / (end - start) * 100 + '%';
      strip.append(line);
    }
    drawWave($('canvas', overview), buffer, '#5d648c');
    const win = $('.window', overview);
    win.style.left = start / buffer.duration * 100 + '%';
    win.style.width = (end - start) / buffer.duration * 100 + '%';
  }

  function flash(slice) {
    const p = pattern();
    const slices = p && app.engine.slices(app.project, p);
    const strip = root && $('.source-strip', root);
    if (!slices || !strip) return;
    const start = p.start, end = p.start + slices.regionDuration;
    const box = document.createElement('span');
    box.className = 'flash';
    box.style.left = (slices.starts[slice] - start) / (end - start) * 100 + '%';
    box.style.width = (slices.ends[slice] - slices.starts[slice]) / (end - start) * 100 + '%';
    strip.append(box);
    setTimeout(() => box.remove(), 140);
    $$('.slice-head', root).forEach(head => head.classList.toggle('playing', +head.dataset.slice === slice));
  }

  function hear(slice, extra = {}) {
    const p = pattern();
    if (!p) return;
    activeSlice = slice;
    app.engine.auditionSlice(app.project, p, slice, extra.pitch || 0, extra.reverse || false).catch(error => app.report(error));
    flash(slice);
  }

  function change(fn) {
    app.commit(project => fn(project.patterns[current.ref]), ['editor', 'lanes']);
  }

  function bind(container) {
    container.querySelector('[data-act="source"]').onchange = event => {
      const id = event.target.value;
      app.engine.loadAsset(id).then(() => {
        change(p => {p.source = id; p.start = 0;});
      }).catch(error => app.report(error));
    };
    const moveRegion = direction => {
      const p = pattern();
      const buffer = app.engine.buffers.get(p.source);
      if (!buffer) return;
      const length = beatSeconds(p.bars * 4, app.engine.sourceBpm(app.project, p.source));
      const index = Math.round(p.start / length) + direction;
      const start = Math.max(0, Math.min(buffer.duration - length * 0.5, index * length));
      change(q => {q.start = +start.toFixed(5);});
    };
    container.querySelector('[data-act="prev"]').onclick = () => moveRegion(-1);
    container.querySelector('[data-act="next"]').onclick = () => moveRegion(1);
    for (const button of $$('[data-count]', container)) button.onclick = () => {
      const count = +button.dataset.count;
      change(p => {
        const ratio = count / p.count;
        p.steps = p.steps.map(step => step && {...step, slice: Math.min(count - 1, Math.floor(step.slice * ratio))});
        p.count = count;
      });
    };
    container.querySelector('[data-act="bpm"]').onchange = event => {
      const value = Math.max(40, Math.min(320, +event.target.value || 170));
      app.commit(project => {project.assetBpms[pattern().source] = value;}, ['editor', 'lanes']);
    };
    for (const button of $$('[data-tune]', container)) button.onclick = () => {
      change(p => {p.tune = Math.max(-12, Math.min(12, (p.tune || 0) + +button.dataset.tune));});
      hear(activeSlice);
    };
    container.querySelector('[data-act="snap"]').onclick = () => change(p => {p.snap = p.snap === false;});
    for (const button of $$('[data-move]', container)) button.onclick = () => applyMove(button.dataset.move);

    const strip = $('.source-strip', container);
    strip.onclick = event => {
      const p = pattern();
      const slices = app.engine.slices(app.project, p);
      if (!slices) return;
      const box = strip.getBoundingClientRect();
      const t = p.start + (event.clientX - box.left) / box.width * slices.regionDuration;
      let slice = 0;
      for (let i = 0; i < p.count; i++) if (slices.starts[i] <= t) slice = i;
      hear(slice);
    };
    $('.overview', container).onclick = event => {
      const p = pattern();
      const buffer = app.engine.buffers.get(p.source);
      if (!buffer) return;
      const box = event.currentTarget.getBoundingClientRect();
      const beat = beatSeconds(1, app.engine.sourceBpm(app.project, p.source));
      const length = beatSeconds(p.bars * 4, app.engine.sourceBpm(app.project, p.source));
      let t = (event.clientX - box.left) / box.width * buffer.duration - length / 2;
      t = Math.max(0, Math.min(buffer.duration - length, Math.round(t / beat) * beat));
      change(q => {q.start = +Math.max(0, t).toFixed(5);});
    };

    const grid = $('.chop-grid', container);
    grid.addEventListener('click', event => {
      const head = event.target.closest('.slice-head');
      if (head) hear(+head.dataset.slice);
    });
    grid.addEventListener('contextmenu', event => {
      const cell = event.target.closest('.cell');
      if (!cell) return;
      event.preventDefault();
      const step = +cell.dataset.step, p = pattern();
      if (p.steps[step]) {change(q => {q.steps[step] = null;}); selectedStep = null;}
    });
    grid.addEventListener('pointerdown', event => {
      const cell = event.target.closest('.cell');
      if (!cell || event.button !== 0) return;
      app.focus = 'editor';
      const step = +cell.dataset.step, slice = +cell.dataset.slice;
      const p = pattern();
      const hit = p.steps[step];
      if (hit && hit.slice === slice) {
        if (event.shiftKey) {
          change(q => {const s = q.steps[step]; s.repeats = ROLLS[(ROLLS.indexOf(s.repeats) + 1) % ROLLS.length];});
          selectedStep = step; return;
        }
        if (event.altKey) {change(q => {q.steps[step].reverse = !q.steps[step].reverse;}); selectedStep = step; return;}
        if (selectedStep === step) {change(q => {q.steps[step] = null;}); selectedStep = null; return;}
        selectedStep = step;
        hear(slice, hit);
        app.refresh(['editor']);
        return;
      }
      // Place (or move) a hit here, then paint along the row while dragging.
      const snapshot = app.checkpoint();
      const base = hit ? {...hit, slice} : {slice, length: defaultLength(p), repeats: 1, reverse: false, velocity: 0.95, pitch: 0};
      const painted = new Set([step]);
      p.steps[step] = cleanStep(base);
      selectedStep = step;
      hear(slice, base);
      markCell(step, slice);
      app.commitWith(snapshot, () => {}, ['lanes']);
      const rowBox = cell.parentElement.getBoundingClientRect();
      drag(event, {
        move: (dx, dy, e) => {
          const at = Math.floor((e.clientX - rowBox.left) / rowBox.width * STEPS);
          if (at < 0 || at >= STEPS || painted.has(at)) return;
          const spacing = defaultLength(p);
          if ((at - step) % spacing !== 0) return;
          painted.add(at);
          pattern().steps[at] = cleanStep({...base, slice});
          markCell(at, slice);
          app.persistSoon();
          app.refresh(['lanes']);
        },
        end: () => app.refresh(['editor']),
      });
    });

    function markCell(step, slice) {
      for (const cellEl of $$(`.cell[data-step="${step}"]`, grid)) {
        cellEl.innerHTML = +cellEl.dataset.slice === slice ? '<span class="hit selected" style="width:calc(100% - 2px)"></span>' : '';
      }
    }

    const inspector = $('.step-inspector', container);
    inspector.addEventListener('click', event => {
      const p = pattern();
      const hit = selectedStep != null && p.steps[selectedStep];
      if (!hit) return;
      const step = selectedStep;
      const roll = event.target.closest('[data-roll]');
      if (roll) return change(q => {q.steps[step].repeats = +roll.dataset.roll;});
      const length = event.target.closest('[data-length]');
      if (length) return change(q => {q.steps[step].length = +length.dataset.length;});
      const pitch = event.target.closest('[data-pitch]');
      if (pitch) {
        change(q => {q.steps[step].pitch = Math.max(-24, Math.min(24, q.steps[step].pitch + +pitch.dataset.pitch));});
        return hear(hit.slice, pattern().steps[step]);
      }
      const act = event.target.closest('[data-act]')?.dataset.act;
      if (act === 'reverse') change(q => {q.steps[step].reverse = !q.steps[step].reverse;});
      if (act === 'delete') {change(q => {q.steps[step] = null;}); selectedStep = null;}
    });
    const velocity = inspector.querySelector('[data-act="velocity"]');
    if (velocity) velocity.onchange = () => change(q => {q.steps[selectedStep].velocity = +velocity.value;});
  }

  function labelsOf(p) {
    return app.engine.slices(app.project, p)?.labels || [];
  }

  function firstOf(p, kind, fallback) {
    const labels = labelsOf(p);
    const index = labels.indexOf(kind);
    return index >= 0 ? index : fallback;
  }

  function applyMove(move) {
    const p = pattern();
    const labels = labelsOf(p);
    const snare = firstOf(p, 'snare', Math.min(p.count - 1, Math.round(p.count / 8)));
    change(q => {
      if (move === 'original') {
        const every = STEPS / q.count;
        q.steps = Array.from({length: STEPS}, (_, i) => i % every < 1 && Number.isInteger(i / every) ? cleanStep({slice: i / every, length: Math.max(1, every), velocity: 0.95}) : null);
      }
      if (move === 'clear') q.steps = blankSteps();
      if (move === 'shuffle') {
        q.steps = q.steps.map(step => {
          if (!step) return null;
          const kind = labels[step.slice];
          const options = labels.map((label, i) => label === kind ? i : -1).filter(i => i >= 0);
          return {...step, slice: options[Math.floor(Math.random() * options.length)] ?? step.slice};
        });
      }
      if (move === 'roll') {
        for (let i = 24; i < STEPS; i++) q.steps[i] = null;
        [[24, 2, 0, 0.8], [26, 3, 1, 0.88], [28, 4, 2, 0.96], [30, 6, 3, 1.05]].forEach(([step, repeats, pitch, velocity]) => {
          q.steps[step] = cleanStep({slice: snare, length: 2, repeats, pitch, velocity});
        });
      }
      if (move === 'stutter') {
        let source = null;
        for (let i = 23; i >= 0 && !source; i--) source = q.steps[i];
        const slice = source ? source.slice : 0;
        for (let i = 24; i < STEPS; i++) q.steps[i] = null;
        q.steps[24] = cleanStep({slice, length: 2, repeats: 4});
        q.steps[26] = cleanStep({slice, length: 2, repeats: 4, pitch: 2});
        q.steps[28] = cleanStep({slice: snare, length: 2, repeats: 8, pitch: 4});
        q.steps[30] = cleanStep({slice: snare, length: 2, reverse: true, velocity: 1});
      }
      if (move === 'half') {
        const first = q.steps.slice(0, 16);
        q.steps = blankSteps();
        first.forEach((step, i) => {if (step) q.steps[i * 2] = cleanStep({...step, length: Math.min(8, step.length * 2)});});
      }
    });
    selectedStep = null;
  }

  function keydown(event) {
    const p = pattern();
    if (!p) return false;
    const key = event.key.toLowerCase();
    const slice = KEYS.indexOf(key);
    if (slice >= 0 && slice < p.count && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (!event.repeat) {
        hear(slice);
        if (app.isPlaying() && app.recording) recordHit(slice);
      }
      return true;
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedStep != null && p.steps[selectedStep]) {
      const step = selectedStep;
      change(q => {q.steps[step] = null;});
      selectedStep = null;
      return true;
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && selectedStep != null) {
      const delta = event.key === 'ArrowLeft' ? -1 : 1;
      const from = selectedStep, to = from + delta;
      if (to < 0 || to >= STEPS) return true;
      change(q => {const hit = q.steps[from]; q.steps[from] = q.steps[to]; q.steps[to] = hit;});
      selectedStep = to;
      return true;
    }
    return false;
  }

  function recordHit(slice) {
    const beat = app.recordPosition();
    const clip = current;
    if (beat == null || beat < clip.start - 0.25 || beat >= clip.start + clip.duration) return;
    const local = ((beat - clip.start + (clip.phase || 0)) % 8 + 8) % 8;
    const step = Math.round(local * 4) % STEPS;
    change(q => {q.steps[step] = cleanStep({slice, length: defaultLength(q), velocity: 0.95});});
  }

  let lastStep = -1;
  function animate(beat) {
    if (!root || !current || !root.isConnected) return;
    let step = -1;
    if (beat != null && beat >= current.start && beat < current.start + current.duration) {
      step = Math.floor((((beat - current.start + (current.phase || 0)) % 8 + 8) % 8) * 4);
    }
    if (step === lastStep) return;
    lastStep = step;
    $$('.step-head span', root).forEach((span, i) => span.classList.toggle('now', i === step));
  }

  return {render, keydown, animate};
}
