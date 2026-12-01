// Pure functions for chopping breaks: hit detection, transient-aligned slices,
// slice labels and the playback events of a chop pattern. No Web Audio here,
// so these run in Node tests too.

export const STEPS = 32;          // a chop pattern is two bars of sixteenth steps
export const STEP_BEATS = 0.25;

export function mono(buffer) {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0);
  const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
  const out = new Float32Array(left.length);
  for (let i = 0; i < out.length; i++) out[i] = (left[i] + right[i]) * 0.5;
  return out;
}

// Find drum hits: frames of high-passed energy whose level jumps over the recent past.
export function detectOnsets(data, rate) {
  const hop = 128, win = 512;
  const frames = Math.max(0, Math.floor((data.length - win) / hop));
  const energy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const from = f * hop;
    for (let i = from + 1; i < from + win; i++) {
      const d = data[i] - data[i - 1];
      sum += d * d;
    }
    energy[f] = Math.log10(sum + 1e-9);
  }
  const novelty = new Float32Array(frames);
  for (let f = 6; f < frames; f++) {
    let past = 0;
    for (let k = f - 6; k < f - 1; k++) past += energy[k];
    novelty[f] = Math.max(0, energy[f] - past / 5);
  }
  let peak = 0;
  for (const value of novelty) peak = Math.max(peak, value);
  const threshold = Math.max(0.25, peak * 0.22);
  const minGap = Math.round(0.045 * rate / hop);
  const onsets = [];
  let last = -minGap;
  for (let f = 1; f < frames - 1; f++) {
    if (novelty[f] < threshold || novelty[f] < novelty[f - 1] || novelty[f] < novelty[f + 1]) continue;
    if (f - last < minGap) {
      const previous = onsets[onsets.length - 1];
      if (previous && novelty[f] > previous.strength) {previous.strength = novelty[f]; previous.frame = f;}
      continue;
    }
    onsets.push({frame: f, strength: novelty[f]});
    last = f;
  }
  // Refine each hit to where the waveform first rises: the first sample at a quarter of the local peak.
  return onsets.map(({frame, strength}) => {
    const from = Math.max(0, frame * hop - win);
    const to = Math.min(data.length, frame * hop + win + Math.round(0.02 * rate));
    let local = 0;
    for (let i = from; i < to; i++) local = Math.max(local, Math.abs(data[i]));
    let at = from;
    for (let i = from; i < to; i++) if (Math.abs(data[i]) >= local * 0.25) {at = i; break;}
    return {time: Math.max(0, at / rate - 0.0015), strength: strength / peak};
  });
}

// Slice starts for a region. With snapping, each grid boundary moves to the hit nearest it,
// so a chop starts on its transient instead of a few milliseconds early or late.
export function sliceStarts(onsets, regionStart, regionDuration, count, snapToHits = true) {
  const length = regionDuration / count;
  const starts = [];
  for (let i = 0; i < count; i++) {
    const nominal = regionStart + i * length;
    let chosen = nominal;
    if (snapToHits && onsets) {
      const before = Math.min(length * 0.25, 0.03), after = Math.min(length * 0.5, 0.05);
      let best = -1;
      for (const onset of onsets) {
        const delta = onset.time - nominal;
        if (delta < -before || delta > after) continue;
        const score = onset.strength * (1 - Math.abs(delta) / (after + before));
        if (score > best) {best = score; chosen = onset.time;}
      }
    }
    starts.push(chosen);
  }
  for (let i = 1; i < count; i++) if (starts[i] <= starts[i - 1] + 0.004) starts[i] = regionStart + i * length;
  return starts;
}

function onePoleLow(data, from, to, rate, cutoff) {
  const a = Math.exp(-2 * Math.PI * cutoff / rate);
  let y = 0, low = 0, total = 0, high = 0;
  for (let i = from; i < to; i++) {
    y = (1 - a) * data[i] + a * y;
    low += y * y;
    total += data[i] * data[i];
    const d = i > from ? data[i] - data[i - 1] : 0;
    high += d * d;
  }
  return {low, total, high};
}

// A rough label per slice: kick, snare, hat or ghost. It is only a hint for finding hits.
export function labelSlices(data, rate, starts) {
  const features = starts.map(start => {
    const from = Math.floor(start * rate), to = Math.min(data.length, from + Math.round(0.045 * rate));
    return onePoleLow(data, from, to, rate, 160);
  });
  const loudest = Math.max(...features.map(f => f.total), 1e-9);
  return features.map(f => {
    const level = Math.sqrt(f.total / loudest);
    const lowRatio = f.low / (f.total + 1e-12);
    const brightness = f.high / (f.total + 1e-12);
    if (level < 0.28) return 'ghost';
    if (lowRatio > 0.42) return 'kick';
    if (brightness > 0.9 && level < 0.6) return 'hat';
    return 'snare';
  });
}

export const blankSteps = () => Array(STEPS).fill(null);

export function cleanStep(step) {
  if (!step) return null;
  return {
    slice: Math.max(0, Math.round(step.slice || 0)),
    length: Math.max(1, Math.min(8, Math.round(step.length || 1))),
    repeats: Math.max(1, Math.min(8, Math.round(step.repeats || 1))),
    reverse: !!step.reverse,
    velocity: Math.max(0.05, Math.min(1.25, step.velocity ?? 0.9)),
    pitch: Math.max(-24, Math.min(24, Math.round(step.pitch || 0))),
  };
}

// Events for one pass of a pattern, in beats from the pattern start. A new hit chokes the one
// before it, the way a sampler in one-shot mono mode does.
export function chopEvents(steps, count) {
  const hits = [];
  steps.forEach((step, index) => {if (step) hits.push(index);});
  const events = [];
  hits.forEach((index, n) => {
    const step = cleanStep(steps[index]);
    const next = n + 1 < hits.length ? hits[n + 1] : STEPS;
    const window = Math.min(step.length, next - index);
    const spacing = window / step.repeats;
    for (let r = 0; r < step.repeats; r++) {
      const accent = step.repeats > 1 ? 0.78 + 0.22 * (r / (step.repeats - 1)) : 1;
      events.push({
        beat: (index + r * spacing) * STEP_BEATS,
        beats: spacing * STEP_BEATS,
        slice: Math.min(count - 1, step.slice),
        reverse: step.reverse,
        velocity: step.velocity * accent,
        pitch: step.pitch,
        step: index,
      });
    }
  });
  return events;
}
