// Run with: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import {chopEvents, cleanStep, sliceStarts, STEPS} from '../dist/js/chopmath.js';
import {repair, patternBeats} from '../dist/js/model.js';
import {diatonicChords, chordName, inScale, scalePitches, stepInScale, keyName} from '../dist/js/theory.js';
import {stripTag, INSTRUMENTS, normalizeInstrument, pluckSamples, hasSamples} from '../dist/js/instruments.js';

test('a new hit chokes the one before it, and rolls split the remaining space', () => {
  const steps = Array(STEPS).fill(null);
  steps[0] = {slice: 0, length: 4};
  steps[2] = {slice: 2, length: 2, repeats: 4};
  const events = chopEvents(steps, 16);
  assert.equal(events[0].beats, 0.5);
  assert.equal(events.length, 5);
  assert.deepEqual(events.slice(1).map(e => e.beat), [0.5, 0.625, 0.75, 0.875]);
});

test('steps are cleaned to safe ranges', () => {
  assert.deepEqual(cleanStep({slice: 3.6, length: 0, repeats: 20, velocity: 9, pitch: 99}), {slice: 4, length: 1, repeats: 8, reverse: false, velocity: 1.25, pitch: 24});
  assert.equal(cleanStep(null), null);
});

test('slices snap to nearby hits and stay in order', () => {
  const starts = sliceStarts([{time: 0.012, strength: 1}, {time: 0.36, strength: 0.8}], 0, 1.4, 4, true);
  assert.equal(starts[0], 0.012);
  assert.equal(starts[1], 0.36);
  assert.equal(starts[2], 0.7);
  assert.ok(starts.every((value, i) => i === 0 || value > starts[i - 1]));
});

test('scales and chords follow the key', () => {
  const key = {root: 1, scale: 'major'};
  assert.equal(keyName(key), 'D♭ major');
  assert.deepEqual(diatonicChords(key).map(c => chordName(c, key)), ['D♭', 'E♭m', 'Fm', 'G♭', 'A♭', 'B♭m', 'C°']);
  assert.ok(scalePitches(key, 60, 72).every(p => inScale(p, key)));
  assert.equal(stepInScale(61, 2, key), 65);
  assert.equal(stepInScale(62, 1, key), 63);
});

test('a bare project is repaired into a usable session', () => {
  const project = repair({name: 'Empty', tracks: [{id: 't', name: 'Lead', type: 'notes', instrument: 'pluck', clips: []}]});
  assert.equal(project.version, 2);
  assert.ok(project.bpm >= 40 && project.bpm <= 320);
  assert.equal(project.tracks.length, 1);
  assert.ok(Array.isArray(project.sections));
  assert.equal(normalizeInstrument('not-an-instrument'), 'piano');
});

test('an ID3 tag in front of the audio is removed before decoding', () => {
  const tag = [0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 3, 1, 2, 3];
  const audio = [0xff, 0xfb, 0x90, 0x64];
  assert.deepEqual([...new Uint8Array(stripTag(new Uint8Array([...tag, ...audio]).buffer))], audio);
  assert.deepEqual([...new Uint8Array(stripTag(new Uint8Array(audio).buffer))], audio);
});

test('only the piano needs samples; every other sound is synthesized', () => {
  for (const id of Object.keys(INSTRUMENTS)) assert.equal(hasSamples(id), id === 'piano', id);
});

test('the hollow guitar and electric bass are in tune', () => {
  for (const rate of [44100, 48000]) {
    for (const [kind, low, high] of [['hollow', 40, 88], ['ebass', 28, 60]]) {
      for (let pitch = low; pitch <= high; pitch += 4) {
        const data = pluckSamples(rate, kind, pitch, 1);
        const start = Math.round(0.15 * rate), size = Math.round(0.25 * rate);
        const period = rate / (440 * 2 ** ((pitch - 69) / 12));
        const r = lag => {let sum = 0; for (let i = start; i < start + size; i++) sum += data[i] * data[i + lag]; return sum;};
        let best = -Infinity, at = 0;
        for (let lag = Math.floor(period * 0.8); lag <= Math.ceil(period * 1.2); lag++) {const v = r(lag); if (v > best) {best = v; at = lag;}}
        const y0 = r(at - 1), y1 = r(at), y2 = r(at + 1);
        const cents = 1200 * Math.log2(period / (at + 0.5 * (y0 - y2) / (y0 - 2 * y1 + y2)));
        assert.ok(Math.abs(cents) < 3, `${kind} ${pitch} at ${rate} Hz is ${cents.toFixed(1)} cents off`);
      }
    }
  }
});
