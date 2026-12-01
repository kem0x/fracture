// Keys, scales and chords. Pitches are MIDI numbers; pitch classes are 0–11 with C = 0.

export const SHARPS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const FLATS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

export const SCALES = {
  major: {name: 'major', steps: [0, 2, 4, 5, 7, 9, 11]},
  minor: {name: 'minor', steps: [0, 2, 3, 5, 7, 8, 10]},
  dorian: {name: 'dorian', steps: [0, 2, 3, 5, 7, 9, 10]},
  mixolydian: {name: 'mixolydian', steps: [0, 2, 4, 5, 7, 9, 10]},
  majorPentatonic: {name: 'major pentatonic', steps: [0, 2, 4, 7, 9]},
  minorPentatonic: {name: 'minor pentatonic', steps: [0, 3, 5, 7, 10]},
};

// Keys that are conventionally written with flats.
const FLAT_MAJOR = new Set([5, 10, 3, 8, 1, 6]);
const FLAT_MINOR = new Set([2, 7, 0, 5, 10, 3]);

export function usesFlats(key) {
  const minorish = ['minor', 'dorian', 'minorPentatonic'].includes(key.scale);
  return (minorish ? FLAT_MINOR : FLAT_MAJOR).has(key.root);
}

export function pcName(pc, key) {
  return (key && usesFlats(key) ? FLATS : SHARPS)[((pc % 12) + 12) % 12];
}

export function noteName(pitch, key) {
  return pcName(pitch, key) + (Math.floor(pitch / 12) - 1);
}

export function keyName(key) {
  return pcName(key.root, key) + ' ' + (SCALES[key.scale]?.name || key.scale);
}

export function scalePcs(key) {
  return (SCALES[key.scale] || SCALES.major).steps.map(step => (key.root + step) % 12);
}

export function inScale(pitch, key) {
  return scalePcs(key).includes(((pitch % 12) + 12) % 12);
}

// The in-key pitches between low and high, inclusive, ascending.
export function scalePitches(key, low, high) {
  const pcs = new Set(scalePcs(key));
  const list = [];
  for (let pitch = low; pitch <= high; pitch++) if (pcs.has(pitch % 12)) list.push(pitch);
  return list;
}

// Move a pitch by a number of scale steps. Off-scale pitches first snap down into the scale.
export function stepInScale(pitch, steps, key) {
  const list = scalePitches(key, 0, 127);
  let index = list.findIndex(value => value >= pitch);
  if (index < 0) index = list.length - 1;
  if (list[index] !== pitch && steps > 0) index -= 1;
  return list[Math.max(0, Math.min(list.length - 1, index + steps))];
}

export function snapToScale(pitch, key) {
  if (inScale(pitch, key)) return pitch;
  return inScale(pitch - 1, key) ? pitch - 1 : pitch + 1;
}

export const QUALITIES = {
  maj: {suffix: '', intervals: [0, 4, 7]},
  min: {suffix: 'm', intervals: [0, 3, 7]},
  dim: {suffix: '°', intervals: [0, 3, 6]},
  aug: {suffix: '+', intervals: [0, 4, 8]},
  sus2: {suffix: 'sus2', intervals: [0, 2, 7]},
  sus4: {suffix: 'sus4', intervals: [0, 5, 7]},
  maj7: {suffix: 'maj7', intervals: [0, 4, 7, 11]},
  min7: {suffix: 'm7', intervals: [0, 3, 7, 10]},
  dom7: {suffix: '7', intervals: [0, 4, 7, 10]},
  m7b5: {suffix: 'm7♭5', intervals: [0, 3, 6, 10]},
  add9: {suffix: 'add9', intervals: [0, 4, 7, 14]},
};

export function chordName(chord, key) {
  if (!chord) return '';
  return pcName(chord.root, key) + (QUALITIES[chord.quality]?.suffix ?? '');
}

export function chordPcs(chord) {
  return (QUALITIES[chord.quality] || QUALITIES.maj).intervals.map(value => (chord.root + value) % 12);
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

// The diatonic triads and sevenths built on each degree of a seven-note scale.
export function diatonicChords(key, sevenths = false) {
  const steps = (SCALES[key.scale] || SCALES.major).steps;
  if (steps.length !== 7) return diatonicChords({root: key.root, scale: key.scale.startsWith('minor') ? 'minor' : 'major'}, sevenths);
  return steps.map((_, degree) => {
    const at = offset => steps[(degree + offset) % 7] + (degree + offset >= 7 ? 12 : 0) - steps[degree];
    const third = at(2), fifth = at(4), seventh = at(6);
    let quality = third === 4 ? (fifth === 8 ? 'aug' : 'maj') : (fifth === 6 ? 'dim' : 'min');
    if (sevenths) {
      if (quality === 'maj') quality = seventh === 11 ? 'maj7' : 'dom7';
      else if (quality === 'min') quality = 'min7';
      else if (quality === 'dim') quality = 'm7b5';
    }
    const minorish = ['min', 'min7', 'dim', 'm7b5'].includes(quality);
    let roman = ROMAN[degree];
    if (minorish) roman = roman.toLowerCase();
    if (quality === 'dim' || quality === 'm7b5') roman += '°';
    return {root: (key.root + steps[degree]) % 12, quality, roman, degree};
  });
}

// A close voicing of a chord near a target register.
export function voiceChord(chord, around = 60) {
  const intervals = (QUALITIES[chord.quality] || QUALITIES.maj).intervals;
  let root = around - 6 + ((chord.root - (around - 6)) % 12 + 12) % 12;
  return intervals.map(value => root + value);
}

export const midiToFrequency = pitch => 440 * 2 ** ((pitch - 69) / 12);
