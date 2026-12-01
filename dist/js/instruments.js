// Instruments for note clips. The grand piano is the full Salamander multisample set
// (a sample every minor third, so no note is stretched more than a semitone and a half).
// The others are small synths that are always in tune and cut through a busy break.

import {midiToFrequency} from './theory.js';

export const INSTRUMENTS = {
  piano: {name: 'Grand piano', low: 33, high: 96, center: 60, color: 'warm'},
  bell: {name: 'Glass bell', low: 60, high: 100, center: 76},
  softBell: {name: 'Soft FM bell', low: 53, high: 96, center: 69},
  pluck: {name: 'Candy pluck', low: 48, high: 96, center: 72},
  hollow: {name: 'Hollow guitar', low: 40, high: 88, center: 64},
  accordion: {name: 'Accordion', low: 48, high: 89, center: 69},
  chip: {name: 'Chip lead', low: 55, high: 96, center: 72},
  supersaw: {name: 'Supersaw', low: 48, high: 96, center: 72},
  sub: {name: 'Sub bass', low: 24, high: 55, center: 36},
  ebass: {name: 'Electric bass', low: 28, high: 60, center: 40},
  growl: {name: 'Growl bass', low: 28, high: 64, center: 43},
  reese: {name: 'Reese bass', low: 28, high: 59, center: 41},
  air: {name: 'Air pad', low: 45, high: 89, center: 65},
  tambourine: {name: 'Tambourine', low: 48, high: 84, center: 60},
  swell: {name: 'Reverse swell', low: 40, high: 88, center: 64},
};

export const instrumentName = id => INSTRUMENTS[id]?.name || INSTRUMENTS.piano.name;

export function normalizeInstrument(id) {
  if (id === 'bass') return 'piano';
  return INSTRUMENTS[id] ? id : 'piano';
}

// Drop an ID3v2 tag before decoding. Some copies of the samples carry a large tag
// (for example provenance metadata added on the way to your computer) that stricter
// decoders refuse.
export function stripTag(bytes) {
  const u = new Uint8Array(bytes);
  if (u.length > 10 && u[0] === 0x49 && u[1] === 0x44 && u[2] === 0x33) {
    const size = ((u[6] & 0x7f) << 21) | ((u[7] & 0x7f) << 14) | ((u[8] & 0x7f) << 7) | (u[9] & 0x7f);
    const end = 10 + size + ((u[5] & 0x10) ? 10 : 0);
    if (end < u.length) return bytes.slice(end);
  }
  return bytes.slice(0);
}

// decodeAudioData consumes its buffer, so each attempt gets its own copy.
export async function decodeBytes(context, bytes) {
  try {
    return await context.decodeAudioData(stripTag(bytes));
  } catch (first) {
    try {return await context.decodeAudioData(bytes.slice(0));} catch {throw first;}
  }
}

// Sample-based instruments other than the piano: add a name here and in INSTRUMENTS, and put its
// manifest.json (plus files or a bundle) in dist/instruments/<name>/. None ship with Fracture.
const recordedInstruments = new Set();
export const hasSamples = instrument => instrument === 'piano' || recordedInstruments.has(instrument);

export async function loadSampleBank(context, instrument, fetcher = fetch) {
  const root = '/instruments/' + instrument + '/';
  const found = await fetcher(root + 'manifest.json', {cache: 'no-cache'});
  if (!found.ok) {
    throw new Error(instrument === 'piano'
      ? 'The piano samples are not installed. Run "python3 tools/fetch_piano.py", then reload.'
      : 'The samples for ' + instrumentName(instrument) + ' are not installed.');
  }
  const manifest = await found.json();
  let bundle = null;
  if (manifest.bundle) {
    try {
      const response = await fetcher(root + manifest.bundle);
      if (response.ok) bundle = await response.arrayBuffer();
    } catch {}
  }
  const single = async sample => {
    if (!sample.file) throw new Error('missing');
    const response = await fetcher(root + sample.file);
    if (!response.ok) throw new Error('missing');
    return decodeBytes(context, await response.arrayBuffer());
  };
  const loaded = await Promise.all(manifest.samples.map(async sample => {
    try {
      const buffer = bundle && sample.length
        ? await decodeBytes(context, bundle.slice(sample.offset, sample.offset + sample.length)).catch(() => single(sample))
        : await single(sample);
      return {midi:sample.midi, velocity:sample.velocity, tuning:sample.tuning, buffer};
    } catch {
      return null;   // the nearest other sample covers this note
    }
  }));
  const samples = loaded.filter(Boolean).sort((a, b) => a.midi - b.midi);
  if (!samples.length) throw new Error('This browser could not decode ' + instrumentName(instrument) + '.');
  return samples;
}

