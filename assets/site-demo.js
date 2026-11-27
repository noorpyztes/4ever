// Komponen bersama tema editorial: jam WIB live (HH:MM:SS) + cuaca sesuai lokasi GPS pengunjung (default Tegal).
(function () {
  function tick() {
    try {
      var t = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' }).format(new Date()).replace(/\./g, ':');
      document.querySelectorAll('[data-clock]').forEach(function (el) { el.textContent = t + ' WIB'; });
    } catch (e) {}
  }
  tick(); setInterval(tick, 1000);

  var els = document.querySelectorAll('[data-wx]');
  if (!els.length || !window.fetch) return;
  var W = { 0: 'Cerah', 1: 'Cerah berawan', 2: 'Berawan', 3: 'Mendung', 45: 'Berkabut', 48: 'Berkabut', 51: 'Gerimis', 53: 'Gerimis', 55: 'Gerimis lebat',
    56: 'Gerimis', 57: 'Gerimis', 61: 'Hujan ringan', 63: 'Hujan', 65: 'Hujan lebat', 66: 'Hujan', 67: 'Hujan lebat', 71: 'Salju', 73: 'Salju', 75: 'Salju',
    77: 'Butiran salju', 80: 'Hujan lokal', 81: 'Hujan lokal', 82: 'Hujan deras', 85: 'Hujan salju ringan', 86: 'Hujan salju lebat',
    95: 'Badai petir', 96: 'Badai petir', 97: 'Badai petir lebat', 99: 'Badai petir' };
  // lokasi HANYA dari GPS browser (izin sekali, hasil disimpan di localStorage); kalau tidak ada -> Tegal. Tidak pernah dari IP.
  var TEGAL = { lat: -6.8694, lon: 109.1402, city: 'Tegal' }, KEY = 'wx_loc', DENY = 'wx_gps_denied', FRESH = 30 * 60 * 1000, cur = null;
  function put(t) { els.forEach(function (el) { el.textContent = t; }); }
  function getJSON(u) { return fetch(u).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); }
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} return null; }
  function saved() { try { var o = JSON.parse(ls(KEY)); if (o && typeof o.lat === 'number' && typeof o.lon === 'number' && o.city) return o; } catch (e) {} return null; }
  function show(loc) {
    cur = loc;
    return getJSON('https://api.open-meteo.com/v1/forecast?latitude=' + loc.lat.toFixed(2) + '&longitude=' + loc.lon.toFixed(2) + '&current=temperature_2m,weather_code&timezone=auto')
      .then(function (d) { var c = d.current; put(loc.city + ' ' + Math.round(c.temperature_2m) + '°C ' + (W[c.weather_code] || 'Berawan')); })
      .catch(function () { put(loc.city + ' · cuaca sedang tidak tersedia'); });
  }
  function byGPS(prev) {
    navigator.geolocation.getCurrentPosition(function (pos) {
      ls(DENY, null);
      // dibulatkan ±100 m: cukup untuk nama kelurahan, tidak mengirim titik persis
      var lat = Math.round(pos.coords.latitude * 1000) / 1000, lon = Math.round(pos.coords.longitude * 1000) / 1000;
      var near = prev && Math.abs(prev.lat - lat) < 0.005 && Math.abs(prev.lon - lon) < 0.005;
      // masih di sekitar lokasi tersimpan (±500 m): pakai nama tersimpan, tidak perlu reverse-geocode ulang
      (near ? Promise.resolve(prev.city) : getJSON('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&accept-language=id&lat=' + lat.toFixed(3) + '&lon=' + lon.toFixed(3))
        .then(function (d) {
          var a = d.address || {}, area = a.village || a.suburb || a.neighbourhood || a.quarter || a.hamlet || a.city_district || '',
            city = a.city || a.town || a.municipality || a.county || a.state_district || '';
          if (!area && !city) throw 0;
          return area && city && area !== city ? area + ', ' + city : (area || city);
        })
        .catch(function () { return 'Lokasimu'; }))
        .then(function (name) {
          var loc = { lat: lat, lon: lon, city: name, t: Date.now() };
          ls(KEY, JSON.stringify(loc));
          show(loc);
        });
    }, function (err) {
      // GPS ditolak / tidak tersedia / timeout -> Tegal; hanya penolakan izin yang diingat
      if (err && err.code === 1) { ls(DENY, '1'); ls(KEY, null); }
      if (cur !== TEGAL) show(TEGAL);
    }, { timeout: 10000, maximumAge: 5 * 60 * 1000 });
  }
  var prev = saved();
  if (navigator.geolocation && navigator.permissions && navigator.permissions.query) {
    // cek izin dulu, supaya koordinat tersimpan tidak dipakai lagi setelah izin lokasi dicabut
    navigator.permissions.query({ name: 'geolocation' }).then(function (p) {
      if (p.state === 'denied') { ls(DENY, '1'); ls(KEY, null); show(TEGAL); return; }
      if (p.state === 'granted') { show(prev || TEGAL); byGPS(prev); return; } // perbarui posisi HP diam-diam, tanpa pop-up
      // browser akan bertanya (mis. Safari): pakai hasil yang baru disimpan agar tidak minta izin di tiap halaman
      var fresh = prev && Date.now() - (prev.t || 0) < FRESH;
      show(fresh ? prev : TEGAL);
      if (!fresh && ls(DENY) !== '1') byGPS(prev);
    }, function () { show(prev || TEGAL); if (ls(DENY) !== '1') byGPS(prev); });
  } else {
    show(prev || TEGAL);
    if (navigator.geolocation && ls(DENY) !== '1' && !(prev && Date.now() - (prev.t || 0) < FRESH)) byGPS(prev);
  }
  setInterval(function () { if (cur) show(cur); }, 15 * 60 * 1000);
})();
