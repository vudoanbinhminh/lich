/* Instant click (kiểu instant.page, viết riêng, không phụ thuộc bên thứ 3).
   Tải trước trang cùng nguồn khi rê chuột 65ms hoặc ngay lúc chạm/nhấn; kết nối trước tới trang ngoài. */
(function () {
  'use strict';
  var done = {}, timer = null, c = navigator.connection;
  if (c && (c.saveData || /2g/.test(c.effectiveType || ''))) return;
  function add(rel, href) {
    if (done[rel + href]) return; done[rel + href] = 1;
    var l = document.createElement('link'); l.rel = rel; l.href = href;
    if (rel === 'preconnect') l.crossOrigin = '';
    document.head.appendChild(l);
  }
  function target(e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || a.target === '_blank' && a.origin === location.origin) return null;
    if (a.hasAttribute('download') || /^(mailto|tel|javascript)/.test(a.getAttribute('href'))) return null;
    return a;
  }
  function warm(a) {
    if (a.origin === location.origin) {
      if (a.pathname === location.pathname && a.search === location.search) return;
      add('prefetch', a.href.split('#')[0]);
    } else if (a.protocol === 'https:') {
      add('preconnect', a.origin);
    }
  }
  document.addEventListener('mouseover', function (e) {
    var a = target(e); if (!a) return;
    clearTimeout(timer); timer = setTimeout(function () { warm(a); }, 65);
    a.addEventListener('mouseleave', function () { clearTimeout(timer); }, { once: true });
  }, { passive: true });
  ['touchstart', 'mousedown'].forEach(function (ev) {
    document.addEventListener(ev, function (e) { var a = target(e); if (a) warm(a); }, { passive: true });
  });
})();
