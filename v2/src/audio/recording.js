// Live recording of the master output through an AudioWorklet (no microphone), plus WAV encoding in a worker.
import { encodeWav } from './wav.js';

export const isMobile = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
export const RECORD_LIMIT_SECONDS = () => isMobile() ? 5 * 60 : 20 * 60;

export class LiveRecorder {
  constructor(ctx, source, { onTick, onLimit } = {}) {
    this.ctx = ctx; this.source = source; this.onTick = onTick; this.onLimit = onLimit;
    this.state = 'idle'; this.L = []; this.R = []; this.frames = 0; this.node = null;
    this.maxSeconds = RECORD_LIMIT_SECONDS();
  }
  static supported(ctx) { return !!(ctx && ctx.audioWorklet && window.AudioWorkletNode); }
  async init() {
    if (this.node) return;
    if (!LiveRecorder.supported(this.ctx)) throw new Error('Recording needs AudioWorklet support (Safari 14.1+, Chrome, Edge or Firefox 76+).');
    await this.ctx.audioWorklet.addModule(new URL('./recorder-worklet.js', import.meta.url));
    this.node = new AudioWorkletNode(this.ctx, 'riemann-recorder', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
      channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
    });
    this.sink = this.ctx.createGain(); this.sink.gain.value = 0;
    this.source.connect(this.node); this.node.connect(this.sink); this.sink.connect(this.ctx.destination);
    this.node.port.onmessage = e => this.onMessage(e.data);
  }
  onMessage(m) {
    if (m.type === 'chunk') {
      this.L.push(m.l); this.R.push(m.r); this.frames += m.l.length;
      this.onTick?.(this.seconds);
      if (this.state === 'recording' && this.seconds >= this.maxSeconds) { this.onLimit?.(); this.stop(); }
    } else if (m.type === 'stopped') { this._resolveStop?.(); }
  }
  get seconds() { return this.frames / this.ctx.sampleRate; }
  get bytesInMemory() { return this.frames * 8; }
  async start() {
    await this.init();
    this.L = []; this.R = []; this.frames = 0;
    this.node.port.postMessage('start'); this.state = 'recording';
  }
  pause() { if (this.state !== 'recording') return; this.node.port.postMessage('pause'); this.state = 'paused'; }
  resume() { if (this.state !== 'paused') return; this.node.port.postMessage('resume'); this.state = 'recording'; }
  stop() {
    if (this.state !== 'recording' && this.state !== 'paused') return Promise.resolve(this.take());
    this.state = 'stopping';
    return new Promise(res => {
      const done = () => { this._resolveStop = null; this.state = 'stopped'; res(this.take()); };
      this._resolveStop = done;
      this.node.port.postMessage('stop');
      setTimeout(() => this._resolveStop === done && done(), 1500); // safety if the audio thread is suspended
    });
  }
  take() {
    const join = parts => { const out = new Float32Array(this.frames); let o = 0; for (const p of parts) { out.set(p.subarray(0, Math.min(p.length, this.frames - o)), o); o += p.length; } return out; };
    return { channels: [join(this.L), join(this.R)], sampleRate: this.ctx.sampleRate, seconds: this.seconds };
  }
  discard() { this.L = []; this.R = []; this.frames = 0; this.state = 'idle'; }
}

let worker = null, workerBroken = false, nextId = 1;
/** Encode in a module worker; falls back to the main thread if workers are unavailable. Input arrays are copied, not consumed. */
export function encodeInWorker(channels, opts) {
  if (!workerBroken && !worker) {
    try { worker = new Worker(new URL('./wav-worker.js', import.meta.url), { type: 'module' }); }
    catch { workerBroken = true; }
  }
  if (workerBroken) return Promise.resolve(encodeWav(channels.map(c => c.slice()), opts));
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const onMsg = e => {
      if (e.data.id !== id) return;
      cleanup();
      e.data.error ? reject(new Error(e.data.error)) : resolve({ buffer: e.data.buffer, info: e.data.info });
    };
    const onErr = () => { cleanup(); workerBroken = true; worker = null; resolve(encodeWav(channels.map(c => c.slice()), opts)); };
    const cleanup = () => { worker?.removeEventListener('message', onMsg); worker?.removeEventListener('error', onErr); };
    worker.addEventListener('message', onMsg); worker.addEventListener('error', onErr);
    worker.postMessage({ id, channels, opts });
  });
}
