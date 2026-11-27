// Jadwal sholat (#33, Aladhan) + kurs mata uang (Frankfurter). Keduanya gratis, tanpa key.
// Dipakai juga oleh briefing pagi (#2 galian): jadwal sholat Tegal tiap pagi.
import { CURRENCY_ERROR_REPLY, PRAYER_ERROR_REPLY } from './config.js';

export const DEFAULT_PRAYER_CITY = 'Tegal';
export const ALADHAN_URL = 'https://api.aladhan.com/v1/timingsByCity';
export const FRANKFURTER_URL = 'https://api.frankfurter.app/latest';

const PRAYER_ORDER = ['Subuh', 'Dzuhur', 'Ashar', 'Maghrib', 'Isya'];
const PRAYER_KEYS = { Subuh: 'Fajr', Dzuhur: 'Dhuhr', Ashar: 'Asr', Maghrib: 'Maghrib', Isya: 'Isha' };

const PRAYER_RE = /\b(?:jadwal\s+)?(?:sholat|shalat|solat|adzan|azan)\b/iu;
const MAGHRIB_RE = /\bmaghrib\b/iu;

/** "jadwal sholat Jakarta" / "maghrib jam berapa" -> { city } atau null. */
export function parsePrayerRequest(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  if (!PRAYER_RE.test(s) && !MAGHRIB_RE.test(s)) return null;
  const city = s
    .replace(/^(?:tolong\s+|coba\s+)?(?:jadwal\s+)?(?:sholat|shalat|solat|adzan|azan)\s*/iu, '')
    .replace(/\b(?:jam\s+berapa|kapan|hari\s+ini|besok)\b/giu, '')
    .replace(/\b(?:subuh|dzuhur|zuhur|ashar|asar|maghrib|isya|isha)\b/giu, '') // nama waktu sholat bukan kota
    .replace(/[?.!,]+$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { city: city || DEFAULT_PRAYER_CITY };
}

/** Aladhan timingsByCity -> { ok, city, date, timings: {Subuh, Dzuhur, Ashar, Maghrib, Isya} }. */
export async function fetchPrayerTimes(city = DEFAULT_PRAYER_CITY, { fetchImpl = globalThis.fetch, timeoutMs = 10_000, onError = () => {} } = {}) {
  try {
    const params = new URLSearchParams({ city, country: 'Indonesia', method: '11' });
    const res = await fetchImpl(`${ALADHAN_URL}?${params}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const timings = data?.data?.timings;
    if (!timings) throw new Error('tanpa jadwal');
    const out = {};
    for (const [label, key] of Object.entries(PRAYER_KEYS)) {
      const raw = String(timings[key] ?? '').split(' ')[0];
      if (!/^\d{2}:\d{2}$/.test(raw)) throw new Error(`jam ${label} tidak valid`);
      out[label] = raw;
    }
    return {
      ok: true,
      city: data?.data?.meta?.timezone ? city : city,
      date: data?.data?.date?.readable ?? '',
      timings: out,
    };
  } catch (err) {
    onError(err);
    return { ok: false };
  }
}

export function prayerReply({ city, date, timings }) {
  const lines = PRAYER_ORDER.map((name) => `• ${name} — ${timings[name]} WIB`);
  return [`🕌 *Jadwal Sholat ${city}*${date ? ` (${date})` : ''}`, '', ...lines].join('\n');
}

/** Satu baris meme-style per waktu sholat, buat briefing pagi (lucu soal bangunnya, sopan soal ibadahnya). */
export function prayerJokes(timings) {
  return {
    Subuh: `Subuh ${timings.Subuh} — bangun woy, jangan kebablasan tidur 😴 Alarm bunyi, mata masih nempel di kasur? Gas mandi, wudhu, sholat dulu baru lanjut rebahan.`,
    Dzuhur: `Dzuhur ${timings.Dzuhur} — istirahat siang, perut udah bunyi? Sholat dulu biar makannya tenang 😄`,
    Ashar: `Ashar ${timings.Ashar} — sore-sore gini jangan cuma scroll doang, sempatin sholat ya 📱➡️🕌`,
    Maghrib: `Maghrib ${timings.Maghrib} — maghrib jangan kelewat, ini waktunya paling singkat, gas langsung! 🌇`,
    Isya: `Isya ${timings.Isya} — tutup hari dengan sholat, abis itu bebas mau rebahan sampai pagi 😌`,
  };
}

const CURRENCY_NAMES = { usd: 'USD', dollar: 'USD', dolar: 'USD', eur: 'EUR', euro: 'EUR', sgd: 'SGD', ringgit: 'MYR', myr: 'MYR', yen: 'JPY', jpy: 'JPY' };
const CURRENCY_RE = /\b(?:kurs|dollar|dolar|usd|eur|euro)\b/iu;

/** "kurs" / "100 dollar berapa rupiah" / "1 usd" -> { amount, from } atau null. */
export function parseCurrencyRequest(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  if (!CURRENCY_RE.test(s)) return null;
  const amountMatch = s.match(/(\d+(?:[.,]\d+)?)\s*(?:dollar|dolar|usd|eur|euro|sgd|ringgit|myr|yen|jpy)?/iu);
  const codeMatch = s.match(/\b(usd|dollar|dolar|eur|euro|sgd|ringgit|myr|yen|jpy)\b/iu);
  const amount = amountMatch ? Number(amountMatch[1].replace(',', '.')) : 1;
  const from = CURRENCY_NAMES[(codeMatch?.[1] ?? 'usd').toLowerCase()] ?? 'USD';
  return { amount: Number.isFinite(amount) && amount > 0 ? amount : 1, from };
}

/** Frankfurter: 1 `from` = ? IDR. Returns { ok, from, rate }. */
export async function fetchRate(from = 'USD', { fetchImpl = globalThis.fetch, timeoutMs = 10_000, onError = () => {} } = {}) {
  try {
    const params = new URLSearchParams({ from, to: 'IDR' });
    const res = await fetchImpl(`${FRANKFURTER_URL}?${params}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const rate = Number(data?.rates?.IDR);
    if (!Number.isFinite(rate) || rate <= 0) throw new Error('kurs tidak valid');
    return { ok: true, from, rate };
  } catch (err) {
    onError(err);
    return { ok: false };
  }
}

const idr = (n) => `Rp${Math.round(n).toLocaleString('id-ID')}`;

export function currencyReply({ amount, from, rate }) {
  const total = amount * rate;
  const lines = [`💵 *Kurs ${from} → IDR*`, '', `1 ${from} = ${idr(rate)}`];
  if (amount !== 1) lines.push(`${amount} ${from} = ${idr(total)}`);
  return lines.join('\n');
}

export { CURRENCY_ERROR_REPLY, PRAYER_ERROR_REPLY };
