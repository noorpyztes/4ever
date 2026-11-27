// Ringkas link (#28): ekstrak link, buang tag sampah, fetch + ringkas AI.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { extractLink, fetchPageText, htmlToText, isDownloadLink, summarizeLink } from '../src/link.js';

test('link: extractLink + isDownloadLink (link video tidak diringkas)', () => {
  assert.equal(extractLink('coba baca ini https://example.com/berita dong'), 'https://example.com/berita');
  assert.equal(extractLink('halo apa kabar'), null);
  assert.equal(isDownloadLink('tolong download https://www.tiktok.com/@x/video/123'), true);
  assert.equal(isDownloadLink('ringkasin https://example.com/artikel'), false);
  assert.equal(isDownloadLink('https://www.instagram.com/reel/abc/'), true);
});

test('link: htmlToText membuang script/style/nav/footer, decode entity', () => {
  const html = `<html><head><title>Berita Penting</title><style>.x{}</style></head>
    <body><nav>menu</nav><script>alert(1)</script><h1>Judul</h1><p>Harga emas naik &amp; turun.</p>
    <footer>copyright</footer></body></html>`;
  const { title, text } = htmlToText(html);
  assert.equal(title, 'Berita Penting');
  assert.match(text, /Judul/);
  assert.match(text, /Harga emas naik & turun\./);
  assert.doesNotMatch(text, /alert|menu|copyright/);
});

test('link: fetchPageText mock fetch (sukses + HTTP error + tipe non-HTML)', async () => {
  const okFetch = async () => ({
    ok: true, headers: { get: () => 'text/html' },
    text: async () => '<html><head><title>T</title></head><body><p>Isi berita.</p></body></html>',
  });
  const ok = await fetchPageText('https://example.com/a', { fetchImpl: okFetch });
  assert.equal(ok.ok, true);
  assert.equal(ok.title, 'T');
  assert.match(ok.text, /Isi berita/);
  const badFetch = async () => ({ ok: false, status: 404 });
  assert.equal((await fetchPageText('https://example.com/404', { fetchImpl: badFetch })).ok, false);
  const pdfFetch = async () => ({
    ok: true, headers: { get: () => 'application/pdf' }, text: async () => '%PDF',
  });
  assert.equal((await fetchPageText('https://example.com/f.pdf', { fetchImpl: pdfFetch })).ok, false);
});

test('link: summarizeLink — fetch gagal -> { ok: false }; sukses -> teks ringkasan', async () => {
  const fail = await summarizeLink('https://example.com/404', {
    fetchPage: async () => ({ ok: false }),
    summarize: async () => ({ ok: true, text: 'x' }),
  });
  assert.equal(fail.ok, false);
  const good = await summarizeLink('https://example.com/a', {
    fetchPage: async () => ({ ok: true, title: 'T', text: 'Isi berita panjang.' }),
    summarize: async ({ title }) => ({ ok: true, text: `Ringkasan: ${title}` }),
  });
  assert.equal(good.ok, true);
  assert.match(good.text, /Ringkasan: T/);
});
