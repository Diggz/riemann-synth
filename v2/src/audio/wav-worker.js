// Module worker: encodes WAV files off the main thread.
import { encodeWav } from './wav.js';

self.onmessage = e => {
  const { id, channels, opts } = e.data;
  try {
    const { buffer, info } = encodeWav(channels, opts);
    self.postMessage({ id, buffer, info }, [buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
