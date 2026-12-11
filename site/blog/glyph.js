(function () {
  var canvases = document.querySelectorAll('canvas[data-glyph]');
  if (!canvases.length) return;

  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var WHITE = 'rgba(247, 248, 248, ';
  var BLUE = 'rgba(122, 132, 224, ';
  var CORE = 'rgba(94, 106, 210, ';

  // Shared wall-clock epoch across navigations so motion keeps moving continuously.
  var epochKey = 'plenum-glyph-epoch';
  var epoch = Number(sessionStorage.getItem(epochKey) || 0);
  if (!epoch || !Number.isFinite(epoch)) {
    epoch = Date.now();
    try { sessionStorage.setItem(epochKey, String(epoch)); } catch (_) {}
  }

  function storeOrigin(kind, el) {
    try {
      var r = el.getBoundingClientRect();
      sessionStorage.setItem('plenum-glyph-open', JSON.stringify({
        kind: kind,
        ts: Date.now(),
        rect: { left: r.left, top: r.top, width: r.width, height: r.height }
      }));
    } catch (_) {}
  }

  document.addEventListener('click', function (e) {
    var link = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!link) return;
    var href = link.getAttribute('href') || '';
    var kind = href.indexOf('lane-resources') !== -1 ? 'lane-resources'
      : href.indexOf('fast-git') !== -1 ? 'fast-git'
      : href.indexOf('stays-on-your-machine') !== -1 ? 'stays-local'
      : '';
    if (!kind) return;
    var box = document.querySelector('[data-glyph-box="' + kind + '"]') || link;
    storeOrigin(kind, box);
  });

  // Fixed mid-page glyph: drift with scroll progress so it always stays partly on-screen.
  var heroBoxes = [];
  var parallaxRaf = 0;

  function scrollProgress() {
    var el = document.scrollingElement || document.documentElement;
    var max = Math.max(1, el.scrollHeight - window.innerHeight);
    var y = window.scrollY || window.pageYOffset || el.scrollTop || 0;
    var p = y / max;
    if (p < 0) return 0;
    if (p > 1) return 1;
    return p;
  }

  // Vertical drift in px: starts centered (0), eases down ~28vh by page end — still overlapping.
  function parallaxOffset() {
    if (reduce) return 0;
    return scrollProgress() * window.innerHeight * 0.28;
  }

  function applyParallax() {
    parallaxRaf = 0;
    var y = parallaxOffset();
    for (var i = 0; i < heroBoxes.length; i++) {
      var box = heroBoxes[i];
      if (!box || box.classList.contains('is-entering')) continue;
      box.style.transform = 'translate3d(0, ' + y + 'px, 0)';
    }
  }

  function requestParallax() {
    if (parallaxRaf) return;
    parallaxRaf = requestAnimationFrame(applyParallax);
  }

  function settleHero(box) {
    if (!box) return;
    // Drop WAAPI fill:forwards so scroll parallax can own transform.
    if (box.getAnimations) {
      var anims = box.getAnimations();
      for (var a = 0; a < anims.length; a++) anims[a].cancel();
    }
    box.style.opacity = '';
    box.style.filter = '';
    box.classList.remove('is-entering');
    box.classList.add('is-bg');
    box.style.transform = 'translate3d(0, ' + parallaxOffset() + 'px, 0)';
  }

  // One motion: grow into fixed mid-page side park while blurring into the resting bg state.
  function runHeroExpand(canvas) {
    if (canvas.getAttribute('data-size') !== 'hero') return;
    var box = canvas.parentElement;
    if (!box) return;
    if (heroBoxes.indexOf(box) === -1) heroBoxes.push(box);
    var kind = canvas.getAttribute('data-glyph');
    var payload = null;
    try {
      var raw = sessionStorage.getItem('plenum-glyph-open');
      if (raw) {
        payload = JSON.parse(raw);
        sessionStorage.removeItem('plenum-glyph-open');
      }
    } catch (_) {}

    function finish() {
      settleHero(box);
      requestParallax();
    }

    // Resting CSS is already large + mid + side-offset + blur. Reduced motion skips the fly-in.
    if (reduce || typeof box.animate !== 'function') {
      finish();
      return;
    }

    var dest = box.getBoundingClientRect();
    if (!(dest.width > 0 && dest.height > 0)) {
      finish();
      return;
    }

    var fromX = 0;
    var fromY = 0;
    var fromScale = 0.14;
    var hasOrigin = payload && payload.kind === kind && Date.now() - payload.ts < 3000 && payload.rect && payload.rect.width > 0;
    var endY = parallaxOffset();
    if (hasOrigin) {
      fromX = (payload.rect.left + payload.rect.width / 2) - (dest.left + dest.width / 2);
      fromY = (payload.rect.top + payload.rect.height / 2) - (dest.top + dest.height / 2);
      fromScale = Math.max(0.08, Math.min(0.3, payload.rect.width / dest.width));
    } else {
      fromScale = 0.2;
      fromY = 64;
      fromX = box.getAttribute('data-side') === 'right' ? -72 : 72;
    }

    box.classList.add('is-entering');
    box.classList.remove('is-bg');

    // Keep a little blur on the way in so the canvas box never reads as a hard rectangle.
    var anim = box.animate([
      {
        transform: 'translate(' + fromX + 'px, ' + fromY + 'px) scale(' + fromScale + ')',
        opacity: 0.95,
        filter: 'blur(8px)'
      },
      {
        transform: 'translate(0, ' + endY + 'px) scale(1)',
        opacity: 0.4,
        filter: 'blur(18px)'
      }
    ], {
      duration: hasOrigin ? 860 : 720,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'forwards'
    });
    anim.onfinish = finish;
  }

  function stroke(ctx, rgbaPrefix, alpha, width) {
    ctx.strokeStyle = rgbaPrefix + alpha.toFixed(3) + ')';
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  function fill(ctx, rgbaPrefix, alpha) {
    ctx.fillStyle = rgbaPrefix + alpha.toFixed(3) + ')';
  }

  function circle(ctx, x, y, r, rgbaPrefix, alpha, width) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    stroke(ctx, rgbaPrefix, alpha, width);
    ctx.stroke();
  }

  function arc(ctx, x, y, r, a0, a1, rgbaPrefix, alpha, width) {
    ctx.beginPath();
    ctx.arc(x, y, r, a0, a1);
    stroke(ctx, rgbaPrefix, alpha, width);
    ctx.stroke();
  }

  function line(ctx, x0, y0, x1, y1, rgbaPrefix, alpha, width) {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    stroke(ctx, rgbaPrefix, alpha, width);
    ctx.stroke();
  }

  function disc(ctx, x, y, r, rgbaPrefix, alpha) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    fill(ctx, rgbaPrefix, alpha);
    ctx.fill();
  }

  // Sparse distant star dust for oversized hero canvases.
  function drawStarfield(ctx, w, h, t, seed) {
    var n = 48;
    for (var i = 0; i < n; i++) {
      var px = ((Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453) % 1);
      if (px < 0) px = -px;
      var py = ((Math.sin(seed * 39.346 + i * 11.135) * 23421.631) % 1);
      if (py < 0) py = -py;
      var tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 0.7 + i * 1.7));
      var x = px * w;
      var y = py * h;
      disc(ctx, x, y, i % 7 === 0 ? 1.6 : 0.9, i % 5 === 0 ? BLUE : WHITE, 0.22 * tw);
    }
  }

  // Shared baseline + three lane nodes tethered into one resource ring.
  function drawLaneResources(ctx, w, h, t, isThumb) {
    var cx = w / 2;
    var cy = h / 2;
    var unit = Math.min(w, h) * (isThumb ? 0.36 : 0.46);
    var lw = isThumb ? 1.35 : 2.1;

    if (!isThumb) drawStarfield(ctx, w, h, t, 1.7);

    // Soft guide rings (broken arcs so they read as figures, not a solid disc)
    var rings = isThumb ? 2 : 4;
    for (var g = 0; g < rings; g++) {
      var gr = unit * (0.55 + g * 0.16);
      var ga0 = t * (g % 2 === 0 ? 0.08 : -0.11) + g * 0.4;
      arc(ctx, cx, cy, gr, ga0, ga0 + 4.2, WHITE, 0.18 + g * 0.05, lw * (0.55 + g * 0.08));
      arc(ctx, cx, cy, gr, ga0 + Math.PI, ga0 + Math.PI + 1.35, BLUE, 0.28 + g * 0.06, lw * 0.7);
    }

    // Shared core (baseline resource) — filled plate + rings
    disc(ctx, cx, cy, unit * 0.28, CORE, 0.16);
    circle(ctx, cx, cy, unit * 0.28, BLUE, 0.85, lw * 1.2);
    circle(ctx, cx, cy, unit * 0.14, WHITE, 0.78, lw * 0.9);
    disc(ctx, cx, cy, unit * 0.05, BLUE, 0.95);

    // Three lane nodes orbiting the shared core
    var orbitDist = unit * 0.5;
    var laneR = unit * 0.2;
    for (var k = 0; k < 3; k++) {
      var orbitAng = t * 0.22 + (k * Math.PI * 2) / 3;
      var lx = cx + Math.cos(orbitAng) * orbitDist;
      var ly = cy + Math.sin(orbitAng) * orbitDist;

      // Tether into the shared core
      line(ctx, cx, cy, lx, ly, BLUE, 0.45, lw * 0.75);

      // Lane body: filled node + spokes + sweep
      disc(ctx, lx, ly, laneR, WHITE, 0.05);
      circle(ctx, lx, ly, laneR, WHITE, 0.72, lw * 0.9);
      var localSpin = -t * (0.42 + k * 0.06);
      for (var s = 0; s < 3; s++) {
        var ang = localSpin + (s * Math.PI * 2) / 3;
        var ix = lx + Math.cos(ang) * laneR * 0.58;
        var iy = ly + Math.sin(ang) * laneR * 0.58;
        line(ctx, lx, ly, ix, iy, BLUE, 0.6, lw * 0.7);
        disc(ctx, ix, iy, lw * 0.95, BLUE, 0.85);
      }
      disc(ctx, lx, ly, unit * 0.035, WHITE, 0.9);

      // Sweeping open arc around each lane (motion cue)
      arc(ctx, lx, ly, laneR * 1.28, localSpin, localSpin + 1.45, BLUE, 0.55, lw * 0.85);
    }
  }

  // Angular-momentum swirl: concentric tracks + three spiral arms.
  function drawFastGit(ctx, w, h, t, isThumb) {
    var cx = w / 2;
    var cy = h / 2;
    var maxR = Math.min(w, h) * (isThumb ? 0.4 : 0.48);
    var lw = isThumb ? 1.3 : 2.0;
    var tracks = isThumb ? 5 : 9;

    if (!isThumb) drawStarfield(ctx, w, h, t, 2.3);
    disc(ctx, cx, cy, maxR * 0.92, CORE, 0.04);

    for (var ring = 1; ring <= tracks; ring++) {
      var u = ring / tracks;
      var radius = maxR * (0.14 + 0.86 * u);
      var omega = (0.7 - 0.45 * u) * (ring % 2 === 0 ? 1 : -0.82);
      var a0 = t * omega;
      var gap = 0.55 + 0.25 * Math.sin(t * 1.0 + ring);
      var sweep = Math.PI * 2 - gap;
      var isBlue = ring === 2 || ring === 5 || ring === 8;
      arc(
        ctx, cx, cy, radius, a0, a0 + sweep,
        isBlue ? BLUE : WHITE,
        isBlue ? 0.72 : 0.28 + 0.22 * (1 - u),
        lw * (isBlue ? 1.15 : 0.75)
      );

      // Tick marks on every other track
      if (ring % 2 === 0) {
        for (var i = 0; i < 6; i++) {
          var a = a0 + (i / 6) * sweep;
          var x0 = cx + Math.cos(a) * (radius - lw * 2.4);
          var y0 = cy + Math.sin(a) * (radius - lw * 2.4);
          var x1 = cx + Math.cos(a) * (radius + lw * 2.4);
          var y1 = cy + Math.sin(a) * (radius + lw * 2.4);
          line(ctx, x0, y0, x1, y1, isBlue ? BLUE : WHITE, 0.45, lw * 0.65);
        }
      }
    }

    // Three spiral arms into the hub
    var arms = 3;
    var steps = isThumb ? 18 : 30;
    for (var arm = 0; arm < arms; arm++) {
      var armOffset = (arm * Math.PI * 2) / arms + t * 0.42;
      ctx.beginPath();
      for (var s = 0; s < steps; s++) {
        var f = s / (steps - 1);
        var r = maxR * (0.08 + 0.88 * f);
        var theta = armOffset + (1 - f) * 2.2;
        var x = cx + Math.cos(theta) * r;
        var y = cy + Math.sin(theta) * r;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      stroke(ctx, CORE, isThumb ? 0.95 : 0.62, lw * (isThumb ? 1.25 : 0.95));
      ctx.stroke();
    }

    // Hub
    disc(ctx, cx, cy, maxR * 0.1, BLUE, isThumb ? 0.25 : 0.14);
    circle(ctx, cx, cy, maxR * 0.1, WHITE, isThumb ? 0.95 : 0.7, lw * 0.9);
    disc(ctx, cx, cy, maxR * 0.04, WHITE, isThumb ? 1 : 0.85);
  }

  // Sealed ring with one gate: data orbits inside and turns back at the wall;
  // a single dot (the update check) goes out through the gap and returns.
  function drawStaysLocal(ctx, w, h, t, isThumb) {
    var cx = w / 2;
    var cy = h / 2;
    var R = Math.min(w, h) * (isThumb ? 0.4 : 0.46);
    var lw = isThumb ? 1.35 : 2.1;
    var gateA = -Math.PI / 2;
    var gateW = isThumb ? 0.2 : 0.13;

    if (!isThumb) drawStarfield(ctx, w, h, t, 3.1);
    disc(ctx, cx, cy, R, CORE, 0.05);

    // The wall: closed except for the gate, plus a faint inner track.
    arc(ctx, cx, cy, R, gateA + gateW, gateA - gateW + Math.PI * 2, WHITE, 0.62, lw * 1.15);
    var ia = t * 0.06;
    arc(ctx, cx, cy, R * 0.82, ia, ia + 4.6, WHITE, 0.14, lw * 0.6);
    arc(ctx, cx, cy, R * 0.82, ia + Math.PI, ia + Math.PI + 1.1, BLUE, 0.3, lw * 0.6);

    // Data: drifts out toward the wall, lights it, turns back.
    var n = isThumb ? 7 : 11;
    for (var i = 0; i < n; i++) {
      var a = t * (0.16 + (i % 3) * 0.05) * (i % 2 ? -1 : 1) + (i * Math.PI * 2) / n;
      var reach = 0.5 + 0.5 * Math.sin(t * (0.55 + i * 0.07) + i * 1.9);
      var r = R * (0.32 + 0.58 * reach);
      var px = cx + Math.cos(a) * r;
      var py = cy + Math.sin(a) * r;
      var near = Math.max(0, (reach - 0.82) / 0.18);
      if (near > 0) arc(ctx, cx, cy, R, a - 0.22, a + 0.22, BLUE, 0.9 * near, lw * 1.6);
      disc(ctx, px, py, lw * (i % 4 === 0 ? 1.5 : 1.05), i % 4 === 0 ? BLUE : WHITE, 0.55 + 0.35 * reach);
    }

    // Gate traffic: out through the gap and back, then quiet.
    var period = 7;
    var p = ((t % period) + period) % period / period;
    var gx = cx + Math.cos(gateA) * R;
    var gy = cy + Math.sin(gateA) * R;
    line(ctx, gx, gy - lw * 3, gx, gy - R * (isThumb ? 0.18 : 0.3), WHITE, 0.18, lw * 0.6);
    if (p < 0.6) {
      var q = Math.sin((p / 0.6) * Math.PI);
      var dy = R * (0.36 + (isThumb ? 0.78 : 0.92) * q);
      disc(ctx, cx, cy - dy, lw * 1.6, BLUE, 0.95);
      disc(ctx, cx, cy - dy, lw * 3.4, BLUE, 0.16);
    }

    // Keyhole core: the Keychain.
    var k = R * 0.2;
    disc(ctx, cx, cy, k, CORE, 0.2);
    circle(ctx, cx, cy, k, BLUE, 0.85, lw * 1.1);
    disc(ctx, cx, cy - k * 0.18, k * 0.26, WHITE, 0.92);
    ctx.beginPath();
    ctx.moveTo(cx - k * 0.12, cy - k * 0.1);
    ctx.lineTo(cx + k * 0.12, cy - k * 0.1);
    ctx.lineTo(cx + k * 0.2, cy + k * 0.48);
    ctx.lineTo(cx - k * 0.2, cy + k * 0.48);
    ctx.closePath();
    fill(ctx, WHITE, 0.92);
    ctx.fill();
  }

  var items = [];
  for (var i = 0; i < canvases.length; i++) {
    var canvas = canvases[i];
    var ctx = canvas.getContext && canvas.getContext('2d', { alpha: true });
    if (!ctx) continue;
    var item = {
      canvas: canvas,
      ctx: ctx,
      kind: canvas.getAttribute('data-glyph'),
      isThumb: canvas.getAttribute('data-size') === 'thumb',
      w: 0,
      h: 0,
      dpr: 1
    };
    items.push(item);
    runHeroExpand(canvas);
  }

  // Safety: any hero that never entered the expand path still settles into bg blur.
  for (var j = 0; j < items.length; j++) {
    if (items[j].isThumb) continue;
    (function (heroBox) {
      if (!heroBox || heroBox.classList.contains('is-entering') || heroBox.classList.contains('is-bg')) return;
      settleHero(heroBox);
    })(items[j].canvas.parentElement);
  }

  function resizeAll() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      // clientWidth/clientHeight ignore active WAAPI/ViewTransition transform scales.
      it.w = Math.max(40, it.canvas.clientWidth || (it.isThumb ? 116 : 560));
      it.h = Math.max(40, it.canvas.clientHeight || (it.isThumb ? 84 : 210));
      it.dpr = dpr;
      it.canvas.width = Math.round(it.w * dpr);
      it.canvas.height = Math.round(it.h * dpr);
      it.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function renderFrame() {
    var t = reduce ? 0 : (Date.now() - epoch) * 0.001;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      it.ctx.clearRect(0, 0, it.w, it.h);
      if (it.kind === 'fast-git') {
        drawFastGit(it.ctx, it.w, it.h, t, it.isThumb);
      } else if (it.kind === 'stays-local') {
        drawStaysLocal(it.ctx, it.w, it.h, t, it.isThumb);
      } else {
        drawLaneResources(it.ctx, it.w, it.h, t, it.isThumb);
      }
    }
  }

  var raf = 0;
  function tick() {
    if (!document.hidden) renderFrame();
    if (!reduce) {
      raf = requestAnimationFrame(tick);
    } else {
      raf = 0;
    }
  }

  function start() {
    resizeAll();
    renderFrame();
    if (!reduce && !raf) {
      raf = requestAnimationFrame(tick);
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !reduce && !raf) {
      raf = requestAnimationFrame(tick);
    }
  });
  addEventListener('resize', function () {
    resizeAll();
    renderFrame();
    requestParallax();
  });
  addEventListener('scroll', requestParallax, { passive: true });

  start();
  requestParallax();
})();
