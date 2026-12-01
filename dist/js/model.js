// The project format (version 2) and helpers to create, migrate and query it.
//
// project = {version: 2, name, bpm, bars, key: {root, scale}, sections, chords, patterns, tracks, assetBpms, updatedAt}
// pattern = {id, type: 'chops', name, source, start, count, bars, steps[32]}
//         | {id, type: 'notes', name, instrument, bars, notes: [{pitch, beat, length, velocity}]}
// clip    = {id, ref, start, duration, phase, gain}            (plays a pattern, looping it to fill the clip)
//         | {id, asset, start, duration, offset, sourceDuration, gain, reverse}   (plays recorded audio)

import {blankSteps, cleanStep, STEPS} from './chopmath.js';
import {normalizeInstrument} from './instruments.js';

export const uid = () => (globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 12);

export const TRACK_COLORS = ['#ff5d73', '#ffa24c', '#ffd84d', '#58d6a0', '#59c3ff', '#a78bfa', '#f472b6', '#9ad1d4'];

export function patternBeats(pattern) {
  if (!pattern) return 8;
  return pattern.type === 'chops' ? STEPS / 4 : Math.max(1, pattern.bars) * 4;
}

export function newTrack(project, type, name, extra = {}) {
  const used = new Set(project.tracks.map(track => track.color));
  const color = TRACK_COLORS.find(value => !used.has(value)) || TRACK_COLORS[project.tracks.length % TRACK_COLORS.length];
  return {
    id: uid(), name, type, color,
    instrument: type === 'notes' ? 'piano' : undefined,
    gain: 0.8, pan: 0, filter: 20000, drive: 0, space: 0.12, echo: 0, mute: false, solo: false,
    clips: [], ...extra,
  };
}

export function newChopPattern(source, extra = {}) {
  return {id: uid(), type: 'chops', name: 'New chops', source, start: 0, count: 16, bars: 2, steps: blankSteps(), ...extra};
}

export function newNotePattern(instrument = 'piano', extra = {}) {
  return {id: uid(), type: 'notes', name: 'New notes', instrument, bars: 4, notes: [], ...extra};
}

export function blankProject(name = 'New session') {
  const project = {
    version: 2, name, bpm: 170, bars: 32, key: {root: 0, scale: 'major'},
    sections: [{id: uid(), name: 'Start', start: 0, length: 8}],
    chords: [], patterns: {}, tracks: [], assetBpms: {}, updatedAt: 0,
  };
  project.tracks.push(newTrack(project, 'drums', 'Drums', {gain: 0.9, space: 0.05}));
  project.tracks.push(newTrack(project, 'notes', 'Bass', {instrument: 'sub', space: 0}));
  project.tracks.push(newTrack(project, 'notes', 'Hook', {instrument: 'pluck', echo: 0.2, space: 0.2}));
  project.tracks.push(newTrack(project, 'notes', 'Keys', {instrument: 'piano', space: 0.25}));
  return project;
}

const NOTE_TRACK = /^(keys|bass|hook|lead|chords?|piano|bells?|melody|sparkle|fx|transitions?)$/i;

