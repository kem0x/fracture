import {Engine, beatSeconds, wavBytes, clamp} from './engine.js';
import {migrate, repair, blankProject, findClip, uid, newChopPattern, newNotePattern, patternBeats, usesOf, clonePattern, newTrack, lastBeat} from './model.js';
import {keyName, pcName, SCALES, chordName} from './theory.js';
import {$, $$, esc, icon, toast, popover, closePopover, download, safeName} from './ui.js';
import {createTimeline, formatTime} from './timeline.js';
import {createChopEditor} from './chops.js';
import {createPianoRoll} from './pianoroll.js';
import {createDrawers} from './drawers.js';
import {INSTRUMENTS, instrumentName} from './instruments.js';
import {drawWave} from './ui.js';

const params = new URLSearchParams(location.search);
const session = params.get('session') || '';
const projectUrl = (id = session) => '/api/project' + (id ? '?session=' + encodeURIComponent(id) : '');
const storageKey = 'fracture-v2:' + (session || 'workbench');
const legacyKey = session ? null : 'fracture-project-v1';

const engine = new Engine();

const app = {
  engine,
  project: null,
  library: [],
  sessions: [],
  serverSessions: false,
  selection: new Set(),
  focusClip: null,
  selectedTrack: null,
  playhead: 0,
  playStart: 0,
  loop: {start: 0, end: 16, on: false},
  ui: {zoom: 14, snap: 4},
  focus: 'timeline',
  recording: false,
  serverStamp: 0,
  state: {},
};
window.fracture = app;

// ---- server ----------------------------------------------------------------------------

async function api(path, options) {
  const response = await fetch(path, {cache: 'no-store', ...options});
  let result = null;
  try {result = await response.json();} catch {}
  if (!response.ok) throw new Error(result?.error || 'The server could not do that just now.');
  return result;
}
const post = data => ({method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)});

app.report = error => {console.error(error); toast(error?.message || String(error));};
app.toast = toast;
app.assetName = id => app.library.find(asset => asset.id === id)?.name || 'Missing sample';
app.trackColor = clip => {
  const found = clip && findClip(app.project, clip.id);
  return found?.track.color || '#ffd84d';
};

// ---- history and saving -------------------------------------------------------------

const history = {undo: [], redo: []};
let saveTimer = null, saving = false, saveAgain = false, unsaved = false;

app.checkpoint = () => JSON.stringify(app.project);

app.commitWith = (snapshot, fn, parts = ['all']) => {
  history.undo.push(snapshot);
  if (history.undo.length > 120) history.undo.shift();
  history.redo = [];
  fn(app.project);
  changed(parts);
};

app.commit = (fn, parts = ['all']) => app.commitWith(app.checkpoint(), fn, parts);

function changed(parts) {
  persist();
  engine.project = app.project;
  engine.updateMix(app.project);
  app.refresh(parts);
}

app.persistSoon = () => persist();

function persist() {
  app.project.updatedAt = Date.now();
  unsaved = true;
  try {localStorage.setItem(storageKey, JSON.stringify(app.project));} catch {}
  setSaveState('Saving…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveRemote, 800);
}

let conflict = false;
const saveUrl = () => projectUrl() + (projectUrl().includes('?') ? '&' : '?') + 'base=' + (app.serverStamp || 0);

async function saveRemote() {
  if (conflict) return;
  if (saving) {saveAgain = true; return;}
  saving = true;
  const sent = app.project.updatedAt;
  try {
    const response = await fetch(saveUrl(), post(app.project));
    if (response.status === 409) {
      const result = await response.json().catch(() => ({}));
      showConflict(result.updatedAt);
      return;
    }
    if (!response.ok) throw new Error('save failed');
    app.serverStamp = sent;
    if (app.project.updatedAt === sent) unsaved = false;
    setSaveState('Saved');
  } catch {
    setSaveState('Saved in this browser only', true);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveRemote, 10000);
  } finally {
    saving = false;
    if (saveAgain && !conflict) {saveAgain = false; saveRemote();}
  }
}

// Another tab, or an update, saved this session after you opened it.
function showConflict(stamp) {
  conflict = true;
  setSaveState('Not saved: there is a newer version on the server', true);
  const banner = $('#banner');
  banner.hidden = false;
  banner.innerHTML = `<span>This session was saved somewhere else after you opened it, for example in another tab. Your latest changes are kept in this browser.</span>
    <button type="button" class="secondary" data-a="load">Load the newer version</button>
    <button type="button" class="text-button" data-a="keep">Keep mine and overwrite it</button>`;
  banner.onclick = async event => {
    const action = event.target.closest('[data-a]')?.dataset.a;
    if (!action) return;
    banner.hidden = true;
    conflict = false;
    if (action === 'keep') {app.serverStamp = stamp; saveRemote(); return;}
    try {
      const presets = await api('/note-presets.json').catch(() => ({}));
      const remote = await api(projectUrl());
      history.undo.push(app.checkpoint());
      engine.stop();
      setProject(migrate(remote, presets));
      app.serverStamp = remote.updatedAt || 0;
      unsaved = false;
      try {localStorage.setItem(storageKey, JSON.stringify(app.project));} catch {}
      setSaveState('Saved');
      app.refresh(['all']);
      reportProblems(await engine.prepare(app.project));
      app.refresh(['lanes', 'editor']);
      toast('Loaded the newer version. Undo brings yours back.', {label: 'Undo', run: undo});
    } catch (error) {app.report(error);}
  };
}

function setSaveState(text, warn = false) {
  const el = $('#save-state');
  el.textContent = text;
  el.classList.toggle('warn', warn);
}

window.addEventListener('beforeunload', () => {
  if (!unsaved) return;
  try {navigator.sendBeacon(saveUrl(), new Blob([JSON.stringify(app.project)], {type: 'application/json'}));} catch {}
});

function setProject(project, keepSelection = false) {
  app.project = project;
  engine.project = project;
  if (!keepSelection) {app.selection = new Set(); app.focusClip = null;}
  else {
    for (const id of [...app.selection]) if (!findClip(project, id)) app.selection.delete(id);
    if (app.focusClip && !findClip(project, app.focusClip)) app.focusClip = [...app.selection][0] || null;
  }
  if (!project.tracks.some(track => track.id === app.selectedTrack)) app.selectedTrack = project.tracks[0]?.id || null;
  app.loop.end = Math.min(app.loop.end, project.bars * 4);
}

function undo() {
  if (!history.undo.length) return;
  history.redo.push(app.checkpoint());
  setProject(JSON.parse(history.undo.pop()), true);
  persist();
  engine.updateMix(app.project);
  app.refresh(['all']);
}

function redo() {
  if (!history.redo.length) return;
  history.undo.push(app.checkpoint());
  setProject(JSON.parse(history.redo.pop()), true);
  persist();
  engine.updateMix(app.project);
  app.refresh(['all']);
}

// ---- rendering ----------------------------------------------------------------------

const timeline = createTimeline(app);
const chopEditor = createChopEditor(app);
const pianoRoll = createPianoRoll(app);
const drawers = createDrawers(app);

