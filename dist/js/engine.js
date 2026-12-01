// Playback, mixing and rendering. Clips that play patterns are rendered live from the
// project data on every pass of a lookahead scheduler, so an edit is heard on the next loop
// without rendering or uploading anything.

import {chopEvents, detectOnsets, labelSlices, mono, sliceStarts} from './chopmath.js';
import {decodeBytes, hasSamples, loadSampleBank, playNote} from './instruments.js';
import {patternBeats} from './model.js';

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
export const beatSeconds = (beats, bpm) => beats * 60 / bpm;

const LOOKAHEAD = 0.22;   // seconds scheduled ahead of the audio clock
const TICK = 25;          // milliseconds between scheduler passes

function driveCurve(amount) {
  const curve = new Float32Array(2048);
  const k = 1 + amount * 10;
  for (let i = 0; i < curve.length; i++) {
    const x = i / (curve.length - 1) * 2 - 1;
    curve[i] = amount ? Math.tanh(x * k) / Math.tanh(k) : x;
  }
  return curve;
}

function impulse(context, seconds = 1.7) {
  const rate = context.sampleRate, length = Math.round(seconds * rate);
  const buffer = context.createBuffer(2, length, rate);
  let seed = 20261125;                                       // fixed noise, so the same song always renders the same
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    let low = 0;
    const pre = Math.round(0.012 * rate);
    for (let i = pre; i < length; i++) {
      const t = (i - pre) / rate;
      const noise = (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;
      low = low * 0.55 + noise * 0.45;                       // darken the tail a little
      data[i] = low * Math.exp(-t * 3.1) * (1 - Math.exp(-t * 60));
    }
  }
  return buffer;
}

export class Engine {
  constructor() {
    this.buffers = new Map();       // asset id -> AudioBuffer
    this.reversed = new Map();
    this.analysis = new Map();      // asset id -> {data, onsets}
    this.sliceCache = new Map();
    this.bank = {};
    this.voices = new Set();
    this.mode = null;               // 'loading', 'play' or null
    this.token = 0;
    this.loop = null;               // {start, end} in beats
    this.listeners = new Set();
    this.assets = new Map();
  }

  get ctx() {
    if (!this.context) {
      this.context = new AudioContext({latencyHint: 'interactive'});
      this.output = this.context.createGain();
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 512;
      this.output.connect(this.analyser).connect(this.context.destination);
      this.preview = this.context.createGain();
      this.preview.gain.value = 0.9;
      this.preview.connect(this.output);
    }
    return this.context;
  }

