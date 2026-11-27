/** FIFO job queue that runs one job at a time. */
export class JobQueue {
  constructor({ maxPending = Infinity, onError = () => {} } = {}) {
    this.maxPending = maxPending;
    this.onError = onError;
    this.pending = [];
    this.running = false;
  }

  get size() {
    return this.pending.length + (this.running ? 1 : 0);
  }

  /**
   * Adds a job. Returns { accepted: false } when full, otherwise
   * { accepted: true, position, done } where position 0 means it starts now.
   */
  enqueue(job) {
    if (this.pending.length >= this.maxPending) return { accepted: false };
    const position = this.size;
    let resolve;
    const done = new Promise((r) => { resolve = r; });
    this.pending.push({ job, resolve });
    this.#drain();
    return { accepted: true, position, done };
  }

  async #drain() {
    if (this.running) return;
    this.running = true;
    while (this.pending.length) {
      const { job, resolve } = this.pending.shift();
      try {
        resolve({ ok: true, value: await job() });
      } catch (err) {
        this.onError(err);
        resolve({ ok: false, error: err });
      }
    }
    this.running = false;
  }
}

/**
 * Per-key FIFO: jobs of one key run one at a time, in order, with at least `windowMs` between
 * the start of consecutive jobs. A job is refused only when it would wait longer than `maxWaitMs`.
 */
export class PacedQueue {
  constructor({ windowMs, maxWaitMs = Infinity, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    this.windowMs = windowMs;
    this.maxWaitMs = maxWaitMs;
    this.now = now;
    this.sleep = sleep;
    this.tails = new Map();
    this.pending = new Map();
    this.last = new Map();
  }

  /** Lower bound of how long a new job for `key` would wait (ignores how long queued jobs run). */
  waitMs(key) {
    const prev = this.last.get(key);
    const cooldown = prev == null ? 0 : Math.max(0, this.windowMs - (this.now() - prev));
    return cooldown + (this.pending.get(key) ?? 0) * this.windowMs;
  }

  /**
   * Queues `job`. Returns null when it was refused (wait above `maxWaitMs`), otherwise a promise
   * of its result. A failed job does not block the next one.
   */
  run(key, job) {
    if (this.waitMs(key) > this.maxWaitMs) return null;
    this.pending.set(key, (this.pending.get(key) ?? 0) + 1);
    const result = (this.tails.get(key) ?? Promise.resolve()).then(async () => {
      const prev = this.last.get(key);
      const wait = prev == null ? 0 : this.windowMs - (this.now() - prev);
      if (wait > 0) await this.sleep(wait);
      this.last.set(key, this.now());
      const left = this.pending.get(key) - 1;
      if (left > 0) this.pending.set(key, left);
      else this.pending.delete(key);
      return job();
    });
    const tail = result.then(() => {}, () => {}).then(() => {
      if (this.tails.get(key) !== tail) return;
      this.tails.delete(key);
      if (this.last.size > 5000) this.#prune();
    });
    this.tails.set(key, tail);
    return result;
  }

  #prune() {
    const now = this.now();
    for (const [k, t] of this.last) if (!this.tails.has(k) && now - t >= this.windowMs) this.last.delete(k);
  }
}

/**
 * Reply gate shared by AI, static and photo replies, in groups and DMs: replies queue per sender
 * instead of being dropped (groups and DMs only differ in pacing). Returns false only when the
 * message was dropped because its wait would exceed the queue's `maxWaitMs`.
 */
export function createReplyGate({ groupQueue, dmQueue, log = () => {} }) {
  return function gate({ inGroup, senderJid, sender = senderJid }, job) {
    const queue = inGroup ? groupQueue : dmQueue;
    const waitMs = queue.waitMs(senderJid);
    const queued = queue.run(senderJid, job);
    if (!queued) {
      log(`rate-limit: abaikan pesan dari ${sender} (antrean ${inGroup ? 'grup' : 'dm'} lebih dari ${Math.round(queue.maxWaitMs / 1000)} detik)`);
      return false;
    }
    if (waitMs > 0) log(`antre-${inGroup ? 'grup' : 'dm'}: pesan dari ${sender} menunggu ~${Math.ceil(waitMs / 1000)} detik, tetap dibalas`);
    queued.catch((err) => log(`Error saat memproses pesan: ${err.message}`));
    return true;
  };
}