app.refresh = (parts = ['all']) => {
  const all = parts.includes('all');
  const has = name => all || parts.includes(name);
  if (has('top')) renderTop();
  if (all || has('timeline')) timeline.render();
  else {
    if (has('sections')) timeline.renderSections();
    if (has('chords')) {timeline.renderChords(); if (!has('editor')) renderEditor();}
    if (has('heads')) timeline.renderHeads();
    if (has('lanes')) timeline.renderLanes();
  }
  if (has('editor')) renderEditor();
  if (has('mix')) drawers.renderMix();
  if (has('sounds')) drawers.renderSounds();
  $('#undo').disabled = !history.undo.length;
  $('#redo').disabled = !history.redo.length;
};

function renderTop() {
  const project = app.project;
  $('#session-name').textContent = project.name;
  document.title = project.name + ' · Fracture';
  $('#bpm').value = project.bpm;
  $('#key-button').textContent = keyName(project.key);
  $('#song-bars').value = project.bars;
  $('#loop').setAttribute('aria-pressed', app.loop.on);
}

function renderEditor() {
  const editor = $('#editor');
  const found = app.focusClip && findClip(app.project, app.focusClip);
  if (!found) {
    const track = app.project.tracks.find(t => t.id === app.selectedTrack) || app.project.tracks[0];
    editor.innerHTML = `<div class="editor-head"><span class="quiet">Nothing selected</span></div>
      <div class="editor-body"><div class="empty-editor">
        <h2>Pick a clip to edit it</h2>
        <p>Click a clip in the arrangement to open its chops or notes here. Double-click an empty spot on a track to start a new clip there.</p>
        <div class="empty-actions">
          <button type="button" class="secondary" data-new="drums">${icon('plus')}New drum chops</button>
          <button type="button" class="secondary" data-new="notes">${icon('plus')}New notes</button>
          <button type="button" class="text-button" data-open-sounds>${icon('sounds')}Browse sounds</button>
        </div>
        ${track ? `<p class="quiet">New clips go on ${esc(track.name)} at bar ${Math.floor(app.playhead / 4) + 1}.</p>` : ''}
      </div></div>`;
    editor.querySelectorAll('[data-new]').forEach(button => button.onclick = () => {
      const kind = button.dataset.new;
      let target = app.project.tracks.find(t => t.id === app.selectedTrack && (kind === 'drums' ? t.type === 'drums' : t.type === 'notes'));
      target ||= app.project.tracks.find(t => kind === 'drums' ? t.type === 'drums' : t.type === 'notes');
      if (!target) {
        app.commit(p => {const t = newTrack(p, kind, kind === 'drums' ? 'Drums' : 'Notes'); p.tracks.push(t); target = t;});
      }
      app.createClip(target.id, Math.floor(app.playhead / 4) * 4);
    });
    editor.querySelector('[data-open-sounds]').onclick = () => app.toggleDrawer('sounds', true);
    return;
  }
  const {clip, track} = found;
  const pattern = app.project.patterns[clip.ref];
  const uses = pattern ? usesOf(app.project, clip.ref) : 0;
  const kind = pattern ? (pattern.type === 'chops' ? 'Drum chops' : instrumentName(pattern.instrument)) : 'Audio';
  editor.innerHTML = `<div class="editor-head" style="--track:${track.color}">
      <span class="swatch"></span>
      ${pattern ? `<input class="pattern-name" value="${esc(pattern.name)}" maxlength="60" aria-label="Pattern name">` : `<strong>${esc(app.assetName(clip.asset))}</strong>`}
      <span class="quiet">${esc(kind)} on ${esc(track.name)}, bar ${Math.floor(clip.start / 4) + 1}${clip.start % 4 ? '.' + (clip.start % 4 + 1) : ''}, ${fmtBeats(clip.duration)}</span>
      ${uses > 1 ? `<span class="link-note">${icon('link')}Used ${uses} times, edits change all of them <button type="button" class="text-button" data-act="unique">Make this one separate</button></span>` : ''}
      <span class="spacer"></span>
      <button type="button" class="secondary" data-act="loop-clip">${icon('loop')}Loop this clip</button>
      ${pattern ? `<button type="button" class="record-button${app.recording ? ' recording' : ''}" data-act="record" aria-pressed="${app.recording}" title="Loops this clip and writes what you play on your keyboard into it"><span class="rec-dot" aria-hidden="true"></span><span>${app.recording ? 'Recording' : 'Record'}</span></button>` : ''}
      <button type="button" class="ghost-icon" data-act="close" aria-label="Close editor">${icon('close')}</button>
    </div>
    <div class="editor-body" id="editor-body"></div>`;
  const body = $('#editor-body');
  if (pattern?.type === 'chops') chopEditor.render(body, clip);
  else if (pattern) pianoRoll.render(body, clip);
  else renderAudioEditor(body, clip, track);
  const name = editor.querySelector('.pattern-name');
  if (name) name.onchange = () => app.commit(p => {p.patterns[clip.ref].name = name.value.trim() || 'Untitled';}, ['lanes']);
  editor.querySelector('[data-act="unique"]')?.addEventListener('click', () => makeUnique(clip.id));
  editor.querySelector('[data-act="loop-clip"]').onclick = () => loopClip(clip);
  editor.querySelector('[data-act="record"]')?.addEventListener('click', () => {
    app.focus = 'editor';
    setRecording(!app.recording || app.recordingClip !== clip.id);
  });
  editor.querySelector('[data-act="close"]').onclick = () => app.select(null);
  editor.onpointerdown = () => {app.focus = 'editor';};
}

function fmtBeats(beats) {
  const bars = beats / 4;
  return Number.isInteger(bars) ? `${bars} bar${bars === 1 ? '' : 's'}` : `${beats} beats`;
}

function renderAudioEditor(body, clip, track) {
  const buffer = engine.buffers.get(clip.asset);
  const rate = clip.sourceDuration / beatSeconds(clip.duration, app.project.bpm);
  body.innerHTML = `<div class="audio-editor">
    <div class="wave"><canvas></canvas></div>
    <div class="form-row">
      <label>Volume <input type="range" data-field="gain" min="0" max="1.5" step="0.01" value="${clip.gain ?? 1}"></label>
      <label>Starts at <input type="number" data-field="offset" min="0" step="0.01" value="${clip.offset.toFixed(3)}"> s in the recording</label>
      <span class="quiet">Playing at ${Math.round(rate * 100)}% speed</span>
    </div>
    <div class="form-row">
      <button type="button" class="secondary" data-act="reverse">${clip.reverse ? 'Play forwards' : 'Reverse'}</button>
      <button type="button" class="secondary" data-act="natural">Natural speed</button>
      <button type="button" class="secondary" data-act="chop">${icon('cut')}Chop this into a drum pattern</button>
    </div>
    <p class="quiet">Drag the clip's edges in the arrangement to trim it. Speed changes pitch, the way a sampler does.</p>
  </div>`;
  if (buffer) drawWave(body.querySelector('canvas'), buffer, track.color, clip.offset, clip.offset + clip.sourceDuration, clip.reverse);
  body.querySelector('[data-field="gain"]').onchange = event => app.commit(() => {clip.gain = +event.target.value;}, ['lanes']);
  body.querySelector('[data-field="offset"]').onchange = event => app.commit(() => {
    const max = buffer ? Math.max(0, buffer.duration - clip.sourceDuration) : 0;
    clip.offset = clamp(+event.target.value || 0, 0, max);
  }, ['lanes', 'editor']);
  body.querySelector('[data-act="reverse"]').onclick = () => app.commit(() => {clip.reverse = !clip.reverse;}, ['lanes', 'editor']);
  body.querySelector('[data-act="natural"]').onclick = () => app.commit(project => {
    const bpm = project.assetBpms[clip.asset] || app.library.find(a => a.id === clip.asset)?.bpm || project.bpm;
    void bpm;
    clip.duration = Math.max(0.25, Math.min(project.bars * 4 - clip.start, clip.sourceDuration * project.bpm / 60));
  }, ['lanes', 'editor']);
  body.querySelector('[data-act="chop"]').onclick = () => app.chopAsset(clip.asset, clip.offset);
}

