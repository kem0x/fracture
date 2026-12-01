// The arrangement: sections, chords, ruler, track headers and clips.

import {$, $$, esc, icon, popover, closePopover, sizeCanvas, drawWave, drag} from './ui.js';
import {chopEvents} from './chopmath.js';
import {patternBeats, usesOf, findClip, uid} from './model.js';
import {chordName, diatonicChords, keyName} from './theory.js';
import {instrumentName} from './instruments.js';

const LABEL_HEIGHT = {kick: 1, snare: 0.8, hat: 0.42, ghost: 0.3};

export function createTimeline(app) {
  const scroller = $('#scroller'), canvas = $('#canvas');
  const sectionsRow = $('#sections'), chordsRow = $('#chords'), ruler = $('#ruler');
  const heads = $('#heads'), lanes = $('#lanes'), corner = $('#corner');
  let playhead, rulerHead, loopShade, rulerLoop;

  const ppb = () => app.ui.zoom;
  const x = beat => beat * ppb();
  const beatAt = event => {
    const box = lanes.getBoundingClientRect();
    return Math.max(0, (event.clientX - box.left) / ppb());
  };
  const snapBeat = (beat, grid = app.ui.snap) => Math.round(beat / grid) * grid;
  const floorBeat = (beat, grid = app.ui.snap) => Math.floor(beat / grid) * grid;

  function render() {
    const project = app.project;
    const width = project.bars * 4 * ppb();
    canvas.style.setProperty('--timeline-width', width + 'px');
    canvas.style.setProperty('--bar-px', 4 * ppb() + 'px');
    canvas.style.setProperty('--beat-px', ppb() + 'px');
    corner.innerHTML = '<span>Sections</span><span>Chords</span><span>Bars</span>';
    renderSections();
    renderChords();
    renderRuler();
    renderHeads();
    renderLanes();
    $('#arrange-info').textContent = `${project.bars} bars at ${project.bpm} bpm, ${formatTime(project.bars * 4 * 60 / project.bpm)}`;
  }

  function renderSections() {
    const project = app.project;
    const loop = app.loop;
    sectionsRow.innerHTML = project.sections.map(section => {
      const looped = loop.on && loop.start === section.start * 4 && loop.end === (section.start + section.length) * 4;
      return `<button type="button" class="section${looped ? ' looped' : ''}" data-section="${esc(section.id)}" style="left:${x(section.start * 4) + 2}px;width:${Math.max(18, x(section.length * 4) - 4)}px" title="${esc(section.name)}: bars ${section.start + 1}–${section.start + section.length}. Click to loop, double-click to rename.">${esc(section.name)}</button>`;
    }).join('');
    const end = Math.max(0, ...project.sections.map(s => s.start + s.length));
    if (end < project.bars) sectionsRow.insertAdjacentHTML('beforeend', `<button type="button" class="section-add" style="left:${x(end * 4) + 3}px" title="Add a section" aria-label="Add a section">${icon('plus')}</button>`);
  }

  function renderChords() {
    const project = app.project;
    const cells = [];
    for (let bar = 0; bar < project.bars; bar++) {
      const chord = project.chords.find(item => item.start === bar * 4);
      const covered = !chord && project.chords.some(item => bar * 4 > item.start && bar * 4 < item.start + item.length);
      if (covered) continue;
      const length = chord ? chord.length : 4;
      cells.push(`<button type="button" class="chord-cell ${chord ? 'set' : 'empty'}" data-bar="${bar}" style="left:${x(bar * 4)}px;width:${x(length)}px" title="${chord ? chordName(chord, project.key) + ' — click to change' : 'Set a chord for bar ' + (bar + 1)}">${chord ? esc(chordName(chord, project.key)) : '+'}</button>`);
    }
    chordsRow.innerHTML = cells.join('');
  }

  function renderRuler() {
    const project = app.project;
    const every = ppb() * 4 < 22 ? 8 : ppb() * 4 < 40 ? 4 : ppb() * 4 < 70 ? 2 : 1;
    let html = '';
    for (let bar = 0; bar < project.bars; bar += every) html += `<span class="bar-number" style="left:${x(bar * 4)}px">${bar + 1}</span>`;
    html += `<div class="ruler-loop" id="ruler-loop"></div><div class="ruler-head" id="ruler-head"></div>`;
    ruler.innerHTML = html;
    rulerHead = $('#ruler-head');
    rulerLoop = $('#ruler-loop');
    positionLoop();
    positionPlayhead(app.playhead);
  }

  function trackSubtitle(track) {
    if (track.type === 'drums') return 'Chops';
    if (track.type === 'notes') {
      const kinds = new Set(track.clips.map(clip => app.project.patterns[clip.ref]?.instrument).filter(Boolean));
      if (kinds.size === 1) return instrumentName([...kinds][0]);
      if (kinds.size > 1) return 'Mixed sounds';
      return instrumentName(track.instrument);
    }
    return 'Audio';
  }

  function renderHeads() {
    const project = app.project;
    heads.innerHTML = project.tracks.map(track => `<div class="track-head${track.id === app.selectedTrack ? ' selected' : ''}" data-track="${esc(track.id)}" style="--track:${track.color}">
      <span class="track-color"></span>
      <button type="button" class="track-name" title="Double-click to rename">${esc(track.name)}</button>
      <div class="track-buttons">
        <button type="button" class="ms mute" aria-pressed="${!!track.mute}" title="Mute ${esc(track.name)}">M</button>
        <button type="button" class="ms solo" aria-pressed="${!!track.solo}" title="Solo ${esc(track.name)}">S</button>
      </div>
      <span class="track-sub">${esc(trackSubtitle(track))}</span>
    </div>`).join('');
  }

  function renderLanes() {
    const project = app.project;
    const focus = app.focusClip && findClip(project, app.focusClip)?.clip;
    const anySolo = project.tracks.some(track => track.solo);
    lanes.innerHTML = project.tracks.map(track => `<div class="lane${track.id === app.selectedTrack ? ' selected' : ''}${track.mute || (anySolo && !track.solo) ? ' muted' : ''}" data-track="${esc(track.id)}" style="--track:${track.color}">${track.clips.map(clip => clipHtml(clip, focus)).join('')}</div>`).join('')
      + '<div class="loop-shade" id="loop-shade"></div><div class="playhead" id="playhead"></div>';
    playhead = $('#playhead');
    loopShade = $('#loop-shade');
    for (const element of $$('.clip', lanes)) drawClip(element);
    positionLoop();
    positionPlayhead(app.playhead);
  }

  function clipHtml(clip, focus) {
    const pattern = app.project.patterns[clip.ref];
    const name = pattern ? pattern.name : app.assetName(clip.asset);
    const linked = pattern && focus && focus.ref === clip.ref && usesOf(app.project, clip.ref) > 1;
    const selected = app.selection.has(clip.id);
    let marks = '';
    if (pattern) {
      const length = patternBeats(pattern);
      for (let at = clip.start - (clip.phase || 0) + length; at < clip.start + clip.duration - 0.01; at += length) {
        if (at > clip.start + 0.01) marks += `<span class="loop-mark" style="left:${x(at - clip.start)}px"></span>`;
      }
    }
    const shared = pattern && usesOf(app.project, clip.ref) > 1;
    return `<div class="clip${selected ? ' selected' : ''}${linked && !selected ? ' linked' : ''}" data-clip="${esc(clip.id)}" style="left:${x(clip.start)}px;width:${Math.max(6, x(clip.duration) - 1)}px" title="${esc(name)}">
      <span class="clip-label">${shared ? icon('link') : ''}${clip.reverse ? '↶ ' : ''}${esc(name)}</span><canvas></canvas>${marks}<span class="trim left"></span><span class="trim right"></span></div>`;
  }

  function drawClip(element) {
    const project = app.project;
    const found = findClip(project, element.dataset.clip);
    if (!found) return;
    const {clip, track} = found;
    const canvasEl = element.querySelector('canvas');
    const selected = app.selection.has(clip.id);
    const ink = selected ? 'rgba(21,23,42,.78)' : track.color;
    if (clip.asset) {
      const buffer = app.engine.buffers.get(clip.asset);
      if (!buffer) return;
      drawWave(canvasEl, buffer, ink, clip.offset, clip.offset + clip.sourceDuration, clip.reverse);
      return;
    }
    const pattern = project.patterns[clip.ref];
    const {ctx, width, height, ratio} = sizeCanvas(canvasEl);
    ctx.clearRect(0, 0, width, height);
    const length = patternBeats(pattern);
    const scale = width / clip.duration;
    const origin = -(clip.phase || 0);
    if (pattern.type === 'chops') {
      const slices = app.engine.slices(project, pattern);
      const events = chopEvents(pattern.steps, pattern.count);
      ctx.fillStyle = ink;
      for (let base = origin; base < clip.duration; base += length) {
        for (const event of events) {
          const at = base + event.beat;
          if (at < 0 || at >= clip.duration) continue;
          const label = slices?.labels[event.slice] || 'snare';
          const h = Math.max(2 * ratio, height * (LABEL_HEIGHT[label] ?? 0.6) * Math.min(1, event.velocity));
          const w = Math.max(ratio, Math.min(3 * ratio, event.beats * scale * 0.7));
          ctx.globalAlpha = event.reverse ? 0.5 : 1;
          ctx.fillRect(at * scale, height - h, w, h);
        }
      }
      ctx.globalAlpha = 1;
    } else {
      const notes = pattern.notes;
      if (!notes.length) return;
      let low = Math.min(...notes.map(n => n.pitch)), high = Math.max(...notes.map(n => n.pitch));
      if (high - low < 12) {const pad = (12 - (high - low)) / 2; low -= pad; high += pad;}
      const row = height / (high - low + 1);
      ctx.fillStyle = ink;
      for (let base = origin; base < clip.duration; base += length) {
        for (const note of notes) {
          const at = base + note.beat;
          if (at + note.length <= 0 || at >= clip.duration) continue;
          const y = (high - note.pitch) * row;
          ctx.fillRect(Math.max(0, at * scale), y, Math.max(ratio * 1.5, note.length * scale - ratio), Math.max(ratio * 1.5, row - ratio * 0.5));
        }
      }
    }
  }

  function positionPlayhead(beat) {
    if (playhead) playhead.style.left = x(beat) + 'px';
    if (rulerHead) rulerHead.style.left = x(beat) + 'px';
  }

  function positionLoop() {
    const loop = app.loop;
    if (rulerLoop) {
      rulerLoop.style.left = x(loop.start) + 'px';
      rulerLoop.style.width = x(loop.end - loop.start) + 'px';
      rulerLoop.classList.toggle('off', !loop.on);
    }
    if (loopShade) {
      loopShade.hidden = !loop.on;
      loopShade.style.left = x(loop.start) + 'px';
      loopShade.style.width = x(loop.end - loop.start) + 'px';
    }
  }

  function follow(beat) {
    const px = x(beat) + parseFloat(getComputedStyle(canvas).getPropertyValue('--heads') || 200);
    const left = scroller.scrollLeft, view = scroller.clientWidth;
    const headWidth = heads.offsetWidth;
    if (px > left + view - 60 || px < left + headWidth) scroller.scrollLeft = Math.max(0, px - headWidth - 80);
  }

  // ---- interactions -----------------------------------------------------------------

  ruler.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    app.focus = 'timeline';
    const start = beatAt(event);
    let moved = false;
    drag(event, {
      move: dx => {
        if (Math.abs(dx) < 4 && !moved) return;
        moved = true;
        const now = beatAt({clientX: event.clientX + dx});
        const grid = Math.max(1, app.ui.snap);
        const a = Math.max(0, Math.floor(Math.min(start, now) / grid) * grid);
        const b = Math.min(app.project.bars * 4, Math.ceil(Math.max(start, now) / grid) * grid);
        if (b - a >= grid) {app.loop = {start: a, end: b, on: true}; positionLoop(); renderSections(); app.refreshLoop(false);}
      },
      end: () => {
        if (moved) {app.refreshLoop(true); return;}
        app.seek(Math.min(app.project.bars * 4, floorBeat(start, Math.min(1, app.ui.snap))));
      },
    });
  });

  sectionsRow.addEventListener('click', event => {
    if (event.target.closest('.section-add')) {app.addSection(); return;}
    const button = event.target.closest('.section');
    if (!button || event.detail > 1) return;
    const section = app.project.sections.find(item => item.id === button.dataset.section);
    if (!section) return;
    const start = section.start * 4, end = (section.start + section.length) * 4;
    const already = app.loop.on && app.loop.start === start && app.loop.end === end;
    app.loop = already ? {...app.loop, on: false} : {start, end, on: true};
    renderSections(); positionLoop();
    app.refreshLoop(true);
    if (!already && !app.isPlaying()) app.seek(start);
  });
  sectionsRow.addEventListener('dblclick', event => {
    const button = event.target.closest('.section');
    if (button) app.renameSection(button.dataset.section, button);
  });
  sectionsRow.addEventListener('contextmenu', event => {
    const button = event.target.closest('.section');
    if (!button) return;
    event.preventDefault();
    app.sectionMenu(button.dataset.section, {x: event.clientX, y: event.clientY});
  });

  chordsRow.addEventListener('click', event => {
    const cell = event.target.closest('.chord-cell');
    if (cell) chordPicker(cell, +cell.dataset.bar);
  });

  function chordPicker(anchor, bar) {
    const project = app.project;
    const current = project.chords.find(item => item.start === bar * 4);
    const triads = diatonicChords(project.key, false), sevenths = diatonicChords(project.key, true);
    const button = (chord, sevenths) => `<button type="button" data-root="${chord.root}" data-quality="${chord.quality}" class="${current && current.root === chord.root && current.quality === chord.quality ? 'current' : ''}">${esc(chordName(chord, project.key))}<small>${chord.roman}${sevenths ? '7' : ''}</small></button>`;
    popover(anchor, `<div class="menu-label">Bar ${bar + 1} in ${esc(keyName(project.key))}</div>
      <div class="chord-picker">${triads.map(c => button(c)).join('')}</div>
      <div class="menu-label">With sevenths</div>
      <div class="chord-picker">${sevenths.map(c => button(c, true)).join('')}</div>
      <hr><div class="menu-label">Length</div>
      <div class="seg" style="margin:0 4px 6px">${[2, 4, 8].map(beats => `<button type="button" data-length="${beats}" aria-pressed="${(current?.length || 4) === beats}">${beats === 2 ? 'Half bar' : beats === 4 ? '1 bar' : '2 bars'}</button>`).join('')}</div>
      <hr><button type="button" class="menu-item" data-clear>Clear chord</button>`, {
      onOpen: box => {
        let length = current?.length || 4;
        box.addEventListener('click', e => {
          const lengthButton = e.target.closest('[data-length]');
          if (lengthButton) {
            length = +lengthButton.dataset.length;
            $$('[data-length]', box).forEach(b => b.setAttribute('aria-pressed', b === lengthButton));
            if (current) app.commit(p => {const c = p.chords.find(item => item.start === bar * 4); if (c) c.length = length; dedupeChords(p, bar * 4, length);}, ['chords']);
            return;
          }
          const choice = e.target.closest('[data-root]');
          if (choice) {
            app.commit(p => {
              p.chords = p.chords.filter(item => item.start !== bar * 4);
              p.chords.push({start: bar * 4, length, root: +choice.dataset.root, quality: choice.dataset.quality});
              dedupeChords(p, bar * 4, length);
              p.chords.sort((a, b) => a.start - b.start);
            }, ['chords']);
            closePopover();
            return;
          }
          if (e.target.closest('[data-clear]')) {
            app.commit(p => {p.chords = p.chords.filter(item => item.start !== bar * 4);}, ['chords']);
            closePopover();
          }
        });
      },
    });
  }

  function dedupeChords(project, start, length) {
    project.chords = project.chords.filter(item => item.start === start || item.start + item.length <= start || item.start >= start + length);
  }

  heads.addEventListener('click', event => {
    const head = event.target.closest('.track-head');
    if (!head) return;
    const id = head.dataset.track;
    if (event.target.closest('.mute')) {app.commit(p => {const t = p.tracks.find(t => t.id === id); t.mute = !t.mute;}, ['heads', 'lanes', 'mix']); return;}
    if (event.target.closest('.solo')) {app.commit(p => {const t = p.tracks.find(t => t.id === id); t.solo = !t.solo;}, ['heads', 'lanes', 'mix']); return;}
    app.selectTrack(id);
  });
  heads.addEventListener('dblclick', event => {
    const name = event.target.closest('.track-name');
    if (name) app.renameTrack(name.closest('.track-head').dataset.track, name);
  });
  heads.addEventListener('contextmenu', event => {
    const head = event.target.closest('.track-head');
    if (!head) return;
    event.preventDefault();
    app.trackMenu(head.dataset.track, {x: event.clientX, y: event.clientY});
  });

  lanes.addEventListener('contextmenu', event => {
    const clipEl = event.target.closest('.clip');
    if (!clipEl) return;
    event.preventDefault();
    if (!app.selection.has(clipEl.dataset.clip)) app.select(clipEl.dataset.clip);
    app.clipMenu(clipEl.dataset.clip, {x: event.clientX, y: event.clientY});
  });

  let lastEmpty = {track: null, time: 0, x: 0};
  lanes.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    app.focus = 'timeline';
    const clipEl = event.target.closest('.clip');
    const laneEl = event.target.closest('.lane');
    if (!laneEl) return;
    if (!clipEl) {
      const beat = beatAt(event);
      const now = performance.now();
      const track = laneEl.dataset.track;
      // Double-click on an empty spot makes a clip. (Done by hand: the lane re-renders between clicks.)
      if (lastEmpty.track === track && now - lastEmpty.time < 400 && Math.abs(event.clientX - lastEmpty.x) < 8) {
        lastEmpty = {track: null, time: 0, x: 0};
        app.createClip(track, floorBeat(beat, 4));
        return;
      }
      lastEmpty = {track, time: now, x: event.clientX};
      if (!event.shiftKey) app.select(null);
      app.selectTrack(track, false);
      app.seek(floorBeat(beat, Math.min(1, app.ui.snap)));
      return;
    }
    const id = clipEl.dataset.clip;
    if (event.shiftKey) {app.select(id, true); return;}
    if (!app.selection.has(id)) app.select(id);
    else app.focusOn(id);
    const mode = event.target.classList.contains('left') ? 'left' : event.target.classList.contains('right') ? 'right' : 'move';
    beginClipDrag(event, id, mode, event.altKey);
  });

  function beginClipDrag(event, id, mode, copy) {
    const project = app.project;
    const primary = findClip(project, id);
    if (!primary) return;
    const trackIds = project.tracks.map(track => track.id);
    const chosen = mode === 'move' ? [...app.selection] : [id];
    const originals = chosen.map(clipId => {const f = findClip(project, clipId); return f && {clip: f.clip, track: f.track, start: f.clip.start, duration: f.clip.duration, phase: f.clip.phase, offset: f.clip.offset, sourceDuration: f.clip.sourceDuration};}).filter(Boolean);
    const laneTop = lanes.getBoundingClientRect().top;
    const laneHeight = $('.lane', lanes)?.offsetHeight || 58;
    const startLane = trackIds.indexOf(primary.track.id);
    let snapshot = null, delta = 0, laneDelta = 0;
    const grid = app.ui.snap;
    drag(event, {
      cursor: mode === 'move' ? 'grabbing' : 'ew-resize',
      move: (dx, dy, e) => {
        if (!snapshot && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
        if (!snapshot) snapshot = app.checkpoint();
        const raw = dx / ppb();
        if (mode === 'move') {
          delta = snapBeat(originals[0].start + raw, grid) - originals[0].start;
          const minStart = Math.min(...originals.map(o => o.start));
          const maxEnd = Math.max(...originals.map(o => o.start + o.duration));
          delta = Math.max(-minStart, Math.min(project.bars * 4 - maxEnd, delta));
          const laneIndex = Math.floor((e.clientY - laneTop) / laneHeight);
          laneDelta = Math.max(-Math.min(...originals.map(o => trackIds.indexOf(o.track.id))), Math.min(trackIds.length - 1 - Math.max(...originals.map(o => trackIds.indexOf(o.track.id))), laneIndex - startLane));
          for (const o of originals) {
            const element = lanes.querySelector(`[data-clip="${CSS.escape(o.clip.id)}"]`);
            if (!element) continue;
            element.style.left = x(o.start + delta) + 'px';
            element.style.transform = `translateY(${laneDelta * laneHeight}px)`;
            element.style.zIndex = 5;
          }
        } else {
          const o = originals[0];
          const element = lanes.querySelector(`[data-clip="${CSS.escape(o.clip.id)}"]`);
          const limit = audioLimits(o);
          if (mode === 'right') {
            let end = snapBeat(o.start + o.duration + raw, grid);
            end = Math.max(o.start + Math.min(grid, o.duration), Math.min(project.bars * 4, end, limit.maxEnd));
            o.clip.duration = end - o.start;
            if (o.clip.asset) o.clip.sourceDuration = o.sourceDuration * (o.clip.duration / o.duration);
          } else {
            let start = snapBeat(o.start + raw, grid);
            start = Math.min(o.start + o.duration - Math.min(grid, o.duration), Math.max(0, start, limit.minStart));
            const cut = start - o.start;
            o.clip.start = start;
            o.clip.duration = o.duration - cut;
            if (o.clip.asset) {
              const rate = o.sourceDuration / o.duration;
              o.clip.offset = o.offset + cut * rate;
              o.clip.sourceDuration = o.sourceDuration - cut * rate;
            } else o.clip.phase = (o.phase || 0) + cut;
          }
          if (element) {element.style.left = x(o.clip.start) + 'px'; element.style.width = Math.max(6, x(o.clip.duration) - 1) + 'px';}
        }
      },
      end: () => {
        if (!snapshot) return;
        if (mode === 'move') {
          if (copy) {
            app.commitWith(snapshot, p => {
              const fresh = [];
              for (const o of originals) {
                const copyClip = {...structuredClone(o.clip), id: uid(), start: o.start + delta};
                const track = p.tracks[trackIds.indexOf(o.track.id) + laneDelta];
                track.clips.push(copyClip);
                fresh.push(copyClip.id);
              }
              app.selection = new Set(fresh);
              app.focusClip = fresh[0];
            });
          } else {
            app.commitWith(snapshot, p => {
              for (const o of originals) {
                o.clip.start = o.start + delta;
                if (laneDelta) {
                  const from = p.tracks.find(t => t.id === o.track.id);
                  const to = p.tracks[trackIds.indexOf(o.track.id) + laneDelta];
                  from.clips = from.clips.filter(c => c !== o.clip);
                  to.clips.push(o.clip);
                }
              }
            });
          }
        } else {
          app.commitWith(snapshot, () => {});
        }
      },
    });
  }

  function audioLimits(o) {
    if (!o.clip.asset) return {minStart: -Infinity, maxEnd: Infinity};
    const buffer = app.engine.buffers.get(o.clip.asset);
    if (!buffer) return {minStart: o.start, maxEnd: o.start + o.duration};
    const rate = o.sourceDuration / o.duration;
    return {minStart: o.start - o.offset / rate, maxEnd: o.start + (buffer.duration - o.offset) / rate};
  }

  scroller.addEventListener('wheel', event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const box = lanes.getBoundingClientRect();
    const beat = (event.clientX - box.left) / ppb();
    app.setZoom(app.ui.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15), beat, event.clientX);
  }, {passive: false});

  return {render, renderSections, renderChords, renderHeads, renderLanes, renderRuler, drawClip, positionPlayhead, positionLoop, follow, beatAt, scroller};
}

export function formatTime(seconds) {
  const m = Math.floor(seconds / 60), s = seconds - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}
