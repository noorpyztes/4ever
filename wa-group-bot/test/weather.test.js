import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SEARCH_FAILED_REPLY } from '../src/config.js';
import { answerQuestion } from '../src/search.js';
import { describeWeatherCode, extractPlace, fetchWeather, isWeatherQuestion, weatherContext, weatherReply } from '../src/weather.js';

const json = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });
const GEO = { results: [{ name: 'Debong Tengah', latitude: -6.8885, longitude: 109.1298, admin1: 'Jawa Tengah', admin2: 'Kotamadya Tegal' }] };
const current = (over) => ({
  current: { time: '2026-11-24T16:00', temperature_2m: 29, relative_humidity_2m: 70, precipitation: 0, weather_code: 3, wind_speed_10m: 8.5, ...over },
  daily: {
    time: ['2026-11-24', '2026-11-25'],
    weather_code: [95, 61],
    precipitation_sum: [13.7, 2],
    precipitation_probability_max: [93, 60],
    temperature_2m_max: [32.6, 31],
    temperature_2m_min: [24.8, 24],
  },
});
const RAIN = current({ precipitation: 2.4, weather_code: 63, temperature_2m: 26.8, relative_humidity_2m: 91 });
const DRY = current({});

function mockFetch(forecast, urls = []) {
  return async (url) => {
    urls.push(String(url));
    return String(url).includes('geocoding-api') ? json(GEO) : json(forecast);
  };
}

test('isWeatherQuestion: weather words, with or without a place', () => {
  for (const q of ['Debong Tengah hujan ga?', 'cuaca Tegal hari ini gimana?', 'yut ujan ga', 'mendung ga di sana', 'gerimis ya?', 'ada badai ga', 'di Jakarta panas ga', 'angin kenceng ga sekarang']) {
    assert.equal(isWeatherQuestion(q), true, q);
  }
  for (const q of ['gue masuk angin', 'panas banget hati gue', 'harga emas sekarang', 'lu siapa', '', null]) {
    assert.equal(isWeatherQuestion(q), false, String(q));
  }
});

test('extractPlace: the place name, or empty when none is given', () => {
  assert.equal(extractPlace('Debong Tengah hujan ga?'), 'Debong Tengah');
  assert.equal(extractPlace('jirayut cuaca Tegal hari ini gimana?'), 'Tegal');
  assert.equal(extractPlace('di Jakarta panas ga sekarang'), 'Jakarta');
  assert.equal(extractPlace('@628123 yut hujan ga'), '');
});

test('describeWeatherCode maps WMO codes', () => {
  assert.deepEqual(describeWeatherCode(0), { label: 'cerah', rain: false });
  assert.equal(describeWeatherCode(3).label, 'mendung');
  assert.equal(describeWeatherCode(53).rain, true);
  assert.equal(describeWeatherCode(82).label, 'hujan deras banget');
  assert.equal(describeWeatherCode(95).label, 'badai petir');
  assert.equal(describeWeatherCode(1234).rain, false);
});

test('fetchWeather: raining -> geocodes the place and reports rain with mm', async () => {
  const urls = [];
  const w = await fetchWeather('Debong Tengah', { fetchImpl: mockFetch(RAIN, urls) });
  assert.equal(w.ok, true);
  assert.match(urls[0], /geocoding-api\.open-meteo\.com\/v1\/search\?name=Debong%20Tengah&count=1&language=id/);
  assert.match(urls[1], /api\.open-meteo\.com\/v1\/forecast\?latitude=-6\.8885&longitude=109\.1298&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m/);
  assert.equal(w.place, 'Debong Tengah, Kotamadya Tegal, Jawa Tengah');
  assert.equal(w.raining, true);
  assert.equal(w.precipitation, 2.4);
  assert.equal(w.label, 'hujan sedang');
  const ctx = weatherContext(w);
  assert.match(ctx, /Sedang hujan: YA, curah hujan 2\.4 mm/);
  assert.match(ctx, /26\.8°C/);
  assert.match(ctx, /91%/);
  assert.match(ctx, /8\.5 km\/jam/);
  assert.match(ctx, /24 Nov 2026 jam 16:00 WIB/);
  assert.match(ctx, /Prakiraan besok \(25 Nov 2026\): hujan ringan, peluang hujan 60%/);
  assert.match(weatherReply(w), /^Iya, lagi hujan sedang nih di Debong Tengah.*2\.4 mm/);
});

test('fetchWeather: not raining, no place -> default Debong Tengah without geocoding', async () => {
  const urls = [];
  const w = await fetchWeather('', { fetchImpl: mockFetch(DRY, urls) });
  assert.equal(urls.length, 1);
  assert.match(urls[0], /latitude=-6\.88&longitude=109\.13/);
  assert.equal(w.place, 'Debong Tengah, Tegal');
  assert.equal(w.raining, false);
  assert.match(weatherContext(w), /Sedang hujan: TIDAK/);
  assert.match(weatherReply(w), /^Nggak hujan kok di Debong Tengah, Tegal sekarang, mendung.*29°C.*70%.*8\.5 km\/jam.*16:00 WIB/);
});

test('fetchWeather: API error, timeout, unknown place or incomplete data -> ok false', async () => {
  const errors = [];
  const onError = (e) => errors.push(e.message);
  assert.equal((await fetchWeather('', { fetchImpl: async () => json({}, false, 503), onError })).ok, false);
  assert.equal((await fetchWeather('', { fetchImpl: async () => { throw new Error('timeout'); }, onError })).ok, false);
  assert.equal((await fetchWeather('', { fetchImpl: async () => json({ current: { time: '2026-11-24T16:00' } }), onError })).ok, false);
  assert.deepEqual(errors, ['HTTP 503', 'timeout', 'jawaban cuaca tidak lengkap']);
  const unknown = await fetchWeather('Zzzqq', { fetchImpl: async () => json({}) });
  assert.deepEqual(unknown, { ok: false, reason: 'place' });
});