// ---- selection ----------------------------------------------------------------------

app.select = (clipId, add = false) => {
  if (!clipId && !app.selection.size && !app.focusClip) return;
  if (app.recording && clipId !== app.recordingClip) {app.recording = false; app.recordingClip = null;}
  if (!clipId) {app.selection = new Set(); app.focusClip = null;}
  else if (add) {
    if (app.selection.has(clipId)) {app.selection.delete(clipId); if (app.focusClip === clipId) app.focusClip = [...app.selection][0] || null;}
    else {app.selection.add(clipId); app.focusClip = clipId;}
  } else {app.selection = new Set([clipId]); app.focusClip = clipId;}
  const found = app.focusClip && findClip(app.project, app.focusClip);
  if (found) app.selectedTrack = found.track.id;
  app.refresh(['lanes', 'heads', 'editor']);
};

app.focusOn = clipId => {
  if (app.focusClip === clipId) return;
  if (app.recording && clipId !== app.recordingClip) {app.recording = false; app.recordingClip = null;}
  app.focusClip = clipId;
  app.refresh(['lanes', 'editor']);
};

app.selectTrack = (id, refreshEditor = true) => {
  if (app.selectedTrack === id) return;
  app.selectedTrack = id;
  app.refresh(refreshEditor ? ['heads', 'lanes', 'editor'] : ['heads', 'lanes']);
};

function makeUnique(clipId) {
  app.commit(project => {
    const found = findClip(project, clipId);
    const copy = clonePattern(project.patterns[found.clip.ref]);
    copy.name = copy.name.replace(/( variation \d+)?$/, '') + ' variation ' + (Object.values(project.patterns).filter(p => p.name.startsWith(copy.name.replace(/( variation \d+)?$/, ''))).length);
    project.patterns[copy.id] = copy;
    found.clip.ref = copy.id;
  });
  toast('This clip now has its own copy of the pattern.');
}

// ---- transport ----------------------------------------------------------------------

app.isPlaying = () => engine.mode === 'play';
app.position = () => engine.position();
// Where the music you are hearing is: the audio clock minus the output latency, so recorded
// notes land where you meant them.
app.recordPosition = () => {
  const at = engine.position();
  if (at == null) return null;
  const latency = (engine.ctx.outputLatency || 0) + (engine.ctx.baseLatency || 0);
  let beat = at - latency * app.project.bpm / 60;
  if (engine.loop && beat < engine.loop.start) beat += engine.loop.end - engine.loop.start;
  return beat;
};

const reported = new Set();
function reportProblems(problems = []) {
  const fresh = problems.filter(message => !reported.has(message));
  fresh.forEach(message => reported.add(message));
  if (fresh.length) toast(fresh.length === 1 ? fresh[0] + ' Everything else plays.' : `${fresh.length} sounds could not load (${fresh[0]}). Everything else plays.`);
}

async function playFrom(beat) {
  try {
    if (app.loop.on && (beat < app.loop.start || beat >= app.loop.end)) beat = app.loop.start;
    engine.loop = app.loop.on ? {start: app.loop.start, end: app.loop.end} : null;
    app.playStart = beat;
    reportProblems(await engine.play(app.project, beat));
  } catch (error) {
    engine.stop();
    app.report(error);
  }
}

function stopPlayback(returnToStart = true) {
  const at = engine.position();
  engine.stop();
  app.playhead = returnToStart ? app.playStart : (at ?? app.playhead);
  timeline.positionPlayhead(app.playhead);
}

async function togglePlay() {
  if (engine.mode) stopPlayback(true);          // stops playback, or cancels a start that is still loading
  else await playFrom(app.playhead >= app.project.bars * 4 ? 0 : app.playhead);
}

app.seek = beat => {
  app.playhead = clamp(beat, 0, app.project.bars * 4);
  timeline.positionPlayhead(app.playhead);
  if (app.isPlaying()) playFrom(app.playhead);
  else if (!app.focusClip) renderEditor();
};

app.refreshLoop = restart => {
  renderTop();
  if (restart && app.isPlaying()) {
    const at = engine.position();
    playFrom(at ?? app.loop.start);
  } else engine.loop = app.loop.on ? {start: app.loop.start, end: app.loop.end} : null;
};

function loopClip(clip) {
  app.loop = {start: clip.start, end: clip.start + clip.duration, on: true};
  timeline.renderSections(); timeline.positionLoop(); renderTop();
  return playFrom(clip.start);
}

// Recording: one click loops the open clip and writes what you play into it.
async function setRecording(on) {
  const found = app.focusClip && findClip(app.project, app.focusClip);
  if (on && !found?.clip.ref) return;
  app.recording = on;
  app.recordingClip = on ? found.clip.id : null;
  renderRecordButton();
  if (!on) return;
  const {clip} = found;
  const position = engine.position();
  const inside = app.isPlaying() && position != null && position >= clip.start && position < clip.start + clip.duration;
  if (!inside) await loopClip(clip);
  const pattern = app.project.patterns[clip.ref];
  toast(pattern.type === 'chops'
    ? 'Recording. Hit Q W E R T Y U I and A S D F G H J K to drop slices in. Click Record again to stop.'
    : 'Recording. Play A S D F G H J K L (Z and X change octave), or click the keys on the left. Click Record again to stop.');
}

function renderRecordButton() {
  const button = $('#editor [data-act="record"]');
  if (!button) return;
  button.setAttribute('aria-pressed', app.recording);
  button.classList.toggle('recording', app.recording);
  button.lastChild.textContent = app.recording ? 'Recording' : 'Record';
}

app.setRecording = setRecording;

engine.on(event => {
  if (event === 'ended') {app.playhead = app.playStart; timeline.positionPlayhead(app.playhead);}
  if ((event === 'stop' || event === 'ended') && app.recording) {app.recording = false; app.recordingClip = null; renderRecordButton();}
});

// ---- creating things ----------------------------------------------------------------

