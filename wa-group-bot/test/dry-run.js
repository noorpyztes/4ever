// Dry run: simulates incoming messages through the routing logic without WhatsApp or Groq.
import { RateLimiter, decide } from '../src/logic.js';

const GROUP = '120363000000000000@g.us';
const now = Date.now();
const ts = Math.floor(now / 1000);
const limiter = new RateLimiter();

const samples = [
  { chatJid: GROUP, senderJid: 'a@s.whatsapp.net', text: 'Jirayut, ibukota Indonesia apa?' },
  { chatJid: GROUP, senderJid: 'a@s.whatsapp.net', text: 'jirayut satu lagi dong' },
  { chatJid: GROUP, senderJid: 'b@s.whatsapp.net', text: 'halo semua' },
  { chatJid: GROUP, senderJid: 'b@s.whatsapp.net', text: '!token' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: '!menu' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'halo, lagi apa?' },
  { chatJid: '1203@g.us', senderJid: 'c@s.whatsapp.net', text: 'halo semua' },
  { chatJid: 'status@broadcast', senderJid: 'c@s.whatsapp.net', text: 'jirayut halo' },
  { chatJid: '1203@g.us', senderJid: 'c@s.whatsapp.net', text: 'jirayut halo' },
  { chatJid: GROUP, senderJid: '62881080031261@s.whatsapp.net', text: 'jirayut' },
  { chatJid: GROUP, senderJid: 'd@s.whatsapp.net', text: 'jirayut pesan lama', messageTimestamp: ts - 600 },
  { chatJid: GROUP, senderJid: 'e@s.whatsapp.net', text: 'yut bikinin video pemerintah' },
  { chatJid: GROUP, senderJid: 'e@s.whatsapp.net', text: 'jirayut buatin video kucing main bola' },
  { chatJid: GROUP, senderJid: 'f@s.whatsapp.net', text: 'yut bikinin video' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'yut bikin video pantai dong' },
  { chatJid: GROUP, senderJid: 'g@s.whatsapp.net', text: 'jirayut berapa 25000*3' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: '20% dari 150000' },
  // Fitur baru (1/2/4/5 + identitas + galian + PII + tombol + burst + gTTS).
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'siapa lu' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'inget ya gw suka kopi' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'lupain nama gw' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'ringkasin dong' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'ringkasin https://example.com/berita' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'cek fakta bumi itu datar' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'jadwal sholat' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: '100 dollar berapa rupiah' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'kuis dong' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'skor kuis' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'ingetin gw 5 menit lagi minum air' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: 'kenalan yuk' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: '/harga' },
  { chatJid: '6281@s.whatsapp.net', senderJid: '6281@s.whatsapp.net', text: '/jam' },
  { chatJid: GROUP, senderJid: 'h@s.whatsapp.net', text: '!kuota' },
  { chatJid: GROUP, senderJid: 'h@s.whatsapp.net', text: '!poll nonton apa | Persib | Timnas' },
  { chatJid: GROUP, senderJid: 'h@s.whatsapp.net', text: '!kemarin' },
  { chatJid: GROUP, senderJid: 'h@s.whatsapp.net', text: '!cari persib' },
  { chatJid: GROUP, senderJid: 'h@s.whatsapp.net', text: '!briefing status' },
  { chatJid: GROUP, senderJid: 'h@s.whatsapp.net', text: 'berapa harga token 5b?' },
  { chatJid: GROUP, senderJid: 'h@s.whatsapp.net', text: 'ya' },
];

for (const s of samples) {
  const d = decide({ fromMe: false, botJids: [], messageTimestamp: ts, now, ...s });
  let result = d.action;
  if (d.action === 'ai') result = limiter.tryAcquire(s.senderJid, now) ? 'ai (reply)' : 'ai (antre, tetap dibalas)';
  if (d.action === 'command') result = d.command === 'video' ? `reply "${d.reply.split('\n')[0]}"` : `command !${d.command}`;
  if (d.action === 'video') result = `video (topik: "${d.prompt}")`;
  if (d.action === 'calc') result = `hitung "${d.reply.split('\n')[0]}"`;
  if (d.action === 'ignore') result = `ignore (${d.reason})`;
  console.log(`${s.chatJid.endsWith('@g.us') ? 'grup' : s.chatJid.endsWith('@broadcast') ? 'status' : '1:1'} | ${s.text.padEnd(38)} -> ${result}`);
}
