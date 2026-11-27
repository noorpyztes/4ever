// Jadwal sholat (#33, Aladhan, default Tegal) + kurs (Frankfurter).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  currencyReply,
  fetchPrayerTimes,
  fetchRate,
  parseCurrencyRequest,
  parsePrayerRequest,
  prayerReply,
} from '../src/prayer.js';

const aladhanFetch = async () => ({
  ok: true,
  json: async () => ({
    data: {
      timings: { Fajr: '04:30', Sunrise: '05:45', Dhuhr: '11:50', Asr: '15:10', Maghrib: '17:55', Isha: '19:05' },
      meta: { timezone: 'Asia/Jakarta' },
      date: { readable: '25 Nov 2026' },
    },
  }),
});

test('prayer: parsePrayerRequest — trigger + kota opsional', () => {
  assert.deepEqual(parsePrayerRequest('jadwal sholat'), { city: 'Tegal' });
  assert.deepEqual(parsePrayerRequest('maghrib jam berapa'), { city: 'Tegal' });
  assert.deepEqual(parsePrayerRequest('jadwal sholat jakarta'), { city: 'jakarta' }); // kota apa adanya, tanpa kapitalisasi
  assert.deepEqual(parsePrayerRequest('adzan subuh jam berapa'), { city: 'Tegal' });
  assert.equal(parsePrayerRequest('halo apa kabar'), null);
});

test('prayer: fetchPrayerTimes mock Aladhan — Tegal default + kota lain', async () => {
  const tegal = await fetchPrayerTimes('Tegal', { fetchImpl: aladhanFetch });
  assert.equal(tegal.ok, true);
  assert.equal(tegal.city, 'Tegal');
  assert.equal(tegal.date, '25 Nov 2026');
  assert.deepEqual(tegal.timings, { Subuh: '04:30', Dzuhur: '11:50', Ashar: '15:10', Maghrib: '17:55', Isya: '19:05' });
  const jakarta = await fetchPrayerTimes('Jakarta', { fetchImpl: aladhanFetch });
  assert.equal(jakarta.city, 'Jakarta');
  const fail = await fetchPrayerTimes('Tegal', { fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(fail.ok, false);
  const reply = prayerReply(tegal);
  assert.match(reply, /Jadwal Sholat Tegal/);
  assert.match(reply, /Subuh — 04:30 WIB/);
  assert.match(reply, /Maghrib — 17:55 WIB/);
});

test('prayer: parseCurrencyRequest + fetchRate mock Frankfurter + currencyReply', async () => {
  assert.deepEqual(parseCurrencyRequest('kurs'), { amount: 1, from: 'USD' });
  assert.deepEqual(parseCurrencyRequest('100 dollar berapa rupiah'), { amount: 100, from: 'USD' });
  assert.deepEqual(parseCurrencyRequest('1 usd'), { amount: 1, from: 'USD' });
  assert.deepEqual(parseCurrencyRequest('50 euro berapa'), { amount: 50, from: 'EUR' });
  assert.equal(parseCurrencyRequest('halo'), null);
  const rate = await fetchRate('USD', {
    fetchImpl: async () => ({ ok: true, json: async () => ({ rates: { IDR: 16300 } }) }),
  });
  assert.deepEqual(rate, { ok: true, from: 'USD', rate: 16300 });
  const reply = currencyReply({ amount: 100, from: 'USD', rate: 16300 });
  assert.match(reply, /1 USD = Rp16\.300/);
  assert.match(reply, /100 USD = Rp1\.630\.000/);
  const fail = await fetchRate('USD', { fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(fail.ok, false);
});