export const loadPiano = (context, fetcher = fetch) => loadSampleBank(context, 'piano', fetcher);

// Let a note ring out from wherever its envelope is at note-off.
function release(param, at, level, tau) {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(at);
  else {param.cancelScheduledValues(at); param.setValueAtTime(level, at);}
  param.setTargetAtTime(0, at, tau);
}

function finish(nodes, stopAt) {
  const sources = nodes.filter(node => node.stop);
  sources.forEach(node => node.stop(stopAt));
  const last = sources[sources.length - 1];
  if (last) last.onended = () => nodes.forEach(node => {try {node.disconnect();} catch {}});
  return sources;
}

const pulseCache = new WeakMap();
function pulseWave(context) {
  if (!pulseCache.has(context)) {
    const size = 64, real = new Float32Array(size), imag = new Float32Array(size), duty = 0.25;
    for (let n = 1; n < size; n++) real[n] = (2 / (n * Math.PI)) * Math.sin(n * Math.PI * duty);
    pulseCache.set(context, context.createPeriodicWave(real, imag));
  }
  return pulseCache.get(context);
}

const curveCache = new Map();
function softClip(amount) {
  if (!curveCache.has(amount)) {
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = i / (curve.length - 1) * 2 - 1;
      curve[i] = Math.tanh(x * amount) / Math.tanh(amount);
    }
    curveCache.set(amount, curve);
  }
  return curveCache.get(amount);
}

// Schedule one note. Returns the sources so the engine can stop them early.
// ---- Plucked strings (hollow guitar, electric bass) ----
// A Karplus-Strong string, computed once per pitch and stored. The loop delay is split into a
// whole number of samples plus a fractional all-pass delay, so every note is exactly in tune.
// The guitar's hollow body and the bass's tone are baked in with a few filters.

function biquad(type, freq, q, gainDb, rate) {
  const w = 2 * Math.PI * freq / rate, cos = Math.cos(w), alpha = Math.sin(w) / (2 * q);
  const A = Math.pow(10, (gainDb || 0) / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'lowpass') {b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = b0; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;}
  else if (type === 'highpass') {b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = b0; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;}
  else {b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;}
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

function filterInPlace(data, [b0, b1, b2, a1, a2]) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y; data[i] = y;
  }
}

const STRINGS = {
  hollow: {seconds: 2.2, bright: [0.32, 0.58], pick: 0.17, level: 0.17,
    t60: pitch => Math.max(0.9, Math.min(3.2, 3.2 - (pitch - 40) * 0.045)),
    body: [['highpass', 70, 0.7, 0], ['peaking', 105, 1.1, 4], ['peaking', 230, 1.4, 2.5], ['peaking', 2400, 1, 2], ['lowpass', 4200, 0.7, 0]]},
  ebass: {seconds: 1.8, bright: [0.42, 0.7], pick: 0.22, level: 0.21,
    t60: () => 2.0,
    body: [['highpass', 35, 0.7, 0], ['peaking', 80, 1, 3], ['peaking', 750, 1, 2.5], ['lowpass', 2000, 0.7, 0]]},
};