app.createClip = (trackId, start) => {
  const project = app.project;
  const track = project.tracks.find(t => t.id === trackId);
  if (!track) return;
  if (track.type === 'audio') {toast('Drag a sound from Sounds onto this track.'); app.toggleDrawer('sounds', true); return;}
  let created;
  app.commit(p => {
    const t = p.tracks.find(item => item.id === trackId);
    let pattern;
    if (t.type === 'drums') {
      const previous = t.clips.map(c => p.patterns[c.ref]).find(x => x?.type === 'chops');
      const source = previous?.source || app.library.find(a => a.role === 'breaks')?.id;
      if (!source) throw new Error('Bring in a break first.');
      pattern = newChopPattern(source, previous ? {start: previous.start, count: previous.count, bars: previous.bars} : {});
      pattern.name = t.name + ' chops ' + (t.clips.length + 1);
    } else {
      const instrument = t.instrument || t.clips.map(c => p.patterns[c.ref]?.instrument).find(Boolean) || 'piano';
      pattern = newNotePattern(instrument);
      pattern.name = t.name + ' ' + (t.clips.length + 1);
    }
    p.patterns[pattern.id] = pattern;
    const duration = Math.min(patternBeats(pattern), p.bars * 4 - start);
    created = {id: uid(), ref: pattern.id, start, duration: Math.max(1, duration), phase: 0, gain: 1};
    t.clips.push(created);
  });
  app.select(created.id);
  if (track.type === 'notes') engine.loadPiano().catch(() => {});
};

app.chopAsset = async (assetId, offset = 0) => {
  try {
    await engine.loadAsset(assetId);
    let drums = app.project.tracks.find(t => t.id === app.selectedTrack && t.type === 'drums') || app.project.tracks.find(t => t.type === 'drums');
    let created;
    app.commit(p => {
      if (!drums) {drums = newTrack(p, 'drums', 'Drums', {gain: 0.9}); p.tracks.unshift(drums);}
      const t = p.tracks.find(x => x.id === drums.id);
      const pattern = newChopPattern(assetId, {name: app.assetName(assetId) + ' chops', start: offset});
      pattern.steps = Array.from({length: 32}, (_, i) => i % 2 === 0 ? {slice: i / 2, length: 2, repeats: 1, reverse: false, velocity: 0.95, pitch: 0} : null);
      p.patterns[pattern.id] = pattern;
      const start = Math.min(Math.floor(app.playhead / 4) * 4, p.bars * 4 - 8);
      created = {id: uid(), ref: pattern.id, start: Math.max(0, start), duration: 8, phase: 0, gain: 1};
      t.clips = t.clips.filter(c => c.start + c.duration <= created.start || c.start >= created.start + 8);
      t.clips.push(created);
    });
    app.toggleDrawer('sounds', false);
    app.select(created.id);
    toast('Chopped into 16 slices in their original order. Rearrange them in the grid.');
  } catch (error) {app.report(error);}
};

app.addSection = () => {
  app.commit(p => {
    const end = Math.max(0, ...p.sections.map(s => s.start + s.length));
    const length = Math.min(8, p.bars - end);
    if (length <= 0) return;
    p.sections.push({id: uid(), name: 'Section ' + (p.sections.length + 1), start: end, length});
  }, ['sections']);
};

app.renameSection = (id, anchor) => {
  const section = app.project.sections.find(s => s.id === id);
  if (!section) return;
  popover(anchor, `<form class="rename"><label class="field"><span>Section name</span><input type="text" value="${esc(section.name)}" maxlength="40"></label>
    <div class="form-row"><label>Bars <input type="number" data-length min="1" max="128" value="${section.length}"></label><button type="submit" class="primary">Save</button></div></form>`, {
    onOpen: box => {
      const input = box.querySelector('input[type="text"]');
      input.select();
      box.querySelector('form').onsubmit = event => {
        event.preventDefault();
        const length = clamp(Math.round(+box.querySelector('[data-length]').value || section.length), 1, 128);
        app.commit(p => {
          const s = p.sections.find(x => x.id === id);
          s.name = input.value.trim() || s.name;
          const delta = length - s.length;
          s.length = length;
          for (const other of p.sections) if (other.start > s.start) other.start = Math.max(s.start + s.length, other.start + delta);
          p.bars = Math.max(p.bars, ...p.sections.map(x => x.start + x.length));
        }, ['sections', 'top', 'timeline']);
        closePopover();
      };
    },
  });
};

app.sectionMenu = (id, point) => {
  const section = app.project.sections.find(s => s.id === id);
  popover(point, `<button type="button" class="menu-item" data-a="rename">Rename or resize</button>
    <button type="button" class="menu-item" data-a="copy">Copy its clips to the end of the song</button>
    <button type="button" class="menu-item danger" data-a="delete">Delete section marker</button>`, {
    onOpen: box => box.onclick = event => {
      const action = event.target.closest('[data-a]')?.dataset.a;
      if (!action) return;
      closePopover();
      if (action === 'rename') app.renameSection(id, {x: point.x, y: point.y});
      if (action === 'delete') app.commit(p => {p.sections = p.sections.filter(s => s.id !== id);}, ['sections']);
      if (action === 'copy') duplicateSection(section);
    },
  });
};

function duplicateSection(section) {
  app.commit(p => {
    const from = section.start * 4, to = (section.start + section.length) * 4;
    const end = Math.max(...p.sections.map(s => s.start + s.length), Math.ceil(lastBeat(p) / 4));
    const shift = end * 4 - from;
    for (const track of p.tracks) {
      const copies = track.clips.filter(c => c.start >= from && c.start < to).map(c => ({...structuredClone(c), id: uid(), start: c.start + shift}));
      track.clips.push(...copies);
    }
    p.sections.push({id: uid(), name: section.name + ' again', start: end, length: section.length});
    p.bars = Math.max(p.bars, end + section.length);
  });
  toast(`Copied “${section.name}” to bar ${Math.max(...app.project.sections.map(s => s.start)) + 1}.`);
}

app.renameTrack = (id, anchor) => {
  const track = app.project.tracks.find(t => t.id === id);
  popover(anchor, `<form><label class="field"><span>Track name</span><input type="text" value="${esc(track.name)}" maxlength="30"></label><button type="submit" class="primary">Save</button></form>`, {
    onOpen: box => {
      const input = box.querySelector('input');
      input.select();
      box.querySelector('form').onsubmit = event => {
        event.preventDefault();
        app.commit(p => {p.tracks.find(t => t.id === id).name = input.value.trim() || track.name;}, ['heads', 'mix', 'editor']);
        closePopover();
      };
    },
  });
};

app.trackMenu = (id, point) => {
  const track = app.project.tracks.find(t => t.id === id);
  const index = app.project.tracks.indexOf(track);
  popover(point, `<button type="button" class="menu-item" data-a="rename">Rename</button>
    ${track.type === 'notes' ? `<div class="menu-label">Sound for new clips</div>${Object.entries(INSTRUMENTS).map(([key, info]) => `<button type="button" class="menu-item${track.instrument === key ? ' current' : ''}" data-instrument="${key}">${esc(info.name)}</button>`).join('')}<hr>` : ''}
    <button type="button" class="menu-item" data-a="up" ${index === 0 ? 'disabled' : ''}>Move up</button>
    <button type="button" class="menu-item" data-a="down" ${index === app.project.tracks.length - 1 ? 'disabled' : ''}>Move down</button>
    <button type="button" class="menu-item danger" data-a="delete">Delete track</button>`, {
    onOpen: box => box.onclick = event => {
      const instrument = event.target.closest('[data-instrument]')?.dataset.instrument;
      if (instrument) {app.commit(p => {p.tracks.find(t => t.id === id).instrument = instrument;}, ['heads']); closePopover(); return;}
      const action = event.target.closest('[data-a]')?.dataset.a;
      if (!action) return;
      closePopover();
      if (action === 'rename') app.renameTrack(id, point);
      if (action === 'up' || action === 'down') app.commit(p => {
        const i = p.tracks.findIndex(t => t.id === id), j = i + (action === 'up' ? -1 : 1);
        [p.tracks[i], p.tracks[j]] = [p.tracks[j], p.tracks[i]];
      });
      if (action === 'delete') {
        app.commit(p => {p.tracks = p.tracks.filter(t => t.id !== id); pruneSelection(p);});
        toast(`Deleted ${track.name}.`, {label: 'Undo', run: undo});
      }
    },
  });
};

