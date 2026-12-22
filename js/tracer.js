export class Tracer {
  constructor() { this.n = 0; this.start(); }
  start() {
    this.w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.w.onmessage = ({ data }) => { const p = this.wait; if (!p || data.id !== p.id) return; this.wait = null; data.error ? p.no(new Error(data.error)) : p.ok(data.result); };
    this.w.onerror = (e) => { const p = this.wait; this.wait = null; p?.no(new Error(e.message || 'The tracing engine could not start.')); };
  }
  /** Runs a trace. A newer call replaces an unfinished one, which then resolves to null. */
  run(image, segment, trace) {
    if (this.wait) { this.wait.ok(null); this.wait = null; this.w.terminate(); this.start(); this.sent = null; }
    return new Promise((ok, no) => {
      this.wait = { id: ++this.n, ok, no };
      this.w.postMessage({ id: this.n, image: this.sent === image ? undefined : image, segment, trace });
      this.sent = image;
    });
  }
}
