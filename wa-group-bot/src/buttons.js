// Tombol quick-reply (Baileys 7).
//
// HASIL GALIAN (baca langsung dari node_modules/@whiskeysockets/baileys):
// - Proto WA punya `buttonsMessage` { contentText, footerText, buttons: [{ buttonId,
//   buttonText: { displayText }, type: 1 }], headerType: 1 } dan balasan tap masuk sebagai
//   `buttonsResponseMessage` { selectedButtonId, selectedDisplayText }.
// - TAPI `sock.sendMessage` TIDAK mendukung buttonsMessage: `generateWAMessageContent`
//   tidak punya cabang buttons/interactive — pesan tanpa kunci media jatuh ke
//   `prepareWAMessageMedia` yang throw Boom('Invalid media type', 400).
// - Jalan yang benar: bangun pesan mentah dengan `generateWAMessageFromContent` lalu kirim
//   lewat `sock.relayMessage`. Itu yang dipakai bot.js (sendWithButtons).
// - Render tombol TIDAK dijamin di semua klien WA (terutama iOS lama; pesan interaktif
//   dibatasi untuk akun bisnis). Kalau relay gagal / tidak ada, bot jatuh ke teks biasa.
//   Jadi tombol = bonus, bukan satu-satunya jalan: teks perintahnya tetap bisa diketik.
export const MAX_BUTTONS = 3;
export const MAX_BUTTON_LABEL_CHARS = 20;

/** Tombol-tombol yang dipakai bot (id = teks perintah yang dikirim saat tombol di-tap). */
export const MENU_BUTTONS = [
  { id: '!token', label: 'Harga token' },
  { id: '!promo', label: 'Promo' },
  { id: '!musik', label: 'Musik' },
];
export const TOKEN_BUTTONS = [
  { id: '!menu', label: 'Menu' },
  { id: '!promo', label: 'Promo' },
];

/**
 * Bangun konten buttonsMessage (maks 3 tombol). Returns null kalau tombol tidak valid.
 * type 1 = reply button (tap -> balasan buttonsResponseMessage dengan buttonId).
 */
export function buildButtonsMessage(text, buttons) {
  const list = (buttons ?? []).filter((b) => b?.id && b?.label).slice(0, MAX_BUTTONS);
  if (!text?.trim() || !list.length) return null;
  return {
    buttonsMessage: {
      contentText: String(text),
      footerText: 'Jirayut 🤖',
      buttons: list.map((b) => ({
        buttonId: String(b.id),
        buttonText: { displayText: [...String(b.label)].slice(0, MAX_BUTTON_LABEL_CHARS).join('') },
        type: 1,
      })),
      headerType: 1,
    },
  };
}

/** ID tombol yang di-tap user ('' kalau bukan tap tombol). */
export function extractButtonTap(content) {
  if (!content || typeof content !== 'object') return '';
  return content.buttonsResponseMessage?.selectedButtonId
    || content.templateButtonReplyMessage?.selectedId
    || content.interactiveResponseMessage?.body?.text
    || '';
}
