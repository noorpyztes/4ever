import { WEATHER_DEFAULT_PLACE } from './config.js';

// Words that are about the weather on their own.
const STRONG_RE = /\b(?:hujan|ujan|cuaca|mendung|gerimis|grimis|badai|weather|raining|prakiraan)\b/iu;
// "panas" and "angin" also mean other things ("masuk angin"), so they need a place or a time word.
const WEAK_RE = /\b(?:panas|angin|dingin|cerah|gerah)\b/iu;
const WEAK_CONTEXT_RE = /\b(?:di\s+\p{L}+|sekarang|skrg|hari\s+ini|besok|lusa|nanti|ntar)\b/iu;
const NOT_WEATHER_RE = /\b(?:masuk\s+angin|kabar\s+angin|angin-anginan|buang\s+angin|kipas\s+angin|(?:jas|mantel|jaket|payung)\s+hujan|hujan\s+(?:duit|uang|gol|kritik|hujatan)|panas\s+dalam)\b/iu;

const NOT_WEATHER_ALL_RE = new RegExp(NOT_WEATHER_RE.source, 'giu');

/** True when the message asks about the weather ("Debong Tengah hujan ga?", "cuaca Tegal gimana?"). */
export function isWeatherQuestion(text) {
  if (typeof text !== 'string') return false;
  // "jas hujan", "masuk angin" are not weather, but the rest of the message may still be ("besok hujan ga? bawa jas hujan?").
  const rest = text.replace(NOT_WEATHER_ALL_RE, ' ');
  return STRONG_RE.test(rest) || (WEAK_RE.test(rest) && WEAK_CONTEXT_RE.test(rest));
}

const FILLER = new Set(`hujan ujan cuaca mendung gerimis grimis badai weather raining prakiraan panas angin dingin cerah gerah petir kabut
deras gede kenceng kencang lebat banget bgt parah mulu terus
ga gak gk nggak ngga enggak engga tidak tdk kah ya yah sih dong deh nih tuh kok lah kan
bawa perlu pake pakai turun reda berhenti berenti bakalan kayaknya kayanya sepertinya kira-kira
lagi lg sekarang skrg skrng hari ini saat besok lusa nanti ntar malam malem siang sore pagi tadi barusan
gimana gmn bagaimana apa apakah berapa kapan mau bakal akan masih udah sudah belum blm
di ke daerah wilayah kota sana sini situ luar rumah tempat gue gw gua aku saya lu lo elu kamu kita
dan atau yang ada info cek coba tolong kasih tau tahu dong bang bro gan kak min
is it in the at now today tomorrow how what
yut jirayut hai halo hei woi eh`.split(/\s+/));

/** The place named in a weather question, or '' when it names none. */
export function extractPlace(text) {
  const words = String(text ?? '')
    .replace(/@\d+/g, ' ')
    .replace(NOT_WEATHER_ALL_RE, ' ')
    // "kira besok hujan ga", "kira kira hujan" hedge; "cuaca di Kira" names a town.
    .replace(/(?<!\b(?:di|ke)\s+)\bkira(?:[\s-]+kira)?\b/giu, ' ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w.toLowerCase()));
  return words.slice(0, 5).join(' ');
}

// WMO weather codes -> casual Indonesian. `rain` marks codes where water is falling.
const WMO = [
  [[0], 'cerah', false],
  [[1], 'cerah berawan', false],
  [[2], 'berawan', false],
  [[3], 'mendung', false],
  [[45, 48], 'berkabut', false],
  [[51, 53, 55, 56, 57], 'gerimis', true],
  [[61], 'hujan ringan', true],
  [[63], 'hujan sedang', true],
  [[65, 66, 67], 'hujan lebat', true],
  [[71, 73, 75, 77, 85, 86], 'salju', false],
  [[80], 'hujan ringan', true],
  [[81], 'hujan deras', true],
  [[82], 'hujan deras banget', true],
  [[95, 96, 99], 'badai petir', true],
];

export function describeWeatherCode(code) {
  const hit = WMO.find(([codes]) => codes.includes(Number(code)));
  return hit ? { label: hit[1], rain: hit[2] } : { label: 'kondisi nggak jelas', rain: false };
}

async function fetchJson(url, { fetchImpl, timeoutMs }) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Province nicknames people type after a city name.
const REGION_ALIASES = {
  jabar: 'jawa barat', jateng: 'jawa tengah', jatim: 'jawa timur', jogja: 'yogyakarta', yogya: 'yogyakarta', diy: 'yogyakarta',
  sumut: 'sumatera utara', sumbar: 'sumatera barat', sumsel: 'sumatera selatan', kalbar: 'kalimantan barat', kaltim: 'kalimantan timur',
  kalsel: 'kalimantan selatan', kalteng: 'kalimantan tengah', sulsel: 'sulawesi selatan', sulut: 'sulawesi utara', ntb: 'nusa tenggara barat', ntt: 'nusa tenggara timur',
};

async function geocode(place, opts) {
  // "Debong Tengah Tegal" has no match as a whole; drop trailing words until something does.
  // A dropped word must still describe the hit (its region or country), so "Perth Scotland" is never answered with Perth, Australia.
  const words = place.split(' ');
  for (let n = words.length; n >= 1 && n > words.length - 3; n -= 1) {
    const name = encodeURIComponent(words.slice(0, n).join(' '));
    const dropped = words.slice(n).map((w) => REGION_ALIASES[w.toLowerCase()] ?? w.toLowerCase());
    const data = await fetchJson(`https://geocoding-api.open-meteo.com/v1/search?name=${name}&count=${dropped.length ? 10 : 1}&language=id`, opts);
    const hit = (Array.isArray(data?.results) ? data.results : []).find((r) => {
      if (!Number.isFinite(r?.latitude) || !Number.isFinite(r?.longitude)) return false;
      const region = [r.admin1, r.admin2, r.admin3, r.admin4, r.country].filter(Boolean).join(' ').toLowerCase();
      return dropped.every((w) => region.includes(w));
    });
    if (hit) {
      const name2 = [hit.name, hit.admin2, hit.admin1].filter((p, i, all) => p && all.indexOf(p) === i).join(', ');
      return { name: name2, latitude: hit.latitude, longitude: hit.longitude };
    }
  }
  return null;
}

const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);

