// The Sounds drawer (samples, imports, optional generation) and the Mix drawer (channel strips).

import {$, $$, esc, icon} from './ui.js';

export function createDrawers(app) {
  const sounds = $('#sounds-drawer'), mix = $('#mix-drawer');
  let generation = {role: 'breaks', duration: 20, name: '', description: 'Dusty acoustic jungle drums, sharp snare ghosts, frantic syncopation, crunchy room sound. No long intro.'};
  let playing = null;

  function groups() {
    const lib = app.library;
    return [
      ['Breaks', lib.filter(a => a.role === 'breaks' && a.kind === 'sample')],
      ['Your audio', lib.filter(a => ['imported'].includes(a.kind))],
      ['Generated', lib.filter(a => a.kind === 'generated')],
      ['Rendered clips', lib.filter(a => a.kind === 'chopped')],
      ['Kit sounds', lib.filter(a => a.kind === 'sample' && a.role !== 'breaks')],
      ['Starter', lib.filter(a => a.kind === 'starter')],
    ].filter(([, list]) => list.length);
  }

  function assetRow(asset) {
    const seconds = asset.duration ? `${asset.duration.toFixed(1)} s` : '';
    const bpm = app.project.assetBpms[asset.id] || asset.bpm;
    return `<div class="asset" draggable="true" data-asset="${esc(asset.id)}" title="${esc(asset.description || '')}">
      <button type="button" class="round" data-play aria-label="Hear ${esc(asset.name)}">${icon(playing === asset.id ? 'stop' : 'play')}</button>
      <span class="asset-name">${esc(asset.name)}</span>
      <div class="asset-actions"><button type="button" class="secondary" data-chop>Chop</button></div>
      <span class="asset-meta">${bpm ? Math.round(bpm) + ' bpm' : ''}${bpm && seconds ? ', ' : ''}${seconds}</span>
    </div>`;
  }

  function renderSounds() {
    if (sounds.hidden) return;
    const list = groups();
    sounds.innerHTML = `<div class="drawer-head"><h2>Sounds</h2><button type="button" class="ghost-icon" data-close aria-label="Close">${icon('close')}</button></div>
      <div class="drawer-body">
        <div class="drop-hint">Drag a sound onto a track to place it, or chop it into a new drum pattern.
          <button type="button" class="secondary" data-upload>${icon('upload')}Bring in audio</button></div>
        ${list.map(([title, items]) => `<h3>${esc(title)}</h3>${items.map(assetRow).join('')}`).join('')}
        ${app.state?.generator?.enabled ? `<details class="generate" ${app.generateOpen ? 'open' : ''}>
          <summary>Generate a new source</summary>
          <form id="generate-form">
            <label class="field"><span>What do you need?</span><select id="gen-role"><option value="breaks">Drum break</option><option value="bass">Bass phrase</option><option value="atmosphere">Pads and melody</option><option value="take">Full source take</option><option value="song">Full song, any style</option><option value="part">One instrument, any style</option></select></label>
            <label class="field"><span>Describe the sound</span><textarea id="gen-description" maxlength="10000" required>${esc(generation.description)}</textarea></label>
            <div class="form-row"><label class="field"><span>Length</span><select id="gen-duration"><option value="10">10 seconds</option><option value="20">20 seconds</option><option value="30">30 seconds</option><option value="60">1 minute</option><option value="120">2 minutes</option><option value="180">3 minutes</option></select></label>
            <label class="field"><span>Tempo</span><input id="gen-bpm" type="number" min="40" max="320" value="${app.project.bpm}"></label></div>
            <label class="field"><span>Name (optional)</span><input id="gen-name" type="text" maxlength="80" value="${esc(generation.name)}"></label>
            <button type="submit" class="primary" id="generate-button">Generate source</button>
          </form>
          <p class="quiet">Made by your ComfyUI server. A prompted part can still contain other instruments, and its tempo is approximate: set the break tempo by ear when you chop it.</p>
          <div class="status-card" id="generation-status">${esc(app.generationStatus())}</div>
        </details>` : ''}
      </div>`;
    if ($('#gen-role', sounds)) {
      $('#gen-role', sounds).value = generation.role;
      $('#gen-duration', sounds).value = generation.duration;
    }
    bindSounds();
  }

  function bindGenerate(details) {
    details.ontoggle = event => {app.generateOpen = event.target.open;};
    for (const id of ['gen-role', 'gen-description', 'gen-name', 'gen-duration']) {
      $('#' + id, sounds).addEventListener('input', event => {generation[{'gen-role': 'role', 'gen-description': 'description', 'gen-name': 'name', 'gen-duration': 'duration'}[id]] = event.target.value;});
    }
    $('#generate-form', sounds).onsubmit = async event => {
      event.preventDefault();
      const button = $('#generate-button', sounds);
      button.disabled = true;
      try {
        await app.generate({role: generation.role, description: generation.description, name: generation.name || 'New ' + generation.role, duration: +generation.duration, bpm: +$('#gen-bpm', sounds).value});
      } finally {button.disabled = false;}
    };
  }

  function bindSounds() {
    sounds.querySelector('[data-close]').onclick = () => app.toggleDrawer('sounds', false);
    sounds.querySelector('[data-upload]').onclick = () => $('#upload').click();
    const generate = sounds.querySelector('details.generate');
    if (generate) bindGenerate(generate);
    sounds.onclick = event => {
      const row = event.target.closest('[data-asset]');
      if (!row) return;
      const id = row.dataset.asset;
      if (event.target.closest('[data-play]')) {
        if (playing === id) {app.engine.stopAudition(); playing = null;}
        else {playing = id; app.engine.auditionAsset(id).catch(error => app.report(error));}
        renderSounds();
        return;
      }
      if (event.target.closest('[data-chop]')) app.chopAsset(id);
    };
    sounds.ondragstart = event => {
      const row = event.target.closest('[data-asset]');
      if (!row) return;
      event.dataTransfer.setData('application/x-fracture-asset', row.dataset.asset);
      event.dataTransfer.effectAllowed = 'copy';
    };
  }

  function knob(id, label, value, min, max, step, display) {
    return `<label class="knob"><span>${label}<output>${display}</output></span><input type="range" data-param="${id}" min="${min}" max="${max}" step="${step}" value="${value}"></label>`;
  }

  const show = {
    gain: v => Math.round(v * 100) + '%',
    pan: v => Math.abs(v) < 0.01 ? 'C' : Math.round(Math.abs(v) * 100) + (v < 0 ? 'L' : 'R'),
    filter: v => v >= 19900 ? 'Open' : v >= 1000 ? (v / 1000).toFixed(1) + 'k' : Math.round(v) + '',
    drive: v => Math.round(v * 100) + '%',
    space: v => Math.round(v * 100) + '%',
    echo: v => Math.round(v * 100) + '%',
  };

  function renderMix() {
    if (mix.hidden) return;
    const project = app.project;
    mix.innerHTML = `<div class="drawer-head"><h2>Mix</h2><span class="quiet">Space is reverb, echo is a dotted-eighth delay. Both are in the export.</span><button type="button" class="ghost-icon" data-close aria-label="Close">${icon('close')}</button></div>
      <div class="mixer">${project.tracks.map(track => `<div class="strip" data-track="${esc(track.id)}" style="--track:${track.color}">
        <h4 title="${esc(track.name)}">${esc(track.name)}</h4>
        <div class="ms-row"><button type="button" class="ms mute" aria-pressed="${!!track.mute}">M</button><button type="button" class="ms solo" aria-pressed="${!!track.solo}">S</button></div>
        ${knob('gain', 'Volume', track.gain, 0, 1.5, 0.01, show.gain(track.gain))}
        ${knob('pan', 'Pan', track.pan, -1, 1, 0.01, show.pan(track.pan))}
        ${knob('filter', 'Low-pass', track.filter, 200, 20000, 50, show.filter(track.filter))}
        ${knob('drive', 'Drive', track.drive, 0, 1, 0.01, show.drive(track.drive))}
        ${knob('space', 'Space', track.space, 0, 1, 0.01, show.space(track.space))}
        ${knob('echo', 'Echo', track.echo, 0, 1, 0.01, show.echo(track.echo))}
      </div>`).join('')}</div>`;
    mix.querySelector('[data-close]').onclick = () => app.toggleDrawer('mix', false);
    let snapshot = null;
    mix.onpointerdown = event => {if (event.target.matches('input[type="range"]')) snapshot = app.checkpoint();};
    mix.oninput = event => {
      const input = event.target.closest('[data-param]');
      if (!input) return;
      const track = app.project.tracks.find(t => t.id === input.closest('[data-track]').dataset.track);
      const key = input.dataset.param;
      track[key] = +input.value;
      input.closest('.knob').querySelector('output').textContent = show[key](track[key]);
      app.engine.updateMix(app.project);
    };
    mix.onchange = event => {
      if (!event.target.closest('[data-param]')) return;
      if (snapshot) app.commitWith(snapshot, () => {}, ['heads']); else app.commit(() => {}, ['heads']);
      snapshot = null;
    };
    mix.onclick = event => {
      const strip = event.target.closest('[data-track]');
      if (!strip) return;
      const id = strip.dataset.track;
      if (event.target.closest('.mute')) app.commit(p => {const t = p.tracks.find(t => t.id === id); t.mute = !t.mute;}, ['heads', 'lanes', 'mix']);
      if (event.target.closest('.solo')) app.commit(p => {const t = p.tracks.find(t => t.id === id); t.solo = !t.solo;}, ['heads', 'lanes', 'mix']);
    };
  }

  function setPlaying(id) {playing = id; renderSounds();}

  return {renderSounds, renderMix, setPlaying};
}
