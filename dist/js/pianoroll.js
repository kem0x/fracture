// The piano roll. By default it only shows the notes of the song's key, so every note you
// draw belongs to the key, and rows that are tones of the current chord are tinted.

import {$, $$, esc, icon, sizeCanvas, drag} from './ui.js';
import {INSTRUMENTS, instrumentName} from './instruments.js';
import {noteName, scalePitches, inScale, stepInScale, chordPcs, chordName, keyName, pcName} from './theory.js';
import {uid} from './model.js';

const PLAY_KEYS = 'asdfghjkl;\'';

export function createPianoRoll(app) {
  let selected = new Set();
  let tool = 'draw', chordType = 'triad', grid = 0.25, noteLength = 0.5, fold = true;
  let keyboardBase = null;
  let root = null, current = null, rows = [], rowH = 18, ppb = 60;
  let held = new Map();
  let lastNoteClick = {id: null, time: 0};
  const scrollMemory = new Map();   // pattern id -> {top, left}, so re-renders keep your place

  const pattern = () => current && app.project.patterns[current.ref];

  function rangeFor(p) {
    const info = INSTRUMENTS[p.instrument] || INSTRUMENTS.piano;
    let low = info.low, high = info.high;
    for (const note of p.notes) {low = Math.min(low, note.pitch - 2); high = Math.max(high, note.pitch + 2);}
    return {low: Math.max(12, low), high: Math.min(115, high)};
  }

  function buildRows(p) {
    const {low, high} = rangeFor(p);
    const key = app.project.key;
    const outside = p.notes.some(note => !inScale(note.pitch, key));
    const folded = fold && !outside;
    const list = folded ? scalePitches(key, low, high) : Array.from({length: high - low + 1}, (_, i) => low + i);
    return {list: list.reverse(), folded, outside};
  }

  function render(container, clip) {
    current = clip;
    root = container;
    const p = pattern();
    if (!p) return;
    for (const id of [...selected]) if (!p.notes.some(n => n.id === id)) selected.delete(id);
    ensureIds(p);
    const built = buildRows(p);
    rows = built.list;
    rowH = built.folded ? 18 : 14;
    const beats = p.bars * 4;
    const key = app.project.key;
    const instrumentOptions = Object.entries(INSTRUMENTS).map(([id, info]) => `<option value="${id}"${id === p.instrument ? ' selected' : ''}>${esc(info.name)}</option>`).join('');
    container.innerHTML = `<div class="roll-wrap" style="display:grid;grid-template-rows:auto minmax(0,1fr);height:100%;min-height:0">
      <div class="toolbar">
        <label>Sound <select data-act="instrument">${instrumentOptions}</select></label>
        <div class="group"><span class="quiet">Length</span><div class="seg">${[1, 2, 4, 8].map(n => `<button type="button" data-bars="${n}" aria-pressed="${p.bars === n}">${n} bar${n > 1 ? 's' : ''}</button>`).join('')}</div></div>
        <label>Grid <select data-act="grid">${[[0.25, '1/16'], [0.5, '1/8'], [1, '1/4'], [1 / 3, '1/8 triplet']].map(([v, l]) => `<option value="${v}"${Math.abs(v - grid) < 1e-6 ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <button type="button" class="chip" data-act="fold" aria-pressed="${built.folded}" ${built.outside ? 'disabled title="Some notes are outside the key"' : 'title="Only show notes in ' + esc(keyName(key)) + '"'}>In key only</button>
        <div class="group"><span class="quiet">Draw</span><div class="seg"><button type="button" data-tool="draw" aria-pressed="${tool === 'draw'}">Notes</button><button type="button" data-tool="triad" aria-pressed="${tool === 'chord' && chordType === 'triad'}">Chords</button><button type="button" data-tool="seventh" aria-pressed="${tool === 'chord' && chordType === 'seventh'}">7th chords</button></div></div>
        <div class="group"><span class="quiet">Move</span>
          <button type="button" class="ghost-icon" data-shift="-1" title="Down one step of the scale" aria-label="Down one step">−</button>
          <button type="button" class="ghost-icon" data-shift="1" title="Up one step of the scale" aria-label="Up one step">+</button>
          <button type="button" class="secondary" data-octave="-1">Octave down</button>
          <button type="button" class="secondary" data-octave="1">Octave up</button></div>
        <button type="button" class="text-button" data-act="clear">Clear</button>
        ${built.outside ? `<span class="quiet">Some notes are outside ${esc(keyName(key))}. <button type="button" class="text-button" data-act="snap-key">Move them into the key</button></span>` : ''}
      </div>
      <div class="roll">
        <div class="roll-corner"></div>
        <div class="roll-top" data-part="top"></div>
        <div class="roll-keys" data-part="keys"></div>
        <div class="roll-scroll" data-part="scroll"><div class="roll-grid" data-part="grid"><canvas data-part="bg"></canvas><span class="roll-cursor" data-part="gcursor" hidden></span></div></div>
        <div class="vel-corner">Velocity</div>
        <div class="vel-lane" data-part="vel"></div>
      </div>
    </div>`;
    const scroll = $('[data-part="scroll"]', container);
    const available = Math.max(300, scroll.clientWidth || container.clientWidth - 80);
    ppb = Math.max(26, Math.floor(available / beats));
    layout(p, beats);
    bind(container);
    const remembered = scrollMemory.get(p.id);
    if (remembered && remembered.rows === rows.length) {
      scroll.scrollTop = remembered.top;
      scroll.scrollLeft = remembered.left;
    } else {
      // Start scrolled to the notes, or to the middle of the instrument's range.
      const pitches = p.notes.map(n => n.pitch);
      const target = pitches.length ? Math.max(...pitches) + 2 : (INSTRUMENTS[p.instrument] || INSTRUMENTS.piano).center + 7;
      const index = rows.findIndex(pitch => pitch <= target);
      scroll.scrollTop = Math.max(0, index * rowH - 8);
    }
    scrollMemory.set(p.id, {top: scroll.scrollTop, left: scroll.scrollLeft, rows: rows.length});
    syncScroll();
  }

  function ensureIds(p) {
    for (const note of p.notes) if (!note.id) note.id = uid();
  }

  function layout(p, beats) {
    const gridEl = $('[data-part="grid"]', root);
    const width = beats * ppb, height = rows.length * rowH;
    gridEl.style.width = width + 'px';
    gridEl.style.height = height + 'px';
    root.querySelector('.roll').style.setProperty('--track', app.trackColor(current));
    const bg = $('[data-part="bg"]', root);
    bg.style.width = width + 'px'; bg.style.height = height + 'px';
    drawBackground(p, beats);
    const keyEl = $('[data-part="keys"]', root);
    const key = app.project.key;
    keyEl.innerHTML = `<div style="position:relative;height:${height}px">` + rows.map((pitch, i) => {
      const black = [1, 3, 6, 8, 10].includes(pitch % 12);
      const isRoot = pitch % 12 === key.root;
      return `<button type="button" class="key-row${black ? ' black' : ''}${isRoot ? ' root' : ''}${inScale(pitch, key) ? '' : ' off'}" data-pitch="${pitch}" style="top:${i * rowH}px;height:${rowH}px" tabindex="-1">${noteName(pitch, key)}</button>`;
    }).join('') + '</div>';
    renderTop(p, beats);
    renderNotes(p);
  }

  function chordSpans(p, beats) {
    const spans = [];
    const offset = current.start - (current.phase || 0);
    for (let beat = 0; beat < beats; beat += 0.5) {
      const song = offset + beat;
      const chord = app.project.chords.find(c => song >= c.start && song < c.start + c.length);
      const last = spans[spans.length - 1];
      if (last && last.chord === chord) last.end = beat + 0.5;
      else spans.push({chord, start: beat, end: beat + 0.5});
    }
    return spans;
  }

  function drawBackground(p, beats) {
    const bg = $('[data-part="bg"]', root);
    const {ctx, width, height, ratio} = sizeCanvas(bg);
    const sx = width / beats, sy = height / rows.length;
    ctx.clearRect(0, 0, width, height);
    const key = app.project.key;
    rows.forEach((pitch, i) => {
      const black = [1, 3, 6, 8, 10].includes(pitch % 12);
      if (!inScale(pitch, key)) {ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.fillRect(0, i * sy, width, sy);}
      else if (black) {ctx.fillStyle = 'rgba(0,0,0,.12)'; ctx.fillRect(0, i * sy, width, sy);}
      if (pitch % 12 === key.root) {ctx.fillStyle = 'rgba(255,255,255,.035)'; ctx.fillRect(0, i * sy, width, sy);}
    });
    for (const span of chordSpans(p, beats)) {
      if (!span.chord) continue;
      const pcs = chordPcs(span.chord);
      rows.forEach((pitch, i) => {
        if (!pcs.includes(pitch % 12)) return;
        ctx.fillStyle = pitch % 12 === span.chord.root ? 'rgba(88,214,160,.16)' : 'rgba(88,214,160,.08)';
        ctx.fillRect(span.start * sx, i * sy, (span.end - span.start) * sx, sy);
      });
    }
    ctx.fillStyle = 'rgba(255,255,255,.05)';
    rows.forEach((_, i) => ctx.fillRect(0, i * sy, width, ratio * 0.5));
    for (let b = 0; b <= beats; b += grid) {
      const strong = Math.abs(b % 4) < 1e-6, beat = Math.abs(b % 1) < 1e-6;
      ctx.fillStyle = strong ? 'rgba(255,255,255,.26)' : beat ? 'rgba(255,255,255,.1)' : 'rgba(255,255,255,.035)';
      ctx.fillRect(Math.round(b * sx), 0, strong ? ratio : ratio * 0.6, height);
    }
  }

  function renderTop(p, beats) {
    const top = $('[data-part="top"]', root);
    let html = `<div style="position:relative;width:${beats * ppb}px;height:100%">`;
    for (const span of chordSpans(p, beats)) {
      if (!span.chord) continue;
      html += `<span class="chord-band" style="left:${span.start * ppb}px;width:${(span.end - span.start) * ppb}px">${esc(chordName(span.chord, app.project.key))}</span>`;
    }
    for (let b = 0; b < beats; b++) html += `<span class="beat-num" style="left:${b * ppb}px">${b % 4 === 0 ? (b / 4 + 1) : '·'}</span>`;
    html += `<span class="roll-cursor" data-part="cursor" hidden></span></div>`;
    top.innerHTML = html;
  }

  function rowOf(pitch) {
    let index = rows.indexOf(pitch);
    if (index >= 0) return index;
    // Not shown (folded); place it at the nearest row.
    let best = 0;
    rows.forEach((value, i) => {if (Math.abs(value - pitch) < Math.abs(rows[best] - pitch)) best = i;});
    return best;
  }

  function renderNotes(p) {
    const gridEl = $('[data-part="grid"]', root);
    $$('.note', gridEl).forEach(el => el.remove());
    $$('.marquee', gridEl).forEach(el => el.remove());
    const beats = p.bars * 4;
    const html = p.notes.filter(n => n.beat < beats).map(note => `<div class="note${selected.has(note.id) ? ' selected' : ''}" data-note="${esc(note.id)}" style="left:${note.beat * ppb}px;top:${rowOf(note.pitch) * rowH + 1}px;width:${Math.max(4, Math.min(note.length, beats - note.beat) * ppb - 1)}px;height:${rowH - 2}px" title="${esc(noteName(note.pitch, app.project.key))}"><span class="vel" style="width:${Math.round((note.velocity ?? 0.8) * 100)}%"></span></div>`).join('');
    gridEl.insertAdjacentHTML('beforeend', html);
    const scroll = $('[data-part="scroll"]', root);
    $$('.roll-hint', scroll).forEach(el => el.remove());
    if (!p.notes.length) scroll.insertAdjacentHTML('beforeend', `<div class="roll-hint">Click to draw a note, drag to make it longer. Green rows are notes of the chord playing at that point.</div>`);
    renderVelocity(p);
  }

  function renderVelocity(p) {
    const lane = $('[data-part="vel"]', root);
    const beats = p.bars * 4;
    lane.innerHTML = `<div style="position:relative;width:${beats * ppb}px;height:100%">` + p.notes.filter(n => n.beat < beats).map(note =>
      `<span class="vel-bar${selected.has(note.id) ? ' selected' : ''}" style="left:${note.beat * ppb}px;height:${Math.round((note.velocity ?? 0.8) / 1.2 * 100)}%"></span>`).join('') + '</div>';
    syncScroll();
  }

  function syncScroll() {
    if (!root) return;
    const scroll = $('[data-part="scroll"]', root);
    const top = $('[data-part="top"] > div', root), keys = $('[data-part="keys"] > div', root), vel = $('[data-part="vel"] > div', root);
    if (top) top.style.transform = `translateX(${-scroll.scrollLeft}px)`;
    if (vel) vel.style.transform = `translateX(${-scroll.scrollLeft}px)`;
    if (keys) keys.style.transform = `translateY(${-scroll.scrollTop}px)`;
  }

  function change(fn, parts = ['editor', 'lanes']) {
    app.commit(project => fn(project.patterns[current.ref]), parts);
  }

  function hear(pitch, velocity = 0.8) {
    const p = pattern();
    if (!p) return;
    app.engine.auditionNote(p.instrument, pitch, velocity).catch(error => app.report(error));
  }

  function pointToCell(event) {
    const gridEl = $('[data-part="grid"]', root);
    const box = gridEl.getBoundingClientRect();
    const beat = (event.clientX - box.left) / ppb;
    const row = Math.floor((event.clientY - box.top) / rowH);
    return {beat, row: Math.max(0, Math.min(rows.length - 1, row)), pitch: rows[Math.max(0, Math.min(rows.length - 1, row))]};
  }

  function chordFrom(pitch) {
    const key = app.project.key;
    const steps = chordType === 'seventh' ? [0, 2, 4, 6] : [0, 2, 4];
    return steps.map(s => stepInScale(pitch, s, key));
  }

  function bind(container) {
    const p0 = pattern();
    container.querySelector('[data-act="instrument"]').onchange = event => {
      const value = event.target.value;
      if (value === 'piano') app.engine.loadPiano().catch(error => app.report(error));
      change(p => {p.instrument = value;});
    };
    for (const button of $$('[data-bars]', container)) button.onclick = () => change(p => {p.bars = +button.dataset.bars;});
    container.querySelector('[data-act="grid"]').onchange = event => {grid = +event.target.value; noteLength = Math.max(grid, noteLength); app.refresh(['editor']);};
    container.querySelector('[data-act="fold"]').onclick = () => {fold = !fold; app.refresh(['editor']);};
    for (const button of $$('[data-tool]', container)) button.onclick = () => {
      const value = button.dataset.tool;
      tool = value === 'draw' ? 'draw' : 'chord';
      if (value !== 'draw') chordType = value;
      app.refresh(['editor']);
    };
    const targetNotes = p => selected.size ? p.notes.filter(n => selected.has(n.id)) : p.notes;
    for (const button of $$('[data-shift]', container)) button.onclick = () => change(p => {
      const key = app.project.key;
      for (const note of targetNotes(p)) note.pitch = inScale(note.pitch, key) ? stepInScale(note.pitch, +button.dataset.shift, key) : note.pitch + +button.dataset.shift;
    });
    for (const button of $$('[data-octave]', container)) button.onclick = () => change(p => {
      for (const note of targetNotes(p)) note.pitch = Math.max(12, Math.min(115, note.pitch + 12 * +button.dataset.octave));
    });
    container.querySelector('[data-act="clear"]').onclick = () => {change(p => {p.notes = [];}); selected.clear();};
    const snapKey = container.querySelector('[data-act="snap-key"]');
    if (snapKey) snapKey.onclick = () => change(p => {
      const key = app.project.key;
      for (const note of p.notes) if (!inScale(note.pitch, key)) note.pitch = stepInScale(note.pitch, 0, key);
    });

    const scroll = $('[data-part="scroll"]', container);
    scroll.addEventListener('scroll', () => {
      syncScroll();
      scrollMemory.set(p0.id, {top: scroll.scrollTop, left: scroll.scrollLeft, rows: rows.length});
    });
    $('[data-part="keys"]', container).addEventListener('click', event => {
      const row = event.target.closest('.key-row');
      if (!row) return;
      hear(+row.dataset.pitch);
      if (app.recording && app.isPlaying()) startRecord(+row.dataset.pitch, null);
    });

    const gridEl = $('[data-part="grid"]', container);
    gridEl.addEventListener('contextmenu', event => {
      event.preventDefault();
      const noteEl = event.target.closest('.note');
      if (!noteEl) return;
      const id = noteEl.dataset.note;
      selected.delete(id);
      change(p => {p.notes = p.notes.filter(n => n.id !== id);});
    });
    gridEl.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      app.focus = 'editor';
      const p = pattern();
      const beats = p.bars * 4;
      const noteEl = event.target.closest('.note');
      if (noteEl) return beginNoteDrag(event, noteEl, p, beats);
      if (event.shiftKey) return marquee(event, p);
      // Draw a note (or a chord) and stretch it while dragging.
      const {beat, pitch} = pointToCell(event);
      const start = Math.max(0, Math.min(beats - grid, Math.floor(beat / grid + 1e-6) * grid));
      const pitches = tool === 'chord' ? chordFrom(pitch) : [pitch];
      const snapshot = app.checkpoint();
      const made = pitches.map(value => ({id: uid(), pitch: value, beat: +start.toFixed(4), length: Math.min(noteLength, beats - start), velocity: 0.8}));
      p.notes.push(...made);
      selected = new Set(made.map(n => n.id));
      pitches.forEach((value, i) => setTimeout(() => hear(value), i * 18));
      app.commitWith(snapshot, () => {}, ['lanes']);
      renderNotes(p);
      const box = gridEl.getBoundingClientRect();
      drag(event, {
        move: (dx, dy, e) => {
          const endBeat = (e.clientX - box.left) / ppb;
          const length = Math.max(grid, Math.round((endBeat - start) / grid) * grid);
          for (const note of made) note.length = Math.min(length, beats - start);
          for (const note of made) {
            const el = gridEl.querySelector(`[data-note="${CSS.escape(note.id)}"]`);
            if (el) el.style.width = Math.max(4, note.length * ppb - 1) + 'px';
          }
        },
        end: () => {noteLength = made[0].length; app.persistSoon(); app.refresh(['editor', 'lanes']);},
      });
    });

    function beginNoteDrag(event, noteEl, p, beats) {
      const id = noteEl.dataset.note;
      const note = p.notes.find(n => n.id === id);
      if (!note) return;
      if (event.shiftKey) {
        if (selected.has(id)) selected.delete(id); else selected.add(id);
        renderNotes(p);
        return;
      }
      const now = performance.now();
      if (lastNoteClick.id === id && now - lastNoteClick.time < 380) {
        lastNoteClick = {id: null, time: 0};
        selected.delete(id);
        change(q => {q.notes = q.notes.filter(n => n.id !== id);});
        return;
      }
      lastNoteClick = {id, time: now};
      if (!selected.has(id)) selected = new Set([id]);
      const box = noteEl.getBoundingClientRect();
      const resize = event.clientX > box.right - 7;
      const group = p.notes.filter(n => selected.has(n.id));
      const originals = group.map(n => ({note: n, beat: n.beat, pitch: n.pitch, length: n.length, row: rowOf(n.pitch)}));
      let snapshot = null, copied = false;
      hear(note.pitch, note.velocity);
      renderNotes(p);
      drag(event, {
        cursor: resize ? 'ew-resize' : 'move',
        move: (dx, dy, e) => {
          if (!snapshot && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
          if (!snapshot) {
            snapshot = app.checkpoint();
            if (e.altKey && !resize) {
              // Alt-drag leaves copies behind.
              const copies = originals.map(o => ({...o.note, id: uid()}));
              p.notes.push(...copies);
              copied = true;
            }
          }
          if (resize) {
            const delta = Math.round(dx / ppb / grid) * grid;
            for (const o of originals) o.note.length = Math.max(grid, Math.min(beats - o.beat, o.length + delta));
          } else {
            let delta = Math.round(dx / ppb / grid) * grid;
            const minBeat = Math.min(...originals.map(o => o.beat)), maxEnd = Math.max(...originals.map(o => o.beat + o.length));
            delta = Math.max(-minBeat, Math.min(beats - grid - minBeat, delta));
            void maxEnd;
            const rowDelta = Math.round(dy / rowH);
            const changedPitch = originals[0].note.pitch;
            for (const o of originals) {
              o.note.beat = +(o.beat + delta).toFixed(4);
              const row = Math.max(0, Math.min(rows.length - 1, o.row + rowDelta));
              o.note.pitch = rowDelta ? rows[row] : o.pitch;
            }
            if (originals[0].note.pitch !== changedPitch) hear(originals[0].note.pitch, originals[0].note.velocity);
          }
          renderNotes(p);
        },
        end: () => {
          if (!snapshot) return;
          if (resize) noteLength = originals[0].note.length;
          void copied;
          app.commitWith(snapshot, () => {}, ['editor', 'lanes']);
        },
      });
    }

    function marquee(event, p) {
      const box = gridEl.getBoundingClientRect();
      const x0 = event.clientX - box.left, y0 = event.clientY - box.top;
      const rect = document.createElement('div');
      rect.className = 'marquee';
      gridEl.append(rect);
      drag(event, {
        move: (dx, dy) => {
          const left = Math.min(x0, x0 + dx), top = Math.min(y0, y0 + dy);
          Object.assign(rect.style, {left: left + 'px', top: top + 'px', width: Math.abs(dx) + 'px', height: Math.abs(dy) + 'px'});
        },
        end: (e, dx, dy) => {
          rect.remove();
          const a = Math.min(x0, x0 + dx) / ppb, b = Math.max(x0, x0 + dx) / ppb;
          const r0 = Math.floor(Math.min(y0, y0 + dy) / rowH), r1 = Math.floor(Math.max(y0, y0 + dy) / rowH);
          for (const note of p.notes) {
            const row = rowOf(note.pitch);
            if (note.beat + note.length > a && note.beat < b && row >= r0 && row <= r1) selected.add(note.id);
          }
          renderNotes(p);
        },
      });
    }

    const vel = $('[data-part="vel"]', container);
    vel.addEventListener('pointerdown', event => {
      const p = pattern();
      const box = vel.getBoundingClientRect();
      const beatAt = e => (e.clientX - box.left + scroll.scrollLeft) / ppb;
      const pick = e => {
        const beat = beatAt(e);
        const near = p.notes.filter(n => Math.abs(n.beat - beat) < 6 / ppb + 0.06 || (beat >= n.beat && beat < n.beat + Math.min(n.length, grid)));
        return near.filter(n => selected.has(n.id)).length ? near.filter(n => selected.has(n.id)) : near.slice(0, 8);
      };
      const snapshot = app.checkpoint();
      const apply = e => {
        const value = Math.max(0.08, Math.min(1.2, (1 - (e.clientY - box.top) / box.height) * 1.2));
        for (const note of pick(e)) note.velocity = +value.toFixed(2);
        renderNotes(p);
      };
      apply(event);
      drag(event, {move: (dx, dy, e) => apply(e), end: () => app.commitWith(snapshot, () => {}, ['editor', 'lanes'])});
    });
    void p0;
  }

  function keydown(event) {
    const p = pattern();
    if (!p) return false;
    const key = app.project.key;
    const lower = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && lower === 'a') {selected = new Set(p.notes.map(n => n.id)); renderNotes(p); return true;}
    if ((event.ctrlKey || event.metaKey) && lower === 'd') {
      if (!selected.size) return false;
      const group = p.notes.filter(n => selected.has(n.id));
      const start = Math.min(...group.map(n => n.beat)), end = Math.max(...group.map(n => n.beat + n.length));
      const span = Math.ceil((end - start) / grid - 1e-6) * grid;
      const beats = p.bars * 4;
      const copies = group.map(n => ({...n, id: uid(), beat: +(n.beat + span).toFixed(4)})).filter(n => n.beat < beats);
      change(q => {q.notes.push(...copies);});
      selected = new Set(copies.map(n => n.id));
      return true;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    if ((event.key === 'Delete' || event.key === 'Backspace') && selected.size) {
      const ids = new Set(selected);
      selected.clear();
      change(q => {q.notes = q.notes.filter(n => !ids.has(n.id));});
      return true;
    }
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key) && selected.size) {
      const up = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
      const right = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      const beats = p.bars * 4;
      change(q => {
        for (const note of q.notes) {
          if (!selected.has(note.id)) continue;
          if (up) note.pitch = event.shiftKey ? note.pitch + 12 * up : inScale(note.pitch, key) ? stepInScale(note.pitch, up, key) : note.pitch + up;
          if (right) note.beat = +Math.max(0, Math.min(beats - grid, note.beat + right * grid)).toFixed(4);
        }
      });
      const first = p.notes.find(n => selected.has(n.id));
      if (up && first) hear(first.pitch);
      return true;
    }
    if (lower === 'z' || lower === 'x') {
      keyboardBase = (keyboardBase ?? defaultBase(p)) + (lower === 'z' ? -12 : 12);
      app.toast(`Keyboard starts at ${noteName(keyboardBase, key)}`);
      return true;
    }
    const index = PLAY_KEYS.indexOf(lower);
    if (index >= 0) {
      if (event.repeat) return true;
      const base = keyboardBase ?? defaultBase(p);
      const pitch = stepInScale(base, index, key);
      hear(pitch);
      if (app.isPlaying() && app.recording) startRecord(pitch, lower);
      return true;
    }
    return false;
  }

  function keyup(event) {
    const lower = event.key.toLowerCase();
    const entry = held.get(lower);
    if (!entry) return false;
    held.delete(lower);
    const p = pattern();
    const now = localBeat(true);
    if (now != null && p) {
      const length = p.bars * 4;
      const heldFor = ((now - entry.from) % length + length) % length;
      const rounded = Math.max(grid, Math.round(heldFor / grid) * grid);
      entry.note.length = +Math.min(rounded, length - entry.note.beat).toFixed(4);
      app.persistSoon();
      app.refresh(['editor', 'lanes']);
    }
    return true;
  }

  function defaultBase(p) {
    const center = (INSTRUMENTS[p.instrument] || INSTRUMENTS.piano).center;
    const key = app.project.key;
    return center - ((center - key.root) % 12 + 12) % 12;
  }

  function localBeat(compensate = false) {
    const beat = compensate ? app.recordPosition() : app.position();
    if (beat == null || !current || beat < current.start - 0.25 || beat >= current.start + current.duration) return null;
    const p = pattern();
    const length = p.bars * 4;
    return ((beat - current.start + (current.phase || 0)) % length + length) % length;
  }

  // Write a note where the loop is now, rounded to the grid. Holding the key sets its length.
  function startRecord(pitch, keyName) {
    const beat = localBeat(true);
    if (beat == null) return;
    const p = pattern();
    const length = p.bars * 4;
    const start = +((Math.round(beat / grid) * grid) % length).toFixed(4);
    const note = {id: uid(), pitch, beat: start, length: Math.min(grid, length - start), velocity: 0.85};
    app.commit(project => {
      const target = project.patterns[current.ref];
      target.notes = target.notes.filter(n => !(n.pitch === pitch && Math.abs(n.beat - start) < 1e-3));
      target.notes.push(note);
    }, ['editor', 'lanes']);
    const live = pattern().notes.find(n => n.id === note.id);
    if (keyName && live) held.set(keyName, {note: live, from: beat});
  }

  function animate(beat) {
    if (!root || !current || !root.isConnected) return;
    const local = localBeat();
    for (const cursor of $$('[data-part="cursor"], [data-part="gcursor"]', root)) {
      cursor.hidden = local == null;
      if (local != null) cursor.style.left = local * ppb + 'px';
    }
  }

  return {render, keydown, keyup, animate};
}