export function pluckSamples(rate, kind, pitch, bucket = 1) {
  const spec = STRINGS[kind];
  const f = midiToFrequency(pitch);
  const length = Math.ceil(spec.seconds * rate);
  const out = new Float32Array(length);
  // The two-sample average below reads the next (newer) sample, so the loop is N - 0.5 samples
  // long before the all-pass adds the fraction: N + frac must equal the period + 0.5.
  let N = Math.floor(rate / f + 0.5), frac = rate / f + 0.5 - N;
  if (frac < 0.1) {N -= 1; frac += 1;}
  const C = (1 - frac) / (1 + frac);
  const loss = Math.pow(10, -3 / (spec.t60(pitch) * f));
  // Excitation: seeded noise, smoothed by how hard the string is picked, then a comb for the pick position.
  let seed = (pitch * 9973 + (kind === 'ebass' ? 7 : 3) + bucket * 101) % 2147483647 || 1;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;
  const line = new Float32Array(N), a = spec.bright[bucket] ?? spec.bright[1];
  let lp = 0;
  for (let i = 0; i < N; i++) {lp += a * (rand() - lp); line[i] = lp;}
  const P = Math.max(1, Math.round(spec.pick * N)), shaped = new Float32Array(N);
  for (let i = 0; i < N; i++) shaped[i] = line[i] - (i >= P ? line[i - P] : 0);
  let mean = 0; for (let i = 0; i < N; i++) mean += shaped[i]; mean /= N;
  for (let i = 0; i < N; i++) line[i] = shaped[i] - mean;
  let idx = 0, x1 = 0, y1 = 0;
  for (let n = 0; n < length; n++) {
    const a0 = line[idx], a1 = line[idx + 1 < N ? idx + 1 : 0];
    out[n] = a0;
    const avg = loss * 0.5 * (a0 + a1);
    const ap = C * avg + x1 - C * y1; x1 = avg; y1 = ap;
    line[idx] = ap;
    idx = idx + 1 < N ? idx + 1 : 0;
  }
  for (const [type, freq, q, gain] of spec.body) filterInPlace(out, biquad(type, Math.min(freq, rate * 0.45), q, gain, rate));
  // Same loudness for every pitch, measured over the first 0.3 s; fade the very end.
  const window = Math.min(length, Math.round(0.3 * rate));
  let sum = 0; for (let i = 0; i < window; i++) sum += out[i] * out[i];
  let peak = 0; for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const scale = Math.min(spec.level / Math.max(1e-6, Math.sqrt(sum / window)), 0.9 / Math.max(1e-6, peak));
  const fade = Math.round(0.05 * rate);
  for (let i = 0; i < length; i++) out[i] *= scale * (i > length - fade ? (length - i) / fade : 1);
  return out;
}

const stringCache = new Map();
function stringBuffer(rate, kind, pitch, bucket) {
  const key = `${kind}|${rate}|${pitch}|${bucket}`;
  let buffer = stringCache.get(key);
  if (buffer) {stringCache.delete(key); stringCache.set(key, buffer); return buffer;}
  const data = pluckSamples(rate, kind, pitch, bucket);
  buffer = new AudioBuffer({length: data.length, sampleRate: rate, numberOfChannels: 1});
  buffer.copyToChannel(data, 0);
  stringCache.set(key, buffer);
  if (stringCache.size > 160) stringCache.delete(stringCache.keys().next().value);
  return buffer;
}

