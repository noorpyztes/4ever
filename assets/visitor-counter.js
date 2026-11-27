// Pengunjung unik live (Worker visitor-counter). Tanpa API key; Worker yang hitung per hash IP.
(function () {
  var API = 'https://visitor-counter.instayul01.workers.dev';
  var fmt = function (n) { return Number(n || 0).toLocaleString('id-ID'); };
  var spots = [];
  var proof = document.querySelector('.proof');
  if (proof) {
    var a = document.createElement('span');
    a.className = 'vc-inline';
    a.hidden = true;
    proof.appendChild(a);
    spots.push(a);
  }
  var legal = document.querySelector('footer .f-legal, footer .legal');
  if (legal) {
    var b = document.createElement('span');
    b.className = 'vc-foot';
    b.hidden = true;
    legal.insertBefore(b, legal.children[1] || null);
    spots.push(b);
  }
  if (!spots.length) return;

  function show(d) {
    if (!d || typeof d.total !== 'number') return;
    var t = fmt(d.total) + ' pengunjung unik · ' + fmt(d.today) + ' hari ini';
    spots.forEach(function (el) { el.textContent = (el.className === 'vc-inline' ? ' · ' : 'Pengunjung: ') + t; el.hidden = false; });
  }
  function get(path, opt) {
    return fetch(API + path, opt)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (!d || typeof d.total !== 'number') return null; show(d); return d; })
      .catch(function () { return null; });
  }
  // cukup lapor sekali per hari per browser; Worker tetap dedupe per IP
  var day = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10), key = 'vc_hit', sent = null;
  try { sent = localStorage.getItem(key); } catch (e) {}
  if (sent === day) get('/stats');
  else get('/hit', { method: 'POST' }).then(function (d) { if (d) try { localStorage.setItem(key, day); } catch (e) {} });
  setInterval(function () { if (!document.hidden) get('/stats'); }, 60000);
})();
