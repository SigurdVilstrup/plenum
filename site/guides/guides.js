(function () {
  // Loops carry data-autoplay, not autoplay, so nothing moves without JS or under reduced motion.
  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.querySelectorAll('video[data-autoplay]').forEach(function (v) {
    if (still) { v.controls = true; return; }
    v.muted = true;
    var p = v.play();
    if (p && p.catch) p.catch(function () { v.controls = true; });
  });

  // Highlight the ToC entry for the section in view (same as the blog).
  var links = Array.prototype.slice.call(document.querySelectorAll('.toc a[href^="#"]'));
  var secs = links.map(function (a) { return document.querySelector(a.getAttribute('href')); }).filter(Boolean);
  if (!secs.length || !('IntersectionObserver' in window)) return;
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      links.forEach(function (a) {
        a.classList.toggle('active', a.getAttribute('href') === '#' + e.target.id);
      });
    });
  }, { rootMargin: '-15% 0px -70% 0px' });
  secs.forEach(function (s) { io.observe(s); });
})();
