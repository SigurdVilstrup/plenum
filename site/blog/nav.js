// Header turns into a glass bar once the page scrolls.
(function () {
  var head = document.querySelector('header.site-head');
  if (!head) return;
  function onScroll() { head.classList.toggle('is-scrolled', window.scrollY > 4); }
  onScroll();
  addEventListener('scroll', onScroll, { passive: true });
  requestAnimationFrame(function () { head.classList.add('nav-ready'); });
})();