app.clipMenu = (clipId, point) => {
  const found = findClip(app.project, clipId);
  if (!found) return;
  const shared = found.clip.ref && usesOf(app.project, found.clip.ref) > 1;
  popover(point, `<button type="button" class="menu-item" data-a="duplicate">Duplicate after itself <small>Ctrl+D</small></button>
    <button type="button" class="menu-item" data-a="split">Split at the playhead</button>
    ${shared ? '<button type="button" class="menu-item" data-a="unique">Make this one separate</button>' : ''}
    <button type="button" class="menu-item" data-a="mute">${found.clip.muted ? 'Unmute clip' : 'Mute clip'}</button>
    <button type="button" class="menu-item danger" data-a="delete">Delete <small>Del</small></button>`, {
    onOpen: box => box.onclick = event => {
      const action = event.target.closest('[data-a]')?.dataset.a;
      if (!action) return;
      closePopover();
      if (action === 'duplicate') duplicateSelection();
      if (action === 'split') splitAt(clipId, app.isPlaying() ? engine.position() : app.playhead);
      if (action === 'unique') makeUnique(clipId);
      if (action === 'mute') app.commit(() => {found.clip.muted = !found.clip.muted;}, ['lanes']);
      if (action === 'delete') deleteSelection();
    },
  });
};

function pruneSelection(project) {
  for (const id of [...app.selection]) if (!findClip(project, id)) app.selection.delete(id);
  if (app.focusClip && !findClip(project, app.focusClip)) app.focusClip = [...app.selection][0] || null;
}

function deleteSelection() {
  if (!app.selection.size) return;
  const ids = new Set(app.selection);
  app.commit(p => {
    for (const track of p.tracks) track.clips = track.clips.filter(c => !ids.has(c.id));
    const used = new Set(p.tracks.flatMap(t => t.clips.map(c => c.ref)).filter(Boolean));
    for (const id of Object.keys(p.patterns)) if (!used.has(id)) delete p.patterns[id];
    app.selection = new Set(); app.focusClip = null;
  });
}

function duplicateSelection() {
  if (!app.selection.size) return;
  const fresh = [];
  app.commit(p => {
    const chosen = [...app.selection].map(id => findClip(p, id)).filter(Boolean);
    const start = Math.min(...chosen.map(f => f.clip.start)), end = Math.max(...chosen.map(f => f.clip.start + f.clip.duration));
    const span = end - start;
    for (const {clip, track} of chosen) {
      const copy = {...structuredClone(clip), id: uid(), start: clip.start + span};
      if (copy.start + copy.duration > p.bars * 4) p.bars = Math.ceil((copy.start + copy.duration) / 4);
      track.clips.push(copy);
      fresh.push(copy.id);
    }
    app.selection = new Set(fresh); app.focusClip = fresh[0];
  });
}

function splitAt(clipId, beat) {
  const found = findClip(app.project, clipId);
  if (!found) return;
  const {clip} = found;
  const cut = Math.round(beat / app.ui.snap) * app.ui.snap - clip.start;
  if (cut <= 0 || cut >= clip.duration) {toast('Put the playhead inside the clip first.'); return;}
  app.commit(p => {
    const f = findClip(p, clipId);
    const c = f.clip;
    const right = {...structuredClone(c), id: uid(), start: c.start + cut, duration: c.duration - cut};
    if (c.asset) {
      const rate = c.sourceDuration / c.duration;
      right.offset = c.reverse ? c.offset : c.offset + cut * rate;
      right.sourceDuration = c.sourceDuration - cut * rate;
      if (c.reverse) c.offset += right.sourceDuration;
      c.sourceDuration = cut * rate;
    } else right.phase = (c.phase || 0) + cut;
    c.duration = cut;
    f.track.clips.push(right);
  });
}

let clipboard = null;
function copySelection() {
  if (!app.selection.size) return;
  const chosen = [...app.selection].map(id => findClip(app.project, id)).filter(Boolean);
  const start = Math.min(...chosen.map(f => f.clip.start));
  clipboard = chosen.map(f => ({trackId: f.track.id, clip: {...structuredClone(f.clip), start: f.clip.start - start}}));
  toast(`Copied ${chosen.length} clip${chosen.length === 1 ? '' : 's'}.`);
}
function paste() {
  if (!clipboard) return;
  const at = Math.round(app.playhead / app.ui.snap) * app.ui.snap;
  const fresh = [];
  app.commit(p => {
    for (const item of clipboard) {
      const track = p.tracks.find(t => t.id === item.trackId) || p.tracks.find(t => t.id === app.selectedTrack);
      if (!track) continue;
      const copy = {...structuredClone(item.clip), id: uid(), start: at + item.clip.start};
      if (copy.start + copy.duration > p.bars * 4) p.bars = Math.ceil((copy.start + copy.duration) / 4);
      track.clips.push(copy);
      fresh.push(copy.id);
    }
    app.selection = new Set(fresh); app.focusClip = fresh[0] || null;
  });
}

// ---- top bar ------------------------------------------------------------------------

$('#play').onclick = () => togglePlay();
$('#stop').onclick = () => {stopPlayback(false); app.playhead = app.loop.on ? app.loop.start : 0; app.playStart = app.playhead; timeline.positionPlayhead(app.playhead); timeline.scroller.scrollLeft = 0;};
$('#loop').onclick = () => {app.loop.on = !app.loop.on; timeline.renderSections(); timeline.positionLoop(); app.refreshLoop(true);};
$('#undo').onclick = undo;
$('#redo').onclick = redo;
$('#bpm').onchange = event => {
  const value = clamp(Math.round(+event.target.value || app.project.bpm), 40, 320);
  app.commit(p => {p.bpm = value;}, ['top', 'lanes', 'editor']);
};
$('#song-bars').onchange = event => {
  const bars = clamp(Math.round(+event.target.value || app.project.bars), 4, 512);
  if (lastBeat(app.project) > bars * 4) {toast('Move or shorten the clips past that bar first.'); event.target.value = app.project.bars; return;}
  app.commit(p => {p.bars = bars; app.loop.end = Math.min(app.loop.end, bars * 4);}, ['all']);
};
$('#snap').onchange = event => {app.ui.snap = +event.target.value;};
$('#zoom').oninput = event => app.setZoom(+event.target.value);
$('#fit').onclick = () => {
  const width = timeline.scroller.clientWidth - $('#heads').offsetWidth - 20;
  app.setZoom(width / (app.project.bars * 4));
  timeline.scroller.scrollLeft = 0;
};