/**
 * Live weather from Open-Meteo (free, no key). `place` '' means the default place.
 * Returns { ok: true, place, time, label, raining, precipitation, temperature, humidity, wind, days } or { ok: false }.
 */
export async function fetchWeather(place, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 8_000,
  defaultPlace = WEATHER_DEFAULT_PLACE,
  onError = () => {},
} = {}) {
  try {
    const opts = { fetchImpl, timeoutMs };
    const where = place ? await geocode(place, opts) : defaultPlace;
    if (!where) return { ok: false, reason: 'place' };
    const data = await fetchJson(
      `https://api.open-meteo.com/v1/forecast?latitude=${where.latitude}&longitude=${where.longitude}`
      + '&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m'
      + '&daily=weather_code,precipitation_sum,precipitation_probability_max,temperature_2m_max,temperature_2m_min'
      + '&forecast_days=3&timezone=Asia%2FJakarta',
      opts,
    );
    const cur = data?.current;
    const temperature = num(cur?.temperature_2m);
    if (!cur?.time || temperature === null || num(cur.weather_code) === null) throw new Error('jawaban cuaca tidak lengkap');
    const { label, rain } = describeWeatherCode(cur.weather_code);
    const precipitation = num(cur.precipitation) ?? 0;
    const d = data.daily;
    const days = (Array.isArray(d?.time) ? d.time : []).map((date, i) => ({
      date,
      label: describeWeatherCode(d.weather_code?.[i]).label,
      rainChance: num(d.precipitation_probability_max?.[i]),
      rainSum: num(d.precipitation_sum?.[i]),
      min: num(d.temperature_2m_min?.[i]),
      max: num(d.temperature_2m_max?.[i]),
    }));
    return {
      ok: true,
      place: where.name,
      time: cur.time,
      label,
      raining: rain || precipitation > 0,
      precipitation,
      temperature,
      humidity: num(cur.relative_humidity_2m),
      wind: num(cur.wind_speed_10m),
      days,
    };
  } catch (err) {
    onError(err);
    return { ok: false, reason: 'error' };
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
// Open-Meteo times are already local (Asia/Jakarta): "2026-11-24T16:00".
function formatTime(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?/.exec(iso);
  if (!m) return String(iso);
  const day = `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  return m[4] ? `${day} jam ${m[4]} WIB` : day;
}

const DAY_NAMES = ['Hari ini', 'Besok', 'Lusa'];

/** The measurements as text for the AI: every figure it may quote, nothing else. */
export function weatherContext(w) {
  const lines = [
    `Data cuaca LIVE dari Open-Meteo untuk ${w.place}, diukur ${formatTime(w.time)}:`,
    `- Kondisi sekarang: ${w.label}`,
    `- Sedang hujan: ${w.raining ? `YA, curah hujan ${w.precipitation} mm` : 'TIDAK (curah hujan 0 mm)'}`,
    `- Suhu: ${w.temperature}°C`,
  ];
  if (w.humidity !== null) lines.push(`- Kelembapan: ${w.humidity}%`);
  if (w.wind !== null) lines.push(`- Angin: ${w.wind} km/jam`);
  w.days.slice(0, 3).forEach((d, i) => {
    const parts = [d.label];
    if (d.rainChance !== null) parts.push(`peluang hujan ${d.rainChance}%`);
    if (d.rainSum !== null) parts.push(`total hujan ${d.rainSum} mm`);
    if (d.min !== null && d.max !== null) parts.push(`suhu ${d.min}-${d.max}°C`);
    lines.push(`- Prakiraan ${DAY_NAMES[i].toLowerCase()} (${formatTime(d.date)}): ${parts.join(', ')}`);
  });
  lines.push('Jawab pertanyaan cuacanya pakai data ini: bilang jelas hujan atau nggak (plus mm kalau hujan), suhu, kelembapan, angin, dan jam pengukurannya. Sumbernya sebut "Open-Meteo".');
  return lines.join('\n');
}

/** Fixed casual reply with the same figures, used when the AI cannot phrase the answer. */
export function weatherReply(w) {
  const head = w.raining
    ? `Iya, lagi ${w.label.startsWith('hujan') || w.label === 'gerimis' || w.label === 'badai petir' ? w.label : 'hujan'} nih di ${w.place} 🌧️ curah hujannya ${w.precipitation} mm`
    : `Nggak hujan kok di ${w.place} sekarang, ${w.label} 😎`;
  const facts = [`suhu ${w.temperature}°C`];
  if (w.humidity !== null) facts.push(`kelembapan ${w.humidity}%`);
  if (w.wind !== null) facts.push(`angin ${w.wind} km/jam`);
  return `${head}. ${facts.join(', ')}. Data Open-Meteo, ${formatTime(w.time)}.`;
}