let noiseCache = null;
function noiseBuffer(rate) {
  if (noiseCache?.sampleRate === rate) return noiseCache;
  const data = new Float32Array(rate);
  let seed = 12345;
  for (let i = 0; i < data.length; i++) data[i] = (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;
  noiseCache = new AudioBuffer({length: data.length, sampleRate: rate, numberOfChannels: 1});
  noiseCache.copyToChannel(data, 0);
  return noiseCache;
}

export function playNote(context, destination, instrument, pitch, time, duration, velocity, bank) {
  const v = Math.max(0.05, Math.min(1.2, velocity ?? 0.8));
  const end = time + Math.max(0.02, duration);
  const f = midiToFrequency(pitch);

  if (recordedInstruments.has(instrument)) {
    const samples = bank[instrument];
    if (!samples?.length) return [];
    const distance = sample => Math.abs(sample.midi-pitch)*2 + Math.abs(sample.velocity-v);
    const sample = samples.reduce((best, current) => distance(current)<distance(best) ? current : best);
    const source = context.createBufferSource();
    source.buffer = sample.buffer;
    source.playbackRate.value = instrument === 'handPerc'
      ? 1 : 2 ** ((pitch-sample.midi)/12) * (sample.tuning ?? 1);
    const amp = context.createGain();
    const level = (instrument === 'archtopMic' ? .47 : .66) * (.18 + .82*v)**1.42;
    const attack = Math.min(.002, duration/6);
    amp.gain.setValueAtTime(0,time);
    amp.gain.linearRampToValueAtTime(level,time+attack);
    const tau = instrument === 'roundBass' ? .032 : instrument === 'handPerc' ? .077 : .046;
    release(amp.gain,end,level,tau);
    source.connect(amp).connect(destination);
    source.start(time);
    return finish([source,amp],end+tau*6);
  }

  if (instrument === 'piano' || !INSTRUMENTS[instrument]) {
    const samples = bank.piano;
    if (!samples?.length) return [];
    let nearest = samples[0];
    for (const sample of samples) if (Math.abs(sample.midi - pitch) < Math.abs(nearest.midi - pitch)) nearest = sample;
    const source = context.createBufferSource();
    source.buffer = nearest.buffer;
    source.playbackRate.value = 2 ** ((pitch - nearest.midi) / 12);
    const tone = context.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = Math.min(20000, 1400 + 17000 * v ** 1.7);
    tone.Q.value = 0.4;
    const pan = context.createStereoPanner();
    pan.pan.value = Math.max(-0.3, Math.min(0.3, (pitch - 62) / 60));
    const amp = context.createGain();
    const level = 0.62 * (0.18 + 0.82 * v) ** 1.5;
    amp.gain.setValueAtTime(level, time);
    release(amp.gain, end, level, 0.11);
    source.connect(tone).connect(pan).connect(amp).connect(destination);
    source.start(time);
    return finish([source, tone, pan, amp], end + 0.55);
  }

  if (instrument === 'bell') {
    const carrier = context.createOscillator(), modulator = context.createOscillator(), shimmer = context.createOscillator();
    carrier.frequency.value = f;
    modulator.frequency.value = f * 4;
    shimmer.frequency.value = f * 2;
    const depth = context.createGain();
    depth.gain.setValueAtTime(f * 2.4 * v, time);
    depth.gain.setTargetAtTime(f * 0.12, time, 0.22);
    modulator.connect(depth).connect(carrier.frequency);
    const shimmerAmp = context.createGain();
    shimmerAmp.gain.setValueAtTime(0.16 * v, time);
    shimmerAmp.gain.setTargetAtTime(0, time, 0.18);
    const amp = context.createGain();
    const level = 0.26 * (0.25 + 0.75 * v);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + 0.002);
    amp.gain.setTargetAtTime(level * 0.02, time + 0.002, 0.7);
    const held = Math.min(1, Math.exp(-(end - time) / 0.7)) * level + level * 0.02;
    release(amp.gain, end, held, 0.12);
    carrier.connect(amp); shimmer.connect(shimmerAmp).connect(amp);
    amp.connect(destination);
    [carrier, modulator, shimmer].forEach(osc => osc.start(time));
    return finish([carrier, modulator, shimmer, depth, shimmerAmp, amp], end + 0.8);
  }

  if (instrument === 'softBell') {
    const carrier = context.createOscillator();
    const modulator = context.createOscillator();
    const depth = context.createGain();
    const amp = context.createGain();
    carrier.frequency.value = f;
    modulator.frequency.value = 2 * f;
    const attack = Math.min(0.014, duration * 0.35);
    const level = 0.205 * (0.29 + 0.71 * v);
    depth.gain.setValueAtTime(f * 0.7 * v, time);
    depth.gain.setTargetAtTime(f * 0.045, time, 0.08);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + attack);
    amp.gain.setTargetAtTime(level * 0.07, time + attack, 0.29);
    const held = level * (0.07 + 0.93 * Math.exp(-Math.max(0, end - time - attack) / 0.29));
    release(amp.gain, end, held, 0.07);
    modulator.connect(depth).connect(carrier.frequency);
    carrier.connect(amp).connect(destination);
    modulator.start(time);
    carrier.start(time);
    return finish([carrier, modulator, depth, amp], end + 0.42);
  }

  if (instrument === 'pluck') {
    const a = context.createOscillator(), b = context.createOscillator();
    a.type = b.type = 'sawtooth';
    a.frequency.value = b.frequency.value = f;
    a.detune.value = -7; b.detune.value = 7;
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass'; filter.Q.value = 2.2;
    const top = Math.min(16000, f * 10 + 5000 * v);
    filter.frequency.setValueAtTime(top, time);
    filter.frequency.setTargetAtTime(Math.min(top, f * 2.2 + 500), time, 0.09);
    const amp = context.createGain();
    const level = 0.17 * (0.3 + 0.7 * v);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + 0.003);
    amp.gain.setTargetAtTime(level * 0.22, time + 0.003, 0.22);
    const held = level * (0.22 + 0.78 * Math.exp(-(end - time) / 0.22));
    release(amp.gain, end, held, 0.05);
    a.connect(filter); b.connect(filter);
    filter.connect(amp).connect(destination);
    a.start(time); b.start(time);
    return finish([a, b, filter, amp], end + 0.4);
  }

  if (instrument === 'chip') {
    const osc = context.createOscillator();
    osc.setPeriodicWave(pulseWave(context));
    osc.frequency.value = f;
    const vibrato = context.createOscillator(), vibratoDepth = context.createGain();
    vibrato.frequency.value = 5.6;
    vibratoDepth.gain.setValueAtTime(0, time);
    vibratoDepth.gain.setValueAtTime(0, time + 0.16);
    vibratoDepth.gain.linearRampToValueAtTime(14, time + 0.4);
    vibrato.connect(vibratoDepth).connect(osc.detune);
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass'; filter.frequency.value = 8000;
    const amp = context.createGain();
    const level = 0.13 * (0.35 + 0.65 * v);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + 0.002);
    amp.gain.setTargetAtTime(level * 0.7, time + 0.002, 0.08);
    release(amp.gain, end, level * 0.7, 0.025);
    osc.connect(filter).connect(amp).connect(destination);
    osc.start(time); vibrato.start(time);
    return finish([osc, vibrato, vibratoDepth, filter, amp], end + 0.25);
  }

  if (instrument === 'sub') {
    const fundamental = context.createOscillator(), octave = context.createOscillator();
    fundamental.frequency.value = f;
    octave.frequency.value = f * 2;
    const octaveAmp = context.createGain(); octaveAmp.gain.value = 0.22;
    const shaper = context.createWaveShaper(); shaper.curve = softClip(1.8);
    const filter = context.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 900;
    const amp = context.createGain();
    const level = 0.25 * (0.4 + 0.6 * v);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + 0.005);
    release(amp.gain, end, level, 0.03);
    fundamental.connect(shaper); octave.connect(octaveAmp).connect(shaper);
    shaper.connect(filter).connect(amp).connect(destination);
    fundamental.start(time); octave.start(time);
    return finish([fundamental, octave, octaveAmp, shaper, filter, amp], end + 0.25);
  }

  if (instrument === 'hollow' || instrument === 'ebass') {
    // The pluck is in the stored buffer; here it only gets its level and a damped release.
    const bucket = v > 0.75 ? 1 : 0;
    const source = context.createBufferSource();
    source.buffer = stringBuffer(context.sampleRate, instrument, Math.round(pitch), bucket);
    const amp = context.createGain();
    const level = (instrument === 'ebass' ? 1 : 0.9) * (0.35 + 0.65 * v);
    amp.gain.setValueAtTime(level, time);
    release(amp.gain, end, level, instrument === 'ebass' ? 0.03 : 0.05);
    source.connect(amp).connect(destination);
    source.start(time);
    return finish([source, amp], Math.min(end + 0.35, time + source.buffer.duration));
  }

  if (instrument === 'accordion') {
    // Three reeds tuned slightly apart (the "musette" sound), shaped by two reed formants.
    const reeds = [-13, 0, 13].map(cents => {
      const osc = context.createOscillator();
      osc.type = 'sawtooth'; osc.frequency.value = f; osc.detune.value = cents;
      return osc;
    });
    const low = context.createBiquadFilter(); low.type = 'highpass'; low.frequency.value = 160;
    const formant = context.createBiquadFilter(); formant.type = 'peaking';
    formant.frequency.value = 1150; formant.Q.value = 1.3; formant.gain.value = 7;
    const formant2 = context.createBiquadFilter(); formant2.type = 'peaking';
    formant2.frequency.value = 2700; formant2.Q.value = 2; formant2.gain.value = 4;
    const top = context.createBiquadFilter(); top.type = 'lowpass'; top.frequency.value = 5200; top.Q.value = 0.7;
    const amp = context.createGain();
    const level = 0.05 * (0.4 + 0.6 * v);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + 0.012);
    release(amp.gain, end, level, 0.06);
    reeds.forEach(osc => {osc.connect(low); osc.start(time);});
    low.connect(formant).connect(formant2).connect(top).connect(amp).connect(destination);
    return finish([...reeds, low, formant, formant2, top, amp], end + 0.4);
  }

  if (instrument === 'tambourine') {
    // Filtered noise for the shake and three quick metallic partials for the jingles.
    // Higher notes sound brighter; longer notes ring longer.
    const shift = Math.max(-12, Math.min(24, pitch - 60));
    const tau = Math.max(0.02, Math.min(0.12, (end - time) * 0.35));
    const source = context.createBufferSource();
    source.buffer = noiseBuffer(context.sampleRate);
    const high = context.createBiquadFilter(); high.type = 'highpass'; high.frequency.value = 5000;
    const band = context.createBiquadFilter(); band.type = 'bandpass';
    band.frequency.value = 8200 * Math.pow(2, shift / 24); band.Q.value = 0.9;
    const amp = context.createGain();
    const level = 0.5 * (0.3 + 0.7 * v);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + 0.0015);
    amp.gain.setTargetAtTime(0, time + 0.003, tau);
    source.connect(high).connect(band).connect(amp).connect(destination);
    const offset = ((Math.round(pitch) * 131 + Math.round(time * 1000)) % 900) / 1000;
    source.start(time, offset);
    const nodes = [high, band, amp];
    [5400, 7300, 9600].forEach((hz, i) => {
      const osc = context.createOscillator();
      osc.type = 'sine'; osc.frequency.value = hz * Math.pow(2, shift / 36);
      const ring = context.createGain();
      ring.gain.setValueAtTime(0, time);
      ring.gain.linearRampToValueAtTime(0.03 * (0.3 + 0.7 * v) / (i + 1), time + 0.001);
      ring.gain.setTargetAtTime(0, time + 0.002, tau * 0.8);
      osc.connect(ring).connect(destination);
      osc.start(time);
      nodes.push(osc, ring);
    });
    return finish([...nodes, source], time + tau * 7 + 0.02);
  }

  if (instrument === 'supersaw') {
    // Six detuned saws spread across the stereo field. They all start in phase, so each stab
    // hits hardest right on its start; the detune then spreads them out into the wide sound.
    // (Starting them a hair apart made the stack swell up about 75 ms late, behind the beat.)
    const spread = [-28, -16, -6, 6, 16, 28];
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass'; filter.Q.value = 0.7;
    const top = Math.min(16000, 4500 + 9000 * v);
    filter.frequency.setValueAtTime(top, time);
    filter.frequency.setTargetAtTime(Math.max(2500, top * 0.55), time, 0.12);
    const low = context.createBiquadFilter();
    low.type = 'highpass'; low.frequency.value = 180;
    const amp = context.createGain();
    const level = 0.055 * (0.35 + 0.65 * v);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + 0.004);
    amp.gain.setTargetAtTime(level * 0.72, time + 0.004, 0.1);
    const held = level * (0.72 + 0.28 * Math.exp(-(end - time) / 0.1));
    release(amp.gain, end, held, 0.07);
    const nodes = [];
    spread.forEach((cents, i) => {
      const osc = context.createOscillator();
      osc.type = 'sawtooth'; osc.frequency.value = f; osc.detune.value = cents;
      const pan = context.createStereoPanner();
      pan.pan.value = (i % 2 ? 1 : -1) * (0.3 + 0.45 * Math.abs(cents) / 28);
      osc.connect(pan).connect(filter);
      osc.start(time);
      nodes.push(osc, pan);
    });
    filter.connect(low).connect(amp).connect(destination);
    return finish([...nodes, filter, low, amp], end + 0.4);
  }

  if (instrument === 'growl') {
    // Three saws a few cents apart beat against each other; a resonant filter opens across
    // each note, so long notes growl and short ones bark. Kept above the sub's range.
    const oscs = [-14, 0, 14].map(cents => {
      const osc = context.createOscillator();
      osc.type = 'sawtooth'; osc.frequency.value = f; osc.detune.value = cents;
      return osc;
    });
    const grit = context.createWaveShaper(); grit.curve = softClip(2.2);
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass'; filter.Q.value = 4.5;
    const closed = 180 + f, open = Math.min(3200, f * 12 + 900 * v);
    filter.frequency.setValueAtTime(closed, time);
    filter.frequency.setTargetAtTime(open, time, Math.max(0.03, (end - time) * 0.35));
    const low = context.createBiquadFilter();
    low.type = 'highpass'; low.frequency.value = 75;
    const amp = context.createGain();
    const level = 0.1 * (0.4 + 0.6 * v);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + 0.008);
    release(amp.gain, end, level, 0.05);
    oscs.forEach(osc => {osc.connect(grit); osc.start(time);});
    grit.connect(filter).connect(low).connect(amp).connect(destination);
    return finish([...oscs, grit, filter, low, amp], end + 0.3);
  }

  if (instrument === 'reese') {
    const [left, right] = [-21, 21].map(cents => {
      const osc = context.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = f;
      osc.detune.value = cents;
      return osc;
    });
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 1.45;
    filter.frequency.setValueAtTime(380 + v * 150, time);
    filter.frequency.setTargetAtTime(820 + v * 850, time, 0.11);
    const highpass = context.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 82;
    const grit = context.createWaveShaper();
    grit.curve = softClip(1.5);
    const amp = context.createGain();
    const level = 0.15 * (0.4 + 0.6 * v);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + 0.018);
    release(amp.gain, end, level, 0.035);
    [left, right].forEach(osc => {
      osc.connect(filter);
      osc.start(time);
    });
    filter.connect(grit).connect(highpass).connect(amp).connect(destination);
    return finish([left, right, filter, grit, highpass, amp], end + 0.24);
  }

  if (instrument === 'air') {
    const amp = context.createGain();
    const level = 0.075 * (0.3 + 0.7 * v);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + Math.min(0.23, duration * 0.3));
    release(amp.gain, end, level, 0.15);
    const nodes = [];
    [-8, 8].forEach((cents, index) => {
      const voice = context.createOscillator();
      const overtone = context.createOscillator();
      const tone = context.createGain();
      const pan = context.createStereoPanner();
      voice.type = 'triangle';
      voice.frequency.value = f;
      voice.detune.value = cents;
      overtone.frequency.value = f * 2;
      overtone.detune.value = cents * 1.3;
      tone.gain.value = 0.11;
      pan.pan.value = index ? 0.67 : -0.67;
      voice.connect(pan).connect(amp);
      overtone.connect(tone).connect(pan);
      voice.start(time);
      overtone.start(time);
      nodes.push(voice, overtone, tone, pan);
    });
    const highpass = context.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 205;
    amp.connect(highpass).connect(destination);
    return finish([...nodes, amp, highpass], end + 0.7);
  }

  // Reverse swell: rises across the whole note and stops dead on the next downbeat.
  const a = context.createOscillator(), b = context.createOscillator(), low = context.createOscillator();
  a.type = b.type = 'sawtooth';
  a.frequency.value = b.frequency.value = f;
  low.frequency.value = f / 2;
  a.detune.value = -12; b.detune.value = 12;
  const filter = context.createBiquadFilter();
  filter.type = 'lowpass'; filter.Q.value = 1.2;
  filter.frequency.setValueAtTime(250, time);
  filter.frequency.exponentialRampToValueAtTime(6000, end);
  const amp = context.createGain();
  const level = 0.12 * (0.4 + 0.6 * v);
  amp.gain.setValueAtTime(0.0001, time);
  amp.gain.exponentialRampToValueAtTime(level, end);
  release(amp.gain, end, level, 0.012);
  a.connect(filter); b.connect(filter); low.connect(filter);
  filter.connect(amp).connect(destination);
  [a, b, low].forEach(osc => osc.start(time));
  return finish([a, b, low, filter, amp], end + 0.1);
}