  async wake() {
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  setLibrary(list) {
    for (const asset of list) this.assets.set(asset.id, asset);
  }

  async loadAsset(id) {
    if (this.buffers.has(id)) return this.buffers.get(id);
    const asset = this.assets.get(id);
    if (!asset) throw new Error('A sound this session uses is not in your library. Bring it in from Sounds, then reload.');
    if (!asset.loading) {
      asset.loading = fetch(asset.url).then(async response => {
        if (!response.ok) throw new Error(`Could not load “${asset.name}”.`);
        const bytes = await response.arrayBuffer();
        let buffer;
        try {buffer = await decodeBytes(this.ctx, bytes);}
        catch {throw new Error(`This browser could not decode “${asset.name}”.`);}
        this.buffers.set(id, buffer);
        return buffer;
      }).catch(error => {asset.loading = null; throw error;});
    }
    return asset.loading;
  }

  async loadPiano() {
    return this.loadInstrument('piano');
  }

  async loadInstrument(instrument) {
    if (this.bank[instrument]) return this.bank[instrument];
    this.bankLoading ||= new Map();
    if (!this.bankLoading.has(instrument)) {
      this.bankLoading.set(instrument,loadSampleBank(this.ctx,instrument)
        .then(samples => (this.bank[instrument] = samples))
        .finally(() => this.bankLoading.delete(instrument)));
    }
    return this.bankLoading.get(instrument);
  }

  // Load what a project needs. Returns the problems instead of throwing, so one bad
  // file never stops the rest of the song from playing.
  async prepare(project) {
    const wanted = new Set();
    const instruments = new Set();
    for (const track of project.tracks) for (const clip of track.clips) {
      if (clip.asset) wanted.add(clip.asset);
      const pattern = project.patterns[clip.ref];
      if (pattern?.type === 'chops') wanted.add(pattern.source);
      if (pattern?.type === 'notes' && hasSamples(pattern.instrument)) instruments.add(pattern.instrument);
    }
    const jobs = [...wanted].map(id => this.loadAsset(id).then(() => null, error => error.message));
    for (const instrument of instruments) jobs.push(this.loadInstrument(instrument).then(() => null, error => error.message));
    return (await Promise.all(jobs)).filter(Boolean);
  }

  reverse(id, buffer) {
    if (!this.reversed.has(id)) {
      const out = new AudioBuffer({length: buffer.length, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate});
      for (let c = 0; c < buffer.numberOfChannels; c++) out.copyToChannel(buffer.getChannelData(c).slice().reverse(), c);
      this.reversed.set(id, out);
    }
    return this.reversed.get(id);
  }

  analyse(id) {
    if (!this.analysis.has(id)) {
      const buffer = this.buffers.get(id);
      if (!buffer) return null;
      const data = mono(buffer);
      this.analysis.set(id, {data, rate: buffer.sampleRate, onsets: detectOnsets(data, buffer.sampleRate)});
    }
    return this.analysis.get(id);
  }

  sourceBpm(project, id) {
    return project.assetBpms?.[id] || this.assets.get(id)?.bpm || project.bpm;
  }

  // Where each slice of a chop pattern starts in its source, snapped to the nearest hit.
  slices(project, pattern) {
    const buffer = this.buffers.get(pattern.source);
    if (!buffer) return null;
    const bpm = this.sourceBpm(project, pattern.source);
    const regionDuration = Math.min(beatSeconds(pattern.bars * 4, bpm), buffer.duration - pattern.start);
    const snap = pattern.snap !== false;
    const key = [pattern.source, pattern.start.toFixed(4), pattern.count, pattern.bars, bpm, snap].join('|');
    if (!this.sliceCache.has(key)) {
      const info = this.analyse(pattern.source);
      const starts = sliceStarts(info.onsets, pattern.start, regionDuration, pattern.count, snap);
      const ends = starts.map((start, i) => i + 1 < starts.length ? starts[i + 1] : pattern.start + regionDuration);
      this.sliceCache.set(key, {starts, ends, labels: labelSlices(info.data, info.rate, starts), bpm, regionDuration});
    }
    return this.sliceCache.get(key);
  }

  // ---- mixing graph -------------------------------------------------------------------

  buildGraph(context, project, destination) {
    const sum = context.createGain();
    const glue = context.createDynamicsCompressor();
    glue.threshold.value = -16; glue.ratio.value = 2.2; glue.knee.value = 8; glue.attack.value = 0.012; glue.release.value = 0.14;
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.0015; limiter.release.value = 0.09;
    const out = context.createGain();
    out.gain.value = 0.92;
    sum.connect(glue).connect(limiter).connect(out).connect(destination);

    const reverb = context.createConvolver();
    reverb.buffer = this.impulse?.sampleRate === context.sampleRate ? this.impulse : (this.impulse = impulse(context));
    const reverbReturn = context.createGain(); reverbReturn.gain.value = 0.9;
    const reverbLow = context.createBiquadFilter(); reverbLow.type = 'highpass'; reverbLow.frequency.value = 220;
    reverbLow.connect(reverb).connect(reverbReturn).connect(sum);

    const echoIn = context.createBiquadFilter(); echoIn.type = 'highpass'; echoIn.frequency.value = 350;
    const left = context.createDelay(2), right = context.createDelay(2);
    const time = clamp(beatSeconds(0.75, project.bpm), 0.05, 1.9);
    left.delayTime.value = time; right.delayTime.value = time;
    const feedback = context.createGain(); feedback.gain.value = 0.38;
    const tone = context.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 4200;
    const panL = context.createStereoPanner(), panR = context.createStereoPanner();
    panL.pan.value = -0.7; panR.pan.value = 0.7;
    const echoReturn = context.createGain(); echoReturn.gain.value = 0.7;
    echoIn.connect(left).connect(tone).connect(right).connect(feedback).connect(left);
    left.connect(panL).connect(echoReturn); right.connect(panR).connect(echoReturn);
    echoReturn.connect(sum);

    const anySolo = project.tracks.some(track => track.solo);
    const buses = new Map();
    for (const track of project.tracks) {
      const input = context.createGain();
      const filter = context.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = track.filter ?? 20000; filter.Q.value = 0.6;
      const drive = context.createWaveShaper(); drive.oversample = '2x';
      drive.curve = track.drive ? driveCurve(track.drive) : null;
      const pan = context.createStereoPanner(); pan.pan.value = track.pan || 0;
      const volume = context.createGain();
      volume.gain.value = (track.mute || (anySolo && !track.solo)) ? 0 : track.gain ?? 0.8;
      const space = context.createGain(); space.gain.value = track.space || 0;
      const echo = context.createGain(); echo.gain.value = track.echo || 0;
      input.connect(filter).connect(drive).connect(pan).connect(volume).connect(sum);
      volume.connect(space).connect(reverbLow);
      volume.connect(echo).connect(echoIn);
      buses.set(track.id, {input, filter, drive, pan, volume, space, echo, driveAmount: track.drive});
    }
    return {sum, out, buses, left, right};
  }

  updateMix(project) {
    if (!this.graph) return;
    const now = this.ctx.currentTime;
    const anySolo = project.tracks.some(track => track.solo);
    for (const track of project.tracks) {
      const bus = this.graph.buses.get(track.id);
      if (!bus) continue;
      bus.volume.gain.setTargetAtTime((track.mute || (anySolo && !track.solo)) ? 0 : track.gain, now, 0.012);
      bus.filter.frequency.setTargetAtTime(track.filter, now, 0.02);
      bus.pan.pan.setTargetAtTime(track.pan, now, 0.02);
      bus.space.gain.setTargetAtTime(track.space || 0, now, 0.02);
      bus.echo.gain.setTargetAtTime(track.echo || 0, now, 0.02);
      if (bus.driveAmount !== track.drive) {bus.drive.curve = track.drive ? driveCurve(track.drive) : null; bus.driveAmount = track.drive;}
    }
  }

  // ---- transport ----------------------------------------------------------------------

  async play(project, fromBeat = 0) {
    const token = ++this.token;
    this.teardown();
    this.mode = 'loading';
    this.emit('loading');
    await this.wake();
    const problems = await this.prepare(project);
    if (token !== this.token) return problems;     // stopped or restarted while loading
    const context = this.ctx;
    this.project = project;
    this.bpm = project.bpm;
    this.graphTracks = project.tracks.map(track => track.id).join();
    this.graph = this.buildGraph(context, project, this.output);
    this.t0 = context.currentTime + 0.06;
    this.s0 = fromBeat;
    this.u = fromBeat;
    this.mode = 'play';
    this.firstChunk = true;
    this.timer = setInterval(() => this.tick(), TICK);
    this.tick();
    this.emit('play');
    return problems;
  }

  stop() {
    this.token++;
    const was = this.mode;
    this.teardown();
    this.mode = null;
    if (was) this.emit('stop');
  }

  teardown() {
    clearInterval(this.timer);
    this.timer = null;
    for (const voice of this.voices) {try {voice.stop();} catch {}}
    this.voices.clear();
    if (this.graph) {
      const graph = this.graph;
      try {graph.out.gain.setTargetAtTime(0, this.ctx.currentTime, 0.008);} catch {}
      setTimeout(() => {try {graph.out.disconnect();} catch {}}, 120);
    }
    this.graph = null;
  }

  // Song position for an unwrapped beat count, honouring the loop.
  wrap(u) {
    const loop = this.loop;
    if (!loop || this.s0 >= loop.end || u < loop.end) return u;
    const length = loop.end - loop.start;
    return loop.start + ((u - loop.end) % length);
  }

  position() {
    if (this.mode !== 'play') return null;
    const u = this.s0 + Math.max(0, this.ctx.currentTime - this.t0) * this.bpm / 60;
    return this.wrap(u);
  }

  tick() {
    const project = this.project;
    if (!project || this.mode !== 'play') return;
    if (project.tracks.map(track => track.id).join() !== this.graphTracks) {
      // A track was added or removed: rebuild from the current position.
      const at = this.position();
      this.play(project, at).catch(() => {});
      return;
    }
    if (project.bpm !== this.bpm) {
      const at = this.position();
      this.play(project, at).catch(() => {});
      return;
    }
    const horizon = this.s0 + (this.ctx.currentTime + LOOKAHEAD - this.t0) * this.bpm / 60;
    const end = project.bars * 4;
    let guard = 0;
    while (this.u < horizon && guard++ < 8) {
      const songA = this.wrap(this.u);
      let stopU = horizon;
      const loop = this.loop;
      if (loop && this.s0 < loop.end) {
        // Never cross the loop end inside one chunk.
        const toEnd = loop.end - songA;
        stopU = Math.min(stopU, this.u + Math.max(1e-6, toEnd));
      }
      const songB = songA + (stopU - this.u);
      if (!loop || this.s0 >= loop.end) {
        if (songA >= end) {
          const remaining = (this.u - this.s0) * 60 / this.bpm + this.t0 - this.ctx.currentTime;
          const token = this.token;
          setTimeout(() => {if (this.mode === 'play' && token === this.token) {this.stop(); this.emit('ended');}}, Math.max(0, remaining * 1000));
          this.u = horizon + 1e9;
          return;
        }
      }
      const jump = this.firstChunk || (loop && Math.abs(songA - loop.start) < 1e-6 && this.u > this.s0);
      this.firstChunk = false;
      const timeAt = beat => this.t0 + (this.u - this.s0 + (beat - songA)) * 60 / this.bpm;
      this.schedule(this.ctx, project, songA, Math.min(songB, loop ? songB : end), timeAt, jump, this.graph, true);
      this.u = stopU;
    }
  }

  // Schedule everything that starts in [a, b) song beats.
  schedule(context, project, a, b, timeAt, jump, graph, live) {
    const anySolo = project.tracks.some(track => track.solo);
    const bpm = project.bpm;
    for (const track of project.tracks) {
      if (live && (track.mute || (anySolo && !track.solo))) continue;
      const bus = graph.buses.get(track.id);
      if (!bus) continue;
      for (const clip of track.clips) {
        const cs = clip.start, ce = clip.start + clip.duration;
        if (ce <= a || cs >= b || clip.muted) continue;
        if (clip.asset) {
          if (cs >= a) this.audioClip(context, bus.input, project, clip, cs, timeAt(cs), live);
          else if (jump && cs < a) this.audioClip(context, bus.input, project, clip, a, timeAt(a), live);
          continue;
        }
        const pattern = project.patterns[clip.ref];
        if (!pattern) continue;
        const length = patternBeats(pattern);
        const origin = cs - (clip.phase || 0);
        const from = Math.max(a, cs), to = Math.min(b, ce);
        const first = Math.floor((from - origin) / length), last = Math.floor((to - origin - 1e-9) / length);
        const events = pattern.type === 'chops' ? chopEvents(pattern.steps, pattern.count) : pattern.notes;
        const slices = pattern.type === 'chops' ? this.slices(project, pattern) : null;
        if (pattern.type === 'chops' && !slices) continue;
        for (let k = first; k <= last; k++) {
          const base = origin + k * length;
          for (const event of events) {
            const at = base + event.beat;
            if (at < from || at >= to) continue;
            const beats = Math.min(pattern.type === 'chops' ? event.beats : event.length, ce - at);
            if (beats <= 0) continue;
            const gain = (clip.gain ?? 1);
            if (pattern.type === 'chops') this.chop(context, bus.input, project, pattern, slices, event, timeAt(at), beatSeconds(beats, bpm), gain, live);
            else this.note(context, bus.input, pattern.instrument, event.pitch, timeAt(at), beatSeconds(beats, bpm), (event.velocity ?? 0.8) * gain, live);
          }
        }
      }
    }
  }

  remember(sources) {
    for (const source of sources) {
      this.voices.add(source);
      const previous = source.onended;
      source.onended = event => {this.voices.delete(source); previous?.call(source, event);};
    }
  }

  note(context, destination, instrument, pitch, time, seconds, velocity, live) {
    const sources = playNote(context, destination, instrument, pitch, time, seconds, velocity, this.bank);
    if (live) this.remember(sources);
  }

  chop(context, destination, project, pattern, slices, event, time, seconds, gain, live) {
    const buffer = this.buffers.get(pattern.source);
    if (!buffer) return;
    const start = slices.starts[event.slice], natural = slices.ends[event.slice] - start;
    const rate = (project.bpm / slices.bpm) * 2 ** ((event.pitch + (pattern.tune || 0)) / 12);
    let read = seconds * rate;
    let chosen = buffer, offset = start;
    if (event.reverse) {
      read = Math.min(natural, read);
      chosen = this.reverse(pattern.source, buffer);
      offset = buffer.duration - (start + Math.min(natural, read));
    }
    read = Math.min(read, buffer.duration - offset);
    if (read <= 0.002) return;
    const played = read / rate;
    const source = context.createBufferSource();
    source.buffer = chosen;
    source.playbackRate.value = rate;
    const amp = context.createGain();
    const level = event.velocity * gain;
    const fadeIn = event.reverse ? Math.min(0.01, played / 3) : 0.0006;
    const fadeOut = Math.min(0.006, played / 4);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + fadeIn);
    amp.gain.setValueAtTime(level, time + Math.max(fadeIn, played - fadeOut));
    amp.gain.linearRampToValueAtTime(0, time + played);
    source.connect(amp).connect(destination);
    source.start(time, Math.max(0, offset), read);
    source.stop(time + played + 0.01);
    const cleanup = () => {try {source.disconnect(); amp.disconnect();} catch {}};
    source.onended = cleanup;
    if (live) this.remember([source]);
  }