// Upgrade a version 1 project (one pattern or rendered phrase per clip) to version 2.
export function migrate(old, presets = {}) {
  if (!old || typeof old !== 'object') return null;
  if (old.version === 2) return repair(old);
  const project = {
    version: 2, name: old.name || 'Untitled session', bpm: old.bpm || 170, bars: old.bars || 16,
    key: {root: 9, scale: 'minor'}, sections: [], chords: [], patterns: {}, tracks: [],
    assetBpms: old.assetBpms || {}, updatedAt: 0, migratedFrom: 1,
  };
  const seen = new Map();
  const addPattern = (pattern) => {
    const {id: _ignored, name, ...body} = pattern;
    const key = JSON.stringify(body);
    if (seen.has(key)) return seen.get(key);
    const id = uid();
    project.patterns[id] = {id, name, ...body};
    seen.set(key, id);
    return id;
  };
  const secondsPerBeat = 60 / project.bpm;
  for (const track of old.tracks || []) {
    const next = {
      id: track.id || uid(), name: track.name || 'Track', color: track.color || TRACK_COLORS[project.tracks.length % 8],
      type: 'audio', instrument: undefined, gain: track.gain ?? 0.8, pan: track.pan || 0, filter: track.filter ?? 20000,
      drive: track.drive || 0, space: 0, echo: 0, mute: !!track.mute, solo: false, clips: [],
    };
    let chops = 0, notes = 0;
    for (const clip of track.clips || []) {
      const base = {id: clip.id || uid(), start: clip.start || 0, duration: clip.duration || 4, gain: clip.gain ?? 1};
      const melody = clip.melody || presets[clip.asset];
      if (clip.pattern) {
        const p = clip.pattern;
        const ref = addPattern({
          type: 'chops', name: clip.name || 'Chops', source: p.asset, start: p.start || 0, count: p.count || 16, bars: p.bars || 2,
          steps: Array.from({length: STEPS}, (_, i) => cleanStep(p.pattern?.[i])),
        });
        next.clips.push({...base, ref, phase: (clip.offset || 0) / secondsPerBeat});
        chops++;
      } else if (melody) {
        const ref = addPattern({
          type: 'notes', name: clip.name || 'Notes', instrument: normalizeInstrument(melody.instrument), bars: melody.bars || 2,
          notes: (melody.notes || []).map(n => ({pitch: n.pitch, beat: +n.beat.toFixed(4), length: n.length, velocity: n.velocity ?? 0.8})),
        });
        next.clips.push({...base, ref, phase: (clip.offset || 0) / secondsPerBeat});
        notes++;
      } else if (clip.asset) {
        next.clips.push({...base, asset: clip.asset, offset: clip.offset || 0, sourceDuration: clip.sourceDuration || 1, reverse: !!clip.reverse});
      }
    }
    next.type = chops ? 'drums' : notes ? 'notes' : next.clips.length ? 'audio' : NOTE_TRACK.test(next.name) ? 'notes' : 'audio';
    if (next.type === 'notes') next.instrument = 'piano';
    project.tracks.push(next);
  }
  project.sections = [{id: uid(), name: 'Session', start: 0, length: project.bars}];
  return repair(project);
}

// Fill in anything missing so the rest of the app can rely on the shape.
export function repair(project) {
  project.version = 2;
  project.key ||= {root: 0, scale: 'major'};
  project.sections ||= [];
  project.chords ||= [];
  project.patterns ||= {};
  project.assetBpms ||= {};
  project.tracks ||= [];
  project.bpm = Math.max(40, Math.min(320, +project.bpm || 170));
  project.bars = Math.max(4, Math.min(512, Math.round(+project.bars || 32)));
  for (const pattern of Object.values(project.patterns)) {
    if (pattern.type === 'chops') {
      pattern.steps = Array.from({length: STEPS}, (_, i) => cleanStep(pattern.steps?.[i]));
      pattern.count ||= 16; pattern.bars ||= 2; pattern.start ||= 0; pattern.tune = Math.max(-12, Math.min(12, Math.round(pattern.tune || 0)));
    } else {
      pattern.type = 'notes';
      pattern.instrument = normalizeInstrument(pattern.instrument);
      pattern.notes ||= []; pattern.bars ||= 4;
    }
  }
  for (const track of project.tracks) {
    track.id ||= uid();
    track.clips ||= [];
    track.type ||= 'audio';
    for (const key of ['gain', 'pan', 'filter', 'drive', 'space', 'echo']) {
      if (typeof track[key] !== 'number') track[key] = {gain: 0.8, filter: 20000}[key] ?? 0;
    }
    track.clips = track.clips.filter(clip => clip.asset || project.patterns[clip.ref]);
    for (const clip of track.clips) {
      clip.id ||= uid();
      clip.gain ??= 1;
      if (clip.ref) clip.phase ||= 0;
    }
  }
  return project;
}

export function findClip(project, clipId) {
  for (const track of project.tracks) {
    const clip = track.clips.find(item => item.id === clipId);
    if (clip) return {clip, track};
  }
  return null;
}

export function usesOf(project, patternId) {
  let count = 0;
  for (const track of project.tracks) for (const clip of track.clips) if (clip.ref === patternId) count++;
  return count;
}

export function chordAt(project, beat) {
  return project.chords.find(chord => beat >= chord.start && beat < chord.start + chord.length) || null;
}

export function sectionAt(project, beat) {
  return project.sections.find(section => beat >= section.start * 4 && beat < (section.start + section.length) * 4) || null;
}

export function lastBeat(project) {
  let end = 0;
  for (const track of project.tracks) for (const clip of track.clips) end = Math.max(end, clip.start + clip.duration);
  return end;
}

export function clonePattern(pattern) {
  return {...structuredClone(pattern), id: uid()};
}
