import test from 'node:test';
import assert from 'node:assert/strict';
import { CALC_BIG_REPLY, CALC_ZERO_REPLY, formatNumber, parseCalc, parseNumber } from '../src/calc.js';
import { decide } from '../src/logic.js';

const value = (t) => parseCalc(t)?.value;

test('calc: perkalian, pembagian, tambah, kurang', () => {
  assert.equal(value('7x8'), 56);
  assert.equal(value('7 × 8'), 56);
  assert.equal(value('berapa 25000*3'), 75000);
  assert.equal(value('100 dibagi 8'), 12.5);
  assert.equal(value('10 : 4'), 2.5);
  assert.equal(value('berapa 144/12?'), 12);
  assert.equal(value('50 ribu kurang 12.500'), 37500);
  assert.equal(value('-3 + 5'), 2);
  assert.equal(parseCalc('7x8').reply, '7 × 8 = *56*');
});

test('calc: persen', () => {
  assert.equal(value('20% dari 150000'), 30000);
  assert.equal(value('20 persen dari 150.000'), 30000);
  assert.equal(value('150.000 + 10%'), 165000);
  assert.equal(value('200000 - 25%'), 150000);
  assert.equal(value('1,5 juta x 20%'), 300000);
  assert.equal(value('10 % 3'), 1);
  assert.equal(parseCalc('20% dari 150000').reply, '20% dari 150.000 = *30.000*');
});

test('calc: kurung, urutan operasi, pangkat', () => {
  assert.equal(value('(2+3) x 4'), 20);
  assert.equal(value('2 + 3 * 4'), 14);
  assert.equal(value('((10 - 4) / 3) ^ 2'), 4);
  assert.equal(value('2^10'), 1024);
  assert.equal(value('-2^2'), -4);
  assert.equal(value('2 ** 3 ** 2'), 512);
  assert.equal(
    parseCalc('jirayut (2+3) x 4 = ?').reply,
    '(2 + 3) × 4 = *20*\nCaranya:\n• 2 + 3 = 5\n• 5 × 4 = 20',
  );
});

test('calc: desimal dan pemisah ribuan', () => {
  assert.equal(value('2,5 + 1,5'), 4);
  assert.equal(value('0.1+0.2'), 0.3);
  assert.equal(value('berapa 1/3'), 0.333333333333);
  assert.equal(value('1.250.000,50 + 0,50'), 1250001);
  assert.equal(value('1,000,000 / 4'), 250000);
  assert.equal(parseNumber('150.000'), 150000);
  assert.equal(parseNumber('1.5'), 1.5);
  assert.equal(parseNumber('1.2.3'), null);
  assert.equal(formatNumber(1234567.5), '1.234.567,5');
  assert.equal(formatNumber(-0.25), '-0,25');
});

test('calc: bagi nol dan angka kegedean dijawab jujur', () => {
  assert.deepEqual(parseCalc('berapa 10/0'), { expression: '10 ÷ 0', value: null, reply: CALC_ZERO_REPLY });
  assert.equal(parseCalc('9^999').reply, CALC_BIG_REPLY);
});

test('calc: yang bukan hitungan murni ditolak', () => {
  for (const text of [
    'halo', '5', '50%', '-5', 'harga 5000', 'jam 7-8', 'halo 7x8 bro apa kabar', '12:30', '24/7', '10/10', '24/11/2026',
    '17-8-1945', '0812-3456-7890', '((2+3)*4', '2 +', '3 dari 5', '1.2.3 + 4', 'kurang 5', '2 kali',
    'process.exit(1)', '1+1; require("fs")', 'constructor.constructor("return 1")()', '2+2 // x', '1e999*2', '7x8 `id`',
    `${'1+'.repeat(120)}1`, `${'('.repeat(30)}1+1${')'.repeat(30)}`, null, undefined, 42,
  ]) {
    assert.equal(parseCalc(text), null, String(text));
  }
});

test('calc: routing — dihitung kode di DM dan di grup, tanpa perlu disapa (balas semua)', () => {
  const BOT = '628111@s.whatsapp.net';
  const USER = '628222@s.whatsapp.net';
  const GROUP = '120363000000000000@g.us';
  const base = { botJids: [BOT], senderJid: USER, fromMe: false, messageTimestamp: 1_000, now: 1_000_000 };
  assert.deepEqual(decide({ ...base, chatJid: USER, text: '7x8' }), { action: 'calc', expression: '7 × 8', reply: '7 × 8 = *56*' });
  assert.equal(decide({ ...base, chatJid: GROUP, text: 'jirayut berapa 25000*3' }).reply, '25.000 × 3 = *75.000*');
  assert.equal(decide({ ...base, chatJid: GROUP, text: 'berapa 20% dari 150000?' }).action, 'calc');
  assert.equal(decide({ ...base, chatJid: GROUP, text: '7x8' }).action, 'calc');
  assert.equal(decide({ ...base, chatJid: USER, text: 'berapa harga emas hari ini' }).action, 'ai');
  assert.equal(decide({ ...base, chatJid: USER, text: 'gue beli 3 x 2 minggu lalu' }).action, 'ai');
});
