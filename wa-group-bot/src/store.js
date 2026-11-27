// Tiny JSON file store: debounced atomic writes (temp file + rename, mode 600), tolerant reads.
// Same pattern as SentMessageStore in session.js. Data files live under AUTH_DIR, which is
// git-ignored (auth_info/), so user facts, scores, reminders and flows never reach the repo.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

export class JsonStore {
  constructor({ file = null, saveDelayMs = 1000, log = () => {} } = {}) {
    this.file = file;
    this.saveDelayMs = saveDelayMs;
    this.log = log;
    this.timer = null;
    this.pending = null;
  }

  /** Parsed file contents, or null when there is no file / it cannot be read. */
  read() {
    if (!this.file) return null;
    try {
      if (!existsSync(this.file)) return null;
      return JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (err) {
      this.log(`simpanan tidak terbaca (${err.message}), mulai kosong`);
      return null;
    }
  }

  /** Queue a debounced write of `data` (skipped entirely when there is no file). */
  save(data) {
    this.pending = data;
    if (!this.file) return;
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), this.saveDelayMs);
      this.timer.unref?.();
    }
  }

  /** Writes the latest queued data to disk now (atomic: temp file + rename). */
  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.file || this.pending === null) return;
    try {
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.pending), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (err) {
      this.log(`gagal menyimpan ke disk: ${err.message}`);
    }
  }
}
