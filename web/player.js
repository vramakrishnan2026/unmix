// Plays all layers in sync, with per-layer gain, lift out (mute), solo and an A–B loop.

export class Player {
  constructor(onChange) {
    this.ctx = new AudioContext();
    this.onChange = onChange; // called when play state, position jumps or loop change
    this.layers = [];         // { name, buffer, gain: GainNode, vol, lifted, source }
    this.solo = null;
    this.duration = 0;
    this.playing = false;
    this.offset = 0;          // song position (s) at startedAt
    this.startedAt = 0;       // ctx time when playback (re)started
    this.loop = null;         // { a, b } in seconds, or null
    this.loopOn = false;
  }

  load(layers) {
    this.stop();
    for (const l of this.layers) l.gain.disconnect();
    this.layers = layers.map((l) => {
      const gain = this.ctx.createGain();
      gain.connect(this.ctx.destination);
      return { ...l, gain, vol: 1, source: null };
    });
    this.duration = this.layers[0]?.buffer.duration ?? 0;
    this.offset = 0;
    this.loop = null;
    this.loopOn = false;
    this.solo = null;
    this.applyGains();
    this.onChange();
  }

  audible(layer) {
    return !layer.lifted && (!this.solo || this.solo === layer.name);
  }

  applyGains() {
    for (const l of this.layers) l.gain.gain.value = this.audible(l) ? l.vol : 0;
  }

  get looping() {
    return this.loopOn && this.loop && this.loop.b - this.loop.a > 0.2;
  }

  /** Seconds between a sample being scheduled and it reaching the ears (speakers, Bluetooth…). */
  latency() {
    const l = this.ctx.outputLatency || this.ctx.baseLatency || 0;
    return Number.isFinite(l) ? Math.min(0.6, Math.max(0, l)) : 0;
  }

  /** Where the song is, as heard: chords, lyrics and the piano guide follow this. */
  position() {
    if (!this.playing) return this.offset;
    const elapsed = Math.max(0, this.ctx.currentTime - this.startedAt - this.latency());
    if (this.looping) {
      const { a, b } = this.loop;
      const into = this.offset - a + elapsed;
      if (into < 0) return this.offset + elapsed; // still in the lead-in before the loop
      return a + (into % (b - a));
    }
    return Math.min(this.duration, this.offset + elapsed);
  }

  /** Start playing. `leadIn` lets a loop start a little before its A point (for recording). */
  play({ leadIn = false } = {}) {
    if (!this.layers.length || this.playing) return;
    if (this.ctx.state === 'suspended') this.ctx.resume();
    if (this.looping) {
      const { a, b } = this.loop;
      if ((this.offset < a && !leadIn) || this.offset >= b) this.offset = a;
    } else if (this.offset >= this.duration - 0.01) {
      this.offset = 0;
    }
    const when = this.ctx.currentTime + 0.05; // one start time for every layer keeps them in sync
    for (const l of this.layers) {
      const src = this.ctx.createBufferSource();
      src.buffer = l.buffer;
      if (this.looping) { src.loop = true; src.loopStart = this.loop.a; src.loopEnd = this.loop.b; }
      src.connect(l.gain);
      src.start(when, this.offset);
      l.source = src;
    }
    this.layers[0].source.onended = () => {
      if (this.playing && !this.looping) { this.halt(); this.offset = 0; this.onChange(); }
    };
    this.startedAt = when;
    this.playing = true;
    this.onChange();
    return when;
  }

  halt() {
    for (const l of this.layers) {
      if (l.source) { l.source.onended = null; try { l.source.stop(); } catch { /* already stopped */ } l.source = null; }
    }
    this.playing = false;
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.position();
    this.halt();
    this.onChange();
  }

  stop() {
    this.halt();
    this.offset = 0;
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  /** Re-start at the current position, e.g. after the loop changes. */
  restart(at = this.position()) {
    const was = this.playing;
    this.halt();
    this.offset = Math.max(0, Math.min(at, this.duration));
    if (was) this.play(); else this.onChange();
  }

  seek(t) { this.restart(t); }

  setLoop(a, b) {
    this.loop = { a: Math.max(0, Math.min(a, b)), b: Math.min(this.duration, Math.max(a, b)) };
    this.loopOn = true;
    this.restart(this.loop.a);
  }

  clearLoop() {
    this.loop = null;
    this.loopOn = false;
    this.restart();
  }

  toggleLoop() {
    if (!this.loop) return;
    this.loopOn = !this.loopOn;
    this.restart();
  }

  /** Add a layer, or give an existing one new audio (keeps its volume, mute and solo). */
  setLayer(name, buffer) {
    const at = this.playing ? this.position() : null;
    if (at !== null) this.halt();
    let l = this.find(name);
    if (!l) {
      const gain = this.ctx.createGain();
      gain.connect(this.ctx.destination);
      l = { name, buffer, gain, vol: 1, lifted: false, source: null };
      this.layers.push(l);
    }
    l.buffer = buffer;
    this.applyGains();
    if (at !== null) { this.offset = at; this.play({ leadIn: true }); } else this.onChange();
  }

  /** Effects on one layer: `settings` (see fx.js) or null for none. `build` is fx.js's buildFx. */
  setFx(name, settings, build) {
    const l = this.find(name);
    if (!l) return;
    if (!settings) {
      if (l.chain) { l.gain.disconnect(); l.chain.stop(); l.chain = null; l.gain.connect(this.ctx.destination); }
      l.fx = null;
      return;
    }
    if (!l.chain) {
      l.gain.disconnect();
      l.chain = build(this.ctx, settings);
      l.gain.connect(l.chain.input);
      l.chain.output.connect(this.ctx.destination);
    } else l.chain.update(settings);
    l.fx = { ...settings };
  }

  removeLayer(name) {
    const l = this.find(name);
    if (!l) return;
    const at = this.playing ? this.position() : null;
    if (at !== null) this.halt();
    l.gain.disconnect();
    l.chain?.stop();
    this.layers = this.layers.filter((x) => x !== l);
    if (this.solo === name) this.solo = null;
    this.applyGains();
    if (at !== null) { this.offset = at; this.play({ leadIn: true }); } else this.onChange();
  }

  setLifted(name, lifted) { this.find(name).lifted = lifted; this.applyGains(); this.onChange(); }
  setSolo(name) { this.solo = name; this.applyGains(); this.onChange(); }
  setVolume(name, vol) { this.find(name).vol = vol; this.applyGains(); }
  find(name) { return this.layers.find((l) => l.name === name); }
}