app.setZoom = (value, aroundBeat, clientX) => {
  const before = app.ui.zoom;
  app.ui.zoom = clamp(value, 3, 60);
  $('#zoom').value = Math.round(app.ui.zoom);
  try {localStorage.setItem('fracture-zoom', app.ui.zoom);} catch {}
  timeline.render();
  if (aroundBeat != null && clientX != null) {
    const scroller = timeline.scroller;
    const box = scroller.getBoundingClientRect();
    scroller.scrollLeft = Math.max(0, aroundBeat * app.ui.zoom + $('#heads').offsetWidth - (clientX - box.left));
  }
  void before;
};

$('#key-button').onclick = event => {
  const key = app.project.key;
  const flats = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
  popover(event.currentTarget, `<div class="menu-label">Key</div>
    <div class="key-picker">${flats.map((name, pc) => `<button type="button" data-root="${pc}" class="${pc === key.root ? 'current' : ''}">${pcName(pc, {root: pc, scale: key.scale})}</button>`).join('')}</div>
    <div class="menu-label">Scale</div>
    ${Object.entries(SCALES).map(([id, info]) => `<button type="button" class="menu-item${id === key.scale ? ' current' : ''}" data-scale="${id}">${esc(info.name[0].toUpperCase() + info.name.slice(1))}</button>`).join('')}
    <hr><label style="padding:4px 9px"><input type="checkbox" data-transpose checked> Move notes and chords with the key</label>`, {
    onOpen: box => box.onclick = e => {
      const root = e.target.closest('[data-root]'), scale = e.target.closest('[data-scale]');
      if (!root && !scale) return;
      const transpose = box.querySelector('[data-transpose]').checked;
      app.commit(p => {
        if (root) {
          const next = +root.dataset.root;
          let delta = ((next - p.key.root) % 12 + 12) % 12;
          if (delta > 6) delta -= 12;
          if (transpose && delta) {
            for (const pattern of Object.values(p.patterns)) if (pattern.type === 'notes') for (const note of pattern.notes) note.pitch += delta;
            for (const chord of p.chords) chord.root = ((chord.root + delta) % 12 + 12) % 12;
          }
          p.key.root = next;
        }
        if (scale) p.key.scale = scale.dataset.scale;
      }, ['all']);
      closePopover();
    },
  });
};

$('#session-button').onclick = async event => {
  const anchor = event.currentTarget;
  await loadSessions();
  const list = app.sessions;
  popover(anchor, `<div class="menu-label">Sessions</div>
    ${list.map(item => `<a class="menu-item${item.id === session ? ' current' : ''}" href="/${item.id ? '?session=' + encodeURIComponent(item.id) : ''}" style="color:inherit;text-decoration:none">${esc(item.name)}<small>${item.id ? esc(item.id) : 'workbench'}</small></a>`).join('')}
    ${app.serverSessions ? '<button type="button" class="menu-item" data-a="new">' + icon('plus') + 'New session…</button>' : ''}
    <hr>
    <button type="button" class="menu-item" data-a="rename">Rename this session</button>
    <button type="button" class="menu-item" data-a="download">Download project file</button>
    <button type="button" class="menu-item" data-a="open">Open a project file here…</button>`, {
    onOpen: box => box.onclick = e => {
      const action = e.target.closest('[data-a]')?.dataset.a;
      if (!action) return;
      closePopover();
      if (action === 'download') download(new Blob([JSON.stringify(app.project, null, 2)], {type: 'application/json'}), safeName(app.project.name) + '.fracture.json');
      if (action === 'open') $('#project-file').click();
      if (action === 'rename') renameSession(anchor);
      if (action === 'new') newSessionForm(anchor);
    },
  });
};

function renameSession(anchor) {
  popover(anchor, `<form><label class="field"><span>Session name</span><input type="text" value="${esc(app.project.name)}" maxlength="80"></label><button type="submit" class="primary">Save</button></form>`, {
    onOpen: box => {
      const input = box.querySelector('input');
      input.select();
      box.querySelector('form').onsubmit = e => {
        e.preventDefault();
        app.commit(p => {p.name = input.value.trim() || p.name;}, ['top']);
        closePopover();
      };
    },
  });
}

function newSessionForm(anchor) {
  popover(anchor, `<form><label class="field"><span>Name</span><input type="text" value="New session" maxlength="60" required></label>
    <label class="field"><span>Start from</span><select data-template><option value="blank">An empty session</option><option value="copy">A copy of this session</option></select></label>
    <button type="submit" class="primary">Create</button></form>`, {
    onOpen: box => {
      box.querySelector('input').select();
      box.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const name = box.querySelector('input').value.trim() || 'New session';
        const template = box.querySelector('[data-template]').value;
        let slug = safeName(name).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'session';
        const taken = new Set(app.sessions.map(s => s.id));
        let candidate = slug, n = 2;
        while (taken.has(candidate)) candidate = slug + '-' + n++;
        try {
          let project = blankProject(name);
          if (template === 'copy') {
            project = JSON.parse(JSON.stringify(app.project));
            project.name = name;
          }
          project.updatedAt = Date.now();
          await api(projectUrl(candidate), post(project));
          location.href = '/?session=' + encodeURIComponent(candidate);
        } catch (error) {app.report(error);}
      };
    },
  });
}

$('#project-file').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const presets = await api('/note-presets.json').catch(() => ({}));
    const data = migrate(JSON.parse(await file.text()), presets);
    if (!data || !Array.isArray(data.tracks)) throw new Error('That file is not a Fracture project.');
    const snapshot = app.checkpoint();
    history.undo.push(snapshot);
    setProject(data);
    persist();
    app.refresh(['all']);
    reportProblems(await engine.prepare(app.project).catch(error => [error.message]));
    app.refresh(['lanes', 'editor']);
    toast('Opened the project file in this session.', {label: 'Undo', run: undo});
  } catch (error) {app.report(error);}
};

$('#add-track').onclick = event => {
  popover(event.currentTarget, `<button type="button" class="menu-item" data-kind="drums">Drum chops track</button>
    <button type="button" class="menu-item" data-kind="notes">Notes track</button>
    <button type="button" class="menu-item" data-kind="audio">Audio track</button>`, {
    onOpen: box => box.onclick = e => {
      const kind = e.target.closest('[data-kind]')?.dataset.kind;
      if (!kind) return;
      closePopover();
      app.commit(p => {
        const name = {drums: 'Drums', notes: 'Notes', audio: 'Audio'}[kind] + ' ' + (p.tracks.length + 1);
        const track = newTrack(p, kind, name);
        p.tracks.push(track);
        app.selectedTrack = track.id;
      });
    },
  });
};

