// Tulisan 4EVER.AI.ID gaya 404: ukuran huruf disesuaikan supaya selebar konten.
(function () {
  document.querySelectorAll('.hero-404').forEach(function (el) {
    function fit() {
      var box = el.parentNode, cs = getComputedStyle(box);
      var avail = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      el.style.fontSize = '100px';
      var w = el.scrollWidth;
      if (w > 0 && avail > 0) el.style.fontSize = Math.floor(100 * avail * 0.985 / w * 10) / 10 + 'px';
    }
    fit();
    addEventListener('resize', fit);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  });
})();
// Footer selalu full-bleed dan menempel di dasar halaman, apa pun padding wadahnya.
(function () {
  var ft = document.querySelector('footer.ed-foot');
  if (!ft) return;
  function snap() {
    ft.style.marginLeft = ft.style.marginRight = ft.style.marginBottom = '';
    var cs = getComputedStyle(ft), r = ft.getBoundingClientRect();
    if (Math.abs(r.left) > 1) {
      var m = parseFloat(cs.marginLeft) - r.left;
      ft.style.setProperty('margin-left', m + 'px', 'important');
      ft.style.setProperty('margin-right', m + 'px', 'important');
    }
    var gap = document.documentElement.scrollHeight - (ft.getBoundingClientRect().bottom + scrollY);
    if (gap > 1 && gap < 200) ft.style.setProperty('margin-bottom', (parseFloat(cs.marginBottom) - gap) + 'px', 'important');
  }
  snap();
  addEventListener('load', snap);
  addEventListener('resize', snap);
})();
// pengunjung unik live di footer
(function () {
  if (document.querySelector('script[src$="visitor-counter.js"]')) return;
  var s = document.createElement('script');
  s.src = '/assets/visitor-counter.js';
  s.defer = true;
  document.head.appendChild(s);
})();
