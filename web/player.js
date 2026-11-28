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

  position() {
    if (!this.playing) return this.offset;
    const elapsed = Math.max(0, this.ctx.currentTime - this.startedAt);
    if (this.looping) {
      const { a, b } = this.loop;
      return a + ((this.offset - a + elapsed) % (b - a));
    }
    return Math.min(this.duration, this.offset + elapsed);
  }

  play() {
    if (!this.layers.length || this.playing) return;
    if (this.ctx.state === 'suspended') this.ctx.resume();
    if (this.looping) {
      const { a, b } = this.loop;
      if (this.offset < a || this.offset >= b) this.offset = a;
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

  setLifted(name, lifted) { this.find(name).lifted = lifted; this.applyGains(); this.onChange(); }
  setSolo(name) { this.solo = name; this.applyGains(); this.onChange(); }
  setVolume(name, vol) { this.find(name).vol = vol; this.applyGains(); }
  find(name) { return this.layers.find((l) => l.name === name); }
}
