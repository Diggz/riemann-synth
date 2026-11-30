// AudioWorklet that captures the master output as float32 PCM without touching the audio it passes.
// Posts batches of 8192 frames per channel to the main thread (transferred, not copied).
const BATCH = 8192;

class RiemannRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false; this.alive = true; this.fill = 0; this.frames = 0;
    this.newBatch();
    this.port.onmessage = e => {
      const m = e.data;
      if (m === 'start' || m === 'resume') this.on = true;
      else if (m === 'pause') { this.on = false; this.flush(); this.port.postMessage({ type: 'paused', frames: this.frames }); }
      else if (m === 'stop') { this.on = false; this.flush(); this.port.postMessage({ type: 'stopped', frames: this.frames }); }
      else if (m === 'dispose') this.alive = false;
    };
  }
  newBatch() { this.l = new Float32Array(BATCH); this.r = new Float32Array(BATCH); this.fill = 0; }
  flush() {
    if (!this.fill) return;
    const l = this.l.slice(0, this.fill), r = this.r.slice(0, this.fill);
    this.port.postMessage({ type: 'chunk', l, r }, [l.buffer, r.buffer]);
    this.newBatch();
  }
  process(inputs) {
    if (!this.on) return this.alive;
    const input = inputs[0];
    if (!input || !input.length) { // silence: graph inputs disconnected, still advance time
      const n = 128; for (let i = 0; i < n; i++) this.push(0, 0); return this.alive;
    }
    const L = input[0], R = input[1] || input[0];
    for (let i = 0; i < L.length; i++) this.push(L[i], R[i]);
    return this.alive;
  }
  push(a, b) {
    this.l[this.fill] = a; this.r[this.fill] = b; this.fill++; this.frames++;
    if (this.fill === BATCH) {
      const l = this.l, r = this.r;
      this.port.postMessage({ type: 'chunk', l, r }, [l.buffer, r.buffer]);
      this.newBatch();
    }
  }
}
registerProcessor('riemann-recorder', RiemannRecorder);