test('answerQuestion: weather question uses live weather, not the web search', async () => {
  const asked = [];
  const places = [];
  let searches = 0;
  const r = await answerQuestion({ question: 'jirayut Debong Tengah hujan ga?', senderName: 'Afis' }, {
    weather: async (place) => { places.push(place); return fetchWeather(place, { fetchImpl: mockFetch(RAIN) }); },
    search: async () => { searches += 1; return { ok: false }; },
    ask: async (input) => { asked.push(input); return { ok: true, text: 'iya ujan' }; },
  });
  assert.deepEqual(places, ['Debong Tengah']);
  assert.equal(searches, 0);
  assert.match(asked[0].searchContext, /Open-Meteo untuk Debong Tengah/);
  assert.match(asked[0].searchContext, /curah hujan 2\.4 mm/);
  assert.equal(r.text, 'iya ujan');
});

test('answerQuestion: AI down -> fixed reply built from the live figures', async () => {
  const r = await answerQuestion({ question: 'hujan ga?' }, {
    weather: async (place) => fetchWeather(place, { fetchImpl: mockFetch(DRY) }),
    ask: async () => ({ ok: false, text: 'error' }),
  });
  assert.match(r.text, /^Nggak hujan kok di Debong Tengah, Tegal/);
});

test('answerQuestion: weather API fails -> web search; both fail -> honest reply, no guess', async () => {
  const queries = [];
  const asked = [];
  const viaWeb = await answerQuestion({ question: 'yut Tegal hujan ga?' }, {
    weather: async () => ({ ok: false }),
    search: async (q) => { queries.push(q); return { ok: true, context: '1. Tegal diguyur hujan (Radar Tegal)' }; },
    ask: async (input) => { asked.push(input); return { ok: true, text: 'x' }; },
  });
  assert.deepEqual(queries, ['Tegal hujan ga?']);
  assert.equal(asked[0].searchContext, '1. Tegal diguyur hujan (Radar Tegal)');
  assert.equal(viaWeb.text, 'x');

  let asks = 0;
  const none = await answerQuestion({ question: 'Tegal hujan ga?' }, {
    weather: async () => ({ ok: false }),
    search: async () => ({ ok: false }),
    ask: async () => { asks += 1; return { ok: true, text: 'cerah' }; },
  });
  assert.equal(asks, 0);
  assert.equal(none.text, SEARCH_FAILED_REPLY);
});

test('review: verbs are not places, raincoats are not weather, dropped words must match the region', async () => {
  assert.equal(extractPlace('Apakah akan turun hujan?'), '');
  assert.equal(isWeatherQuestion('Harga jas hujan di Jakarta sekarang berapa?'), false);
  assert.equal(isWeatherQuestion('Jakarta hujan ga?'), true);
  const perth = [
    { name: 'Perth', latitude: -31.95, longitude: 115.86, admin1: 'Australia Barat', country: 'Australia' },
    { name: 'Perth', latitude: 56.39, longitude: -3.43, admin1: 'Skotlandia', admin2: 'Perth and Kinross', country: 'Kerajaan Inggris' },
  ];
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (!String(url).includes('geocoding-api')) return ok({ current: { time: '2026-11-24T16:00', temperature_2m: 9, relative_humidity_2m: 80, precipitation: 0, weather_code: 3, wind_speed_10m: 5 } });
    return ok(/name=Perth&/.test(url) ? { results: perth } : {});
  };
  assert.equal((await fetchWeather('Perth Scotland', { fetchImpl })).ok, false);
  const w = await fetchWeather('Perth Skotlandia', { fetchImpl });
  assert.equal(w.ok, true);
  assert.match(urls.at(-1), /latitude=56\.39/);
});

test('review 2: raincoat next to a real rain question, province nicknames, a city named Kira', async () => {
  assert.equal(isWeatherQuestion('Tegal besok hujan ga? Bawa jas hujan?'), true);
  assert.equal(extractPlace('Tegal besok hujan ga? Bawa jas hujan?'), 'Tegal');
  assert.equal(isWeatherQuestion('Harga jas hujan di Jakarta sekarang berapa?'), false);
  assert.equal(extractPlace('Cuaca di Kira sekarang gimana?'), 'Kira');
  assert.equal(extractPlace('kira-kira besok hujan ga'), '');
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (!String(url).includes('geocoding-api')) return ok({ current: { time: '2026-11-24T16:00', temperature_2m: 22, relative_humidity_2m: 80, precipitation: 0, weather_code: 3, wind_speed_10m: 5 } });
    return ok(/name=Bandung&/.test(url) ? { results: [{ name: 'Bandung', latitude: -6.92, longitude: 107.6, admin1: 'Jawa Barat', country: 'Indonesia' }] } : {});
  };
  const w = await fetchWeather('Bandung Jabar', { fetchImpl });
  assert.equal(w.ok, true);
  assert.match(urls.at(-1), /latitude=-6\.92/);
});

test('review: "kira" as a hedge is not a place, "di Kira" is', () => {
  assert.equal(extractPlace('kira besok hujan ga?'), '');
  assert.equal(extractPlace('Kira kira hujan ga ya'), '');
  assert.equal(extractPlace('Cuaca di Kira sekarang gimana?'), 'Kira');
});