app.toggleDrawer = (name, open) => {
  const drawer = $('#' + name + '-drawer');
  const button = $('#' + name + '-toggle');
  const show = open ?? drawer.hidden;
  drawer.hidden = !show;
  button.setAttribute('aria-pressed', show);
  if (show) {
    const other = name === 'sounds' ? 'mix' : 'sounds';
    $('#' + other + '-drawer').hidden = true;
    $('#' + other + '-toggle').setAttribute('aria-pressed', false);
    if (name === 'sounds') drawers.renderSounds(); else drawers.renderMix();
  } else if (name === 'sounds') {engine.stopAudition(); drawers.setPlaying?.(null);}
};
$('#sounds-toggle').onclick = () => app.toggleDrawer('sounds');
$('#mix-toggle').onclick = () => app.toggleDrawer('mix');
$('#help-button').onclick = () => $('#help-dialog').showModal();
$('#help-close').onclick = () => $('#help-dialog').close();

// Dropping a sound from the drawer onto a lane.
$('#lanes').addEventListener('dragover', event => {
  if (![...event.dataTransfer.types].includes('application/x-fracture-asset')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
$('#lanes').addEventListener('drop', async event => {
  const id = event.dataTransfer.getData('application/x-fracture-asset');
  const lane = event.target.closest('.lane');
  if (!id || !lane) return;
  event.preventDefault();
  try {
    const buffer = await engine.loadAsset(id);
    const asset = app.library.find(a => a.id === id);
    const bpm = app.project.assetBpms[id] || asset.bpm || app.project.bpm;
    const start = Math.max(0, Math.floor(timeline.beatAt(event) / app.ui.snap) * app.ui.snap);
    const natural = buffer.duration * app.project.bpm / bpm;
    let created;
    app.commit(p => {
      const track = p.tracks.find(t => t.id === lane.dataset.track);
      const duration = Math.max(0.25, Math.min(natural, p.bars * 4 - start));
      created = {id: uid(), asset: id, start, duration, offset: 0, sourceDuration: buffer.duration * duration / natural, gain: 1, reverse: false};
      track.clips.push(created);
    });
    app.select(created.id);
  } catch (error) {app.report(error);}
});

$('#upload').onchange = async event => {
  const files = [...event.target.files];
  event.target.value = '';
  for (const file of files) {
    try {
      toast('Bringing in ' + file.name + '…');
      const response = await fetch('/api/upload?' + new URLSearchParams({name: file.name, kind: 'imported', bpm: app.project.bpm}), {method: 'POST', body: file});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Upload failed.');
    } catch (error) {app.report(error);}
  }
  await refreshLibrary(true);
  toast('Added to Sounds. Set its tempo when you chop it.');
};

// Splitter between the arrangement and the editor.
$('#splitter').addEventListener('pointerdown', event => {
  const studio = $('#studio');
  const box = studio.getBoundingClientRect();
  const move = e => {
    const height = clamp(box.bottom - e.clientY, 200, box.height - 170);
    studio.style.setProperty('--editor-h', height + 'px');
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    try {localStorage.setItem('fracture-editor-h', getComputedStyle(studio).getPropertyValue('--editor-h'));} catch {}
    app.refresh(['editor']);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
});

// ---- export -------------------------------------------------------------------------

$('#export').onclick = () => {
  $('#export-progress').hidden = true;
  $('#export-go').disabled = false;
  $('#export-message').textContent = 'Renders a stereo WAV at 44.1 kHz with the mix, reverb and echo.';
  $('[name="export-range"][value="loop"]').disabled = !app.loop.on;
  if (!app.loop.on) $('[name="export-range"][value="song"]').checked = true;
  $('#export-dialog').showModal();
};
$('#export-cancel').onclick = () => $('#export-dialog').close();
$('#export-go').onclick = async () => {
  const range = $('[name="export-range"]:checked').value;
  const end = Math.max(4, Math.ceil(lastBeat(app.project) / 4) * 4);
  const options = range === 'loop' ? {from: app.loop.start, to: app.loop.end, tail: 0.05} : {from: 0, to: Math.min(app.project.bars * 4, end)};
  $('#export-progress').hidden = false;
  $('#export-go').disabled = true;
  $('#export-message').textContent = 'Rendering…';
  try {
    stopPlayback(true);
    const buffer = await engine.export(app.project, options);
    download(new Blob([wavBytes(buffer)], {type: 'audio/wav'}), safeName(app.project.name) + (range === 'loop' ? '-loop' : '') + '.wav');
    $('#export-dialog').close();
    toast(`Exported ${formatTime(buffer.duration)} of stereo audio.`);
  } catch (error) {
    $('#export-dialog').close();
    app.report(error);
  }
};

// ---- Generation (optional: a ComfyUI server) --------------------------------------------------------------

app.generate = async data => {
  try {
    await api('/api/generate', post(data));
    toast('Source queued. Keep working while it renders.');
    await pollState();
  } catch (error) {app.report(error);}
};

app.generationStatus = () => {
  const state = app.state;
  if (!state || !Object.keys(state).length) return 'Checking the generator…';
  const generator = state.generator || {};
  const jobs = state.jobs || [];
  const active = jobs.filter(job => job.status === 'queued');
  const failed = jobs.find(job => job.status === 'failed');
  if (!generator.enabled) return 'Generation is off.';
  if (generator.online === false) return 'Reconnecting to ComfyUI.';
  if (generator.phase && generator.phase !== 'Finished') return `${generator.phase}${generator.percent != null ? ' ' + generator.percent + '%' : ''}. New audio appears in Sounds.`;
  if (active.length) return `${active.length} request${active.length === 1 ? '' : 's'} waiting.`;
  if (failed) return 'The last request failed: ' + failed.error;
  return 'Ready.';
};

async function pollState() {
  try {
    const was = Boolean(app.state?.generator?.enabled);
    app.state = await api('/api/state');
    if (Boolean(app.state?.generator?.enabled) !== was) drawers.renderSounds();
    const status = $('#generation-status');
    if (status) status.textContent = app.generationStatus();
    await refreshLibrary();
  } catch {}
}

let librarySignature = '';
async function refreshLibrary(force = false) {
  const list = await api('/api/library');
  const signature = JSON.stringify(list.map(a => a.id + a.url));
  if (signature === librarySignature && !force) return;
  librarySignature = signature;
  app.library = list;
  engine.setLibrary(list);
  drawers.renderSounds();
}

async function loadSessions() {
  try {
    const result = await api('/api/sessions');
    app.sessions = result.sessions;
    app.serverSessions = true;
  } catch {
    app.serverSessions = false;
    app.sessions = [{id: '', name: 'Workbench'}];
  }
  if (!app.sessions.some(s => s.id === session)) app.sessions.push({id: session, name: app.project?.name || 'This session'});
}

// ---- keyboard -----------------------------------------------------------------------

window.addEventListener('keydown', event => {
  if (event.target.closest('input, textarea, select, [contenteditable]')) {
    if (event.key === 'Escape') event.target.blur();
    return;
  }
  if ($('dialog[open]')) return;
  const ctrl = event.ctrlKey || event.metaKey;
  const lower = event.key.toLowerCase();
  if (event.code === 'Space') {event.preventDefault(); if (!event.repeat) togglePlay(); return;}
  if (ctrl && lower === 'z') {event.preventDefault(); event.shiftKey ? redo() : undo(); return;}
  if (ctrl && lower === 'y') {event.preventDefault(); redo(); return;}
  if (ctrl && lower === 's') {event.preventDefault(); saveRemote(); return;}
  const editorOwns = app.focus === 'editor' && app.focusClip;
  if (editorOwns) {
    const found = findClip(app.project, app.focusClip);
    const pattern = found && app.project.patterns[found.clip.ref];
    const handler = pattern?.type === 'chops' ? chopEditor : pattern ? pianoRoll : null;
    if (handler?.keydown(event)) {event.preventDefault(); return;}
  }
  if (ctrl && lower === 'd') {event.preventDefault(); if (!editorOwns) duplicateSelection(); return;}
  if (ctrl && lower === 'c') {if (!editorOwns) copySelection(); return;}
  if (ctrl && lower === 'v') {event.preventDefault(); if (!editorOwns) paste(); return;}
  if (ctrl) return;
  if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    if (editorOwns) toast('Select notes or hits in the editor to delete them. To delete the clip, click it in the arrangement first.');
    else deleteSelection();
    return;
  }
  if (lower === 'l') {$('#loop').click(); return;}
  if (event.key === 'Home') {$('#stop').click(); return;}
  if (event.key === 'Escape') {app.select(null); closePopover(); return;}
  if (!editorOwns && app.focusClip) {
    // Slice and note keys still work when the arrangement has focus and a clip is open.
    const found = findClip(app.project, app.focusClip);
    const pattern = found && app.project.patterns[found.clip.ref];
    const handler = pattern?.type === 'chops' ? chopEditor : pattern ? pianoRoll : null;
    if (handler && /^[a-z;']$/.test(lower) && lower !== 'l' && handler.keydown(event)) event.preventDefault();
  }
});
window.addEventListener('keyup', event => {pianoRoll.keyup?.(event);});
document.addEventListener('change', event => {if (event.target.matches('select')) event.target.blur();}, true);
let resizeTimer;
window.addEventListener('resize', () => {clearTimeout(resizeTimer); resizeTimer = setTimeout(() => app.refresh(['editor']), 200);});

// ---- animation ----------------------------------------------------------------------

const meter = $('#meter');
const meterData = new Uint8Array(512);
let lastWidth = 0;
function animate() {
  const playing = app.isPlaying();
  const play = $('#play');
  play.classList.toggle('playing', playing);
  play.classList.toggle('loading', engine.mode === 'loading');
  play.setAttribute('aria-label', playing ? 'Stop' : engine.mode === 'loading' ? 'Loading sounds' : 'Play');
  const beat = playing ? engine.position() : app.playhead;
  if (playing && beat != null) {timeline.positionPlayhead(beat); timeline.follow(beat);}
  const shown = beat ?? 0;
  $('#clock-bar').textContent = `${Math.floor(shown / 4) + 1}.${Math.floor(shown % 4) + 1}`;
  $('#clock-time').textContent = formatTime(beatSeconds(shown, app.project.bpm));
  chopEditor.animate(playing ? beat : null);
  pianoRoll.animate(playing ? beat : null);
  if (engine.analyser) {
    engine.analyser.getByteTimeDomainData(meterData);
    let peak = 0;
    for (const value of meterData) peak = Math.max(peak, Math.abs(value - 128) / 128);
    const ctx = meter.getContext('2d');
    if (meter.width !== meter.clientWidth * 2) {meter.width = meter.clientWidth * 2; meter.height = meter.clientHeight * 2;}
    lastWidth = lastWidth * 0.82 + peak * 0.18 * (peak > lastWidth ? 5 : 1);
    lastWidth = Math.min(1, Math.max(peak, lastWidth * 0.94));
    ctx.clearRect(0, 0, meter.width, meter.height);
    ctx.fillStyle = lastWidth > 0.95 ? '#ff5d73' : '#58d6a0';
    ctx.fillRect(0, 0, meter.width * lastWidth, meter.height);
  }
  requestAnimationFrame(animate);
}

// ---- start --------------------------------------------------------------------------

function sameTracks(a, b) {
  try {return JSON.stringify(a?.tracks) === JSON.stringify(b?.tracks);} catch {return false;}
}

async function init() {
  try {
    const zoom = +localStorage.getItem('fracture-zoom');
    if (zoom) app.ui.zoom = zoom;
    const editorHeight = localStorage.getItem('fracture-editor-h');
    if (editorHeight) $('#studio').style.setProperty('--editor-h', editorHeight);
  } catch {}
  $('#zoom').value = Math.round(app.ui.zoom);
  let remote = null, presets = {}, offline = false;
  try {presets = await api('/note-presets.json');} catch {}
  try {remote = await api(projectUrl());} catch {offline = true;}
  let local = null, legacy = null;
  try {local = JSON.parse(localStorage.getItem(storageKey));} catch {}
  try {legacy = legacyKey && JSON.parse(localStorage.getItem(legacyKey));} catch {}
  app.serverStamp = remote?.updatedAt || 0;
  let project = remote ? migrate(remote, presets) : null;
  let fromBrowser = false;
  if (local?.version === 2 && (!project || (local.updatedAt || 0) > (project.updatedAt || 0))) {
    project = repair(local);
    fromBrowser = true;
  }
  if (!project) project = blankProject('New session');
  setProject(project);
  app.selectedTrack = project.tracks[0]?.id || null;
  const firstSection = project.sections[0];
  app.loop = firstSection ? {start: firstSection.start * 4, end: (firstSection.start + firstSection.length) * 4, on: false} : {start: 0, end: 16, on: false};
  try {await refreshLibrary(true);} catch {offline = true;}
  app.refresh(['all']);
  animate();
  if (offline) setSaveState('The server is not answering. Changes are kept in this browser.', true);
  else if (fromBrowser) {setSaveState('Restored newer changes from this browser'); persist();}
  else setSaveState('Saved');

  if (legacy && legacy.version === 1 && remote && !sameTracks(legacy, remote)) showLegacyBanner(legacy, presets);

  await loadSessions();
  reportProblems(await engine.prepare(app.project).catch(error => [error.message]));
  app.refresh(['lanes', 'editor']);
  setInterval(pollState, 8000);
  pollState();
}

function archiveLegacy() {
  try {
    localStorage.setItem(legacyKey + '-archived', localStorage.getItem(legacyKey));
    localStorage.removeItem(legacyKey);
  } catch {}
}

function showLegacyBanner(legacy, presets) {
  const banner = $('#banner');
  banner.hidden = false;
  banner.innerHTML = `<span>This browser still has an older copy of this session that is different from the one on the server.</span>
    <button type="button" class="secondary" data-a="open">Open the browser copy</button>
    <button type="button" class="text-button" data-a="keep">Keep the server copy</button>`;
  banner.onclick = event => {
    const action = event.target.closest('[data-a]')?.dataset.a;
    if (!action) return;
    if (action === 'open') {
      history.undo.push(app.checkpoint());
      setProject(migrate(legacy, presets));
      persist();
      app.refresh(['all']);
      engine.prepare(app.project).then(problems => {reportProblems(problems); app.refresh(['lanes']);});
      toast('Opened the browser copy. The server copy is one undo away.', {label: 'Undo', run: undo});
    }
    archiveLegacy();
    banner.hidden = true;
  };
}

init().catch(error => app.report(error));
