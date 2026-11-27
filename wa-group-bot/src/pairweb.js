// Web pairing (4ever.ai.id/wa-pair.html): the VPS has no public port, so while unlinked the bot polls the
// wa-pair Worker for a number someone typed on the page and reports the resulting code back to it.
export const WEB_PAIR_POLL_MS = 5_000;
// A pairing code dies with the socket it was requested on (~160 s after the first QR).
export const WEB_PAIR_CODE_TTL_SEC = 150;

export class WebPairPoller {
  constructor({ url, secret, isWaiting, onRequest, fetchFn = globalThis.fetch, log = () => {}, intervalMs = WEB_PAIR_POLL_MS }) {
    this.url = String(url).replace(/\/+$/, '');
    this.secret = secret;
    this.isWaiting = isWaiting;
    this.onRequest = onRequest;
    this.fetch = fetchFn;
    this.log = log;
    this.intervalMs = intervalMs;
    this.timer = null;
    this.busy = false;
    this.failing = false;
  }

  headers() {
    return { Authorization: `Bearer ${this.secret}`, 'Content-Type': 'application/json' };
  }

  async tick() {
    if (this.busy || !this.isWaiting()) return;
    this.busy = true;
    try {
      const res = await this.fetch(`${this.url}/bot/next`, { headers: this.headers(), signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (this.failing) this.log('Pairing web: Worker bisa dihubungi lagi.');
      this.failing = false;
      if (body?.id && body?.number) await this.onRequest({ id: body.id, number: body.number });
    } catch (err) {
      if (!this.failing) this.log(`Pairing web: gagal hubungi Worker (${err.message}); dicoba terus tiap ${this.intervalMs / 1000} detik.`);
      this.failing = true;
    } finally {
      this.busy = false;
    }
  }

  async report(id, result) {
    try {
      const res = await this.fetch(`${this.url}/bot/result`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ id, ...result }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return true;
    } catch (err) {
      this.log(`Pairing web: gagal kirim hasil (${result.status}) ke Worker: ${err.message}`);
      return false;
    }
  }

  start() {
    if (!this.timer) this.timer = setInterval(() => this.tick(), this.intervalMs);
    return this;
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }
}
