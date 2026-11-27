// Short-term chat history: the last N messages per chat, in memory only (never on disk).
// The AI gets the previous messages as context; the summarizer gets the same lines.
export class ChatHistory {
  constructor({ maxMessages = 50, maxChats = 200 } = {}) {
    this.maxMessages = maxMessages;
    this.maxChats = maxChats;
    this.chats = new Map();
    this.seq = 0;
  }

  /** Records one message; returns its id (pass it to lines() to exclude this message). */
  add(chatJid, { sender, text }) {
    const clean = String(text ?? '').trim();
    if (!chatJid || !clean) return null;
    this.seq += 1;
    const entry = { id: this.seq, sender: sender || 'user', text: [...clean].slice(0, 300).join('') };
    let list = this.chats.get(chatJid);
    if (!list) {
      list = [];
      this.chats.set(chatJid, list);
    }
    list.push(entry);
    while (list.length > this.maxMessages) list.shift();
    if (this.chats.size > this.maxChats) this.chats.delete(this.chats.keys().next().value);
    return entry.id;
  }

  /** "Nama: pesan" lines, newest last; `excludeId` drops one entry (usually the current message). */
  lines(chatJid, { excludeId = null } = {}) {
    const list = this.chats.get(chatJid) ?? [];
    return list.filter((e) => e.id !== excludeId).map((e) => `${e.sender}: ${e.text}`);
  }

  count(chatJid, { excludeId = null } = {}) {
    return this.lines(chatJid, { excludeId }).length;
  }
}