  audioClip(context, destination, project, clip, fromBeat, time, live) {
    const buffer = this.buffers.get(clip.asset);
    if (!buffer) return;
    const bpm = project.bpm;
    const clipSeconds = beatSeconds(clip.duration, bpm);
    const rate = clip.sourceDuration / clipSeconds;
    const skip = beatSeconds(fromBeat - clip.start, bpm);
    const played = clipSeconds - skip;
    if (played <= 0.002) return;
    const read = played * rate;
    let chosen = buffer, offset = clip.offset + skip * rate;
    if (clip.reverse) {
      chosen = this.reverse(clip.asset, buffer);
      offset = buffer.duration - clip.offset - clip.sourceDuration + skip * rate;
    }
    offset = Math.max(0, offset);
    if (offset >= buffer.duration) return;
    const source = context.createBufferSource();
    source.buffer = chosen;
    source.playbackRate.value = rate;
    const amp = context.createGain();
    const level = clip.gain ?? 1;
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + 0.003);
    amp.gain.setValueAtTime(level, time + Math.max(0.003, played - 0.005));
    amp.gain.linearRampToValueAtTime(0, time + played);
    source.connect(amp).connect(destination);
    source.start(time, offset, Math.min(read, buffer.duration - offset));
    source.stop(time + played + 0.01);
    source.onended = () => {try {source.disconnect(); amp.disconnect();} catch {}};
    if (live) this.remember([source]);
  }

  // ---- auditioning (editor clicks) ---------------------------------------------------

  async auditionNote(instrument, pitch, velocity = 0.8, seconds = 0.45, destination) {
    await this.wake();
    if (hasSamples(instrument)) await this.loadInstrument(instrument);
    const sources = playNote(this.ctx, destination || this.preview, instrument, pitch, this.ctx.currentTime + 0.005, seconds, velocity, this.bank);
    this.remember(sources);
  }

  async auditionSlice(project, pattern, slice, pitch = 0, reverse = false) {
    await this.wake();
    await this.loadAsset(pattern.source);
    const slices = this.slices(project, pattern);
    if (!slices) return;
    const seconds = (slices.ends[slice] - slices.starts[slice]) * slices.bpm / project.bpm / 2 ** ((pitch + (pattern.tune || 0)) / 12);
    this.chop(this.ctx, this.preview, project, pattern, slices, {slice, pitch, reverse, velocity: 0.95}, this.ctx.currentTime + 0.005, seconds, 1, true);
  }

  async auditionAsset(id) {
    await this.wake();
    const buffer = await this.loadAsset(id);
    this.stopAudition();
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.preview);
    source.start();
    this.auditioning = source;
    this.remember([source]);
  }

  stopAudition() {
    try {this.auditioning?.stop();} catch {}
    this.auditioning = null;
  }

  // ---- export -------------------------------------------------------------------------

  async render(project, {from = 0, to = project.bars * 4, tail = 1.5, solo = null} = {}) {
    await this.prepare(project);
    const rate = 44100;
    const seconds = beatSeconds(to - from, project.bpm) + tail;
    const context = new OfflineAudioContext(2, Math.ceil(seconds * rate), rate);
    const mixProject = solo ? {...project, tracks: project.tracks.map(track => ({...track, solo: track.id === solo}))} : project;
    const graph = this.buildGraph(context, mixProject, context.destination);
    const timeAt = beat => beatSeconds(beat - from, project.bpm);
    const audible = {...mixProject, tracks: mixProject.tracks.filter(track => {
      const anySolo = mixProject.tracks.some(t => t.solo);
      return !track.mute && (!anySolo || track.solo);
    })};
    // Schedule a few bars at a time while rendering is paused, instead of the whole song up front:
    // every scheduled note keeps its filters running until it ends, so a long, busy song
    // scheduled all at once renders very slowly.
    const windowBeats = 16;
    let at = from;
    const scheduleNext = () => {
      const end = Math.min(to, at + windowBeats);
      this.schedule(context, audible, at, end, timeAt, at === from, graph, false);
      at = end;
      if (at < to) {
        const pauseAt = Math.ceil(Math.max(0, timeAt(at) - 0.5) * rate / 128) * 128 / rate;
        context.suspend(pauseAt).then(() => {scheduleNext(); context.resume();});
      }
    };
    scheduleNext();
    return context.startRendering();
  }

  async export(project, options) {
    const buffer = await this.render(project, options);
    let peak = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
    }
    if (peak > 0) {
      const scale = 0.891 / peak;
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const data = buffer.getChannelData(c);
        for (let i = 0; i < data.length; i++) data[i] *= scale;
      }
    }
    return buffer;
  }

  on(listener) {this.listeners.add(listener); return () => this.listeners.delete(listener);}
  emit(name) {for (const listener of this.listeners) listener(name);}
}

export function wavBytes(buffer) {
  const channels = buffer.numberOfChannels, frames = buffer.length;
  const bytes = new ArrayBuffer(44 + frames * channels * 2);
  const view = new DataView(bytes);
  const text = (at, value) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, channels, true); view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, frames * channels * 2, true);
  const data = Array.from({length: channels}, (_, i) => buffer.getChannelData(i));
  let at = 44;
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const value = clamp(data[channel][frame], -1, 1);
      view.setInt16(at, Math.round(value * (value < 0 ? 32768 : 32767)), true);
      at += 2;
    }
  }
  return bytes;
}
