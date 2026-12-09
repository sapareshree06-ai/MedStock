/* The store's spirit animal: a serpent from the Rod of Asclepius, following the cursor,
   orbiting hovered glass cards with a living border highlight, and leaving a delicate
   short-lived particle trail. */
(() => {
  const cv = document.getElementById("spirit");
  if (!cv) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { cv.remove(); return; }

  const ctx = cv.getContext("2d");
  let W, H;
  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  addEventListener("resize", resize);

  const N = 38, GAP = 10;
  const mouse = { x: W * 0.5, y: H * 0.5, last: performance.now() };

  // Button / card border orbit state (button takes priority over enclosing card)
  const BUTTON_SELECTOR = "button, .pill, .nav-item, .risk-pill, .link, summary";
  const CARD_SELECTOR = ".sell-card, .movement-stat, .facts, .movement-chart-card, .risk-hero, .risk-banner, .glass.form";
  let hoveredTarget = null; // { el, kind: "button" | "card" }
  let orbitProgress = 0;    // 0..1 around target perimeter

  function targetMoodHue(el) {
    if (!el) return 162;
    if (el.querySelector?.(".sell-badge.will_expire")) return 6;
    if (el.querySelector?.(".sell-badge.tight")) return 36;
    if (el.querySelector?.(".sell-badge.no_sales")) return 155;
    return 162;
  }

  function targetRadius(el, r) {
    const raw = parseFloat(getComputedStyle(el).borderRadius);
    const fallback = el.matches(BUTTON_SELECTOR) ? Math.min(r.width, r.height) * 0.5 : 24;
    if (!Number.isFinite(raw) || raw <= 0) return fallback;
    return Math.min(raw, r.width * 0.5, r.height * 0.5);
  }

  addEventListener("pointermove", (e) => {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    mouse.last = performance.now();

    const btn = e.target?.closest?.(BUTTON_SELECTOR) || null;
    const card = btn ? null : (e.target?.closest?.(CARD_SELECTOR) || null);
    const nextEl = btn || card;
    const nextKind = btn ? "button" : card ? "card" : null;

    if (nextEl !== hoveredTarget?.el) {
      hoveredTarget = nextEl ? { el: nextEl, kind: nextKind } : null;
      if (nextEl) {
        const r = nextEl.getBoundingClientRect();
        const cx = r.left + r.width * 0.5;
        const cy = r.top + r.height * 0.5;
        const ang = Math.atan2(mouse.y - cy, mouse.x - cx);
        orbitProgress = ((ang / (Math.PI * 2)) + 1.25) % 1;
      }
    }
  });

  // Compute a smooth point along a rounded rectangle's perimeter (p in 0..1)
  function pointOnRoundedRect(r, p, rad = 24) {
    const w = Math.max(40, r.width);
    const h = Math.max(40, r.height);
    const rr = Math.min(rad, w * 0.45, h * 0.45);
    const straightW = w - 2 * rr;
    const straightH = h - 2 * rr;
    const arcLen = (Math.PI * rr) / 2;
    const perim = 2 * straightW + 2 * straightH + 4 * arcLen;
    let d = ((p % 1) + 1) % 1 * perim;

    // Top edge
    if (d < straightW) return { x: r.left + rr + d, y: r.top };
    d -= straightW;
    // Top-right corner
    if (d < arcLen) {
      const a = -Math.PI / 2 + (d / arcLen) * (Math.PI / 2);
      return { x: r.right - rr + Math.cos(a) * rr, y: r.top + rr + Math.sin(a) * rr };
    }
    d -= arcLen;
    // Right edge
    if (d < straightH) return { x: r.right, y: r.top + rr + d };
    d -= straightH;
    // Bottom-right corner
    if (d < arcLen) {
      const a = (d / arcLen) * (Math.PI / 2);
      return { x: r.right - rr + Math.cos(a) * rr, y: r.bottom - rr + Math.sin(a) * rr };
    }
    d -= arcLen;
    // Bottom edge
    if (d < straightW) return { x: r.right - rr - d, y: r.bottom };
    d -= straightW;
    // Bottom-left corner
    if (d < arcLen) {
      const a = Math.PI / 2 + (d / arcLen) * (Math.PI / 2);
      return { x: r.left + rr + Math.cos(a) * rr, y: r.bottom - rr + Math.sin(a) * rr };
    }
    d -= arcLen;
    // Left edge
    if (d < straightH) return { x: r.left, y: r.bottom - rr - d };
    d -= straightH;
    // Top-left corner
    const a = Math.PI + (d / arcLen) * (Math.PI / 2);
    return { x: r.left + rr + Math.cos(a) * rr, y: r.top + rr + Math.sin(a) * rr };
  }

  let loadingOrbit = false;
  window.SpiritSnake = {
    setLoading(active) {
      loadingOrbit = Boolean(active);
      document.body.classList.toggle("is-ocr-loading", loadingOrbit);
      if (loadingOrbit) {
        mouse.x = W * 0.5;
        mouse.y = H * 0.45;
      }
    },
  };

  const head = { x: W * 0.5, y: H * 0.5, vx: 0, vy: 0 };
  const pts = Array.from({ length: N }, (_, i) => ({ x: head.x - i * GAP, y: head.y }));
  const P = pts.map(() => ({ x: 0, y: 0 }));
  let t = 0, prev = performance.now();

  // Interactive states: dash target, spin celebration, and spine shimmer hue
  let dashTarget = null;
  let boost = 0;        // 0..1 extra slither energy
  let celebrateT = 0;   // > 0 does a playful loop around cursor
  let baseHue = 162;    // emerald pine default
  let shimmer = 0;      // 0..1 glow pulse down the spine

  // Short-lived micro-particle trail
  const particles = [];
  const MAX_PARTICLES = 75;
  let particleAccum = 0;

  function spawnParticle(x, y, hue, speed) {
    if (particles.length >= MAX_PARTICLES) particles.shift();
    const ang = Math.random() * Math.PI * 2;
    const drift = 0.15 + Math.random() * 0.35;
    particles.push({
      x: x + (Math.random() - 0.5) * 4,
      y: y + (Math.random() - 0.5) * 4,
      vx: Math.cos(ang) * drift,
      vy: Math.sin(ang) * drift - 0.08,
      r: 0.9 + Math.min(1.4, speed * 0.08) + Math.random() * 0.8,
      life: 1,
      decay: 0.032 + Math.random() * 0.022, // fades in ~320-520ms
      hue,
    });
  }

  window.spiritAnimal = {
    dash(x, y, hue = 162) {
      if (typeof x === "number" && typeof y === "number") {
        dashTarget = { x, y, until: performance.now() + 340 };
      }
      baseHue = hue;
      boost = 1;
      shimmer = 1;
    },
    dashToElement(el, hue = 162) {
      if (!el) return this.dash(mouse.x, mouse.y, hue);
      const r = el.getBoundingClientRect();
      this.dash(r.left + r.width * 0.5, r.top + r.height * 0.5, hue);
    },
    celebrate() {
      celebrateT = 1;
      boost = 1;
      shimmer = 1;
      baseHue = 152;
    },
    setMood(hue) {
      baseHue = hue;
    },
  };

  function frame(now) {
    const dt = Math.min((now - prev) / 16.67, 3);
    prev = now; t += dt * (0.016 + boost * 0.024);

    boost = Math.max(0, boost - 0.022 * dt);
    shimmer = Math.max(0, shimmer - 0.018 * dt);
    if (celebrateT > 0) celebrateT = Math.max(0, celebrateT - 0.018 * dt);

    // Clear hovered target if detached from DOM or hidden
    if (hoveredTarget && (!hoveredTarget.el.isConnected || hoveredTarget.el.offsetParent === null)) {
      hoveredTarget = null;
    }

    // Target priority: dash -> celebration -> loading/idle figure-8 -> button/card orbit (>5s rest) -> cursor
    let tx = mouse.x, ty = mouse.y;
    let isOrbiting = false;
    let orbitRect = null;
    let orbitRad = 24;
    let orbitKind = null;

    if (dashTarget && now < dashTarget.until) {
      tx = dashTarget.x;
      ty = dashTarget.y;
    } else if (celebrateT > 0) {
      const a = (1 - celebrateT) * Math.PI * 4;
      const radius = 56 * Math.sin(celebrateT * Math.PI);
      tx += Math.cos(a) * radius;
      ty += Math.sin(a) * radius;
    } else if (loadingOrbit || (!hoveredTarget && now - mouse.last > 2200)) {
      const speedMul = loadingOrbit ? 1.25 : 1.0;
      const radiusX = loadingOrbit ? Math.min(165, W * 0.22) : 130;
      const radiusY = loadingOrbit ? 68 : 55;
      tx += Math.cos(t * 0.8 * speedMul) * radiusX;
      ty += Math.sin(t * 1.6 * speedMul) * radiusY;
      baseHue += (162 - baseHue) * 0.04 * dt;
    } else if (hoveredTarget && now - mouse.last > 5000) {
      orbitRect = hoveredTarget.el.getBoundingClientRect();
      if (orbitRect.width > 0 && orbitRect.height > 0) {
        isOrbiting = true;
        orbitKind = hoveredTarget.kind;
        orbitRad = targetRadius(hoveredTarget.el, orbitRect);
        const perim = 2 * (orbitRect.width + orbitRect.height);
        const stepPx = orbitKind === "button" ? 2.6 : 4.0;
        orbitProgress = (orbitProgress + (stepPx * dt) / Math.max(80, perim)) % 1;
        const pt = pointOnRoundedRect(orbitRect, orbitProgress, orbitRad);
        tx = pt.x;
        ty = pt.y;
        const targetHue = targetMoodHue(hoveredTarget.el);
        baseHue += (targetHue - baseHue) * 0.08 * dt;
      }
    } else {
      baseHue += (162 - baseHue) * 0.04 * dt;
    }

    // Spring towards target
    const pull = (dashTarget && now < dashTarget.until) ? 0.036 : isOrbiting ? 0.045 : 0.012;
    head.vx += (tx - head.x) * pull * dt;
    head.vy += (ty - head.y) * pull * dt;
    const damp = Math.pow(isOrbiting ? 0.82 : 0.88, dt);
    head.vx *= damp; head.vy *= damp;
    head.x += head.vx * dt; head.y += head.vy * dt;
    const speed = Math.hypot(head.vx, head.vy);

    // Body follows the leader at a fixed gap.
    pts[0].x = head.x; pts[0].y = head.y;
    for (let i = 1; i < N; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = a.x - b.x, dy = a.y - b.y, d = Math.hypot(dx, dy) || 1;
      if (d > GAP) { b.x += dx * (d - GAP) / d; b.y += dy * (d - GAP) / d; }
    }

    // Slither: travelling wave sideways, gentler while hugging a card border.
    const amp = isOrbiting
      ? Math.min(4.2, 1.4 + speed * 0.35)
      : Math.min(9.5, 1.5 + speed * 0.7 + boost * 3.2);
    for (let i = 0; i < N; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(N - 1, i + 1)];
      const ang = Math.atan2(a.y - b.y, a.x - b.x);
      const off = Math.sin(t * 7 - i * 0.42) * amp * Math.min(1, i / 6) * (1 - i / (N * 1.4));
      P[i].x = pts[i].x + Math.cos(ang + Math.PI / 2) * off;
      P[i].y = pts[i].y + Math.sin(ang + Math.PI / 2) * off;
    }

    // Spawn tiny trail particles when moving
    if (speed > 0.55 || boost > 0.15) {
      particleAccum += (speed * 0.35 + (boost > 0.15 ? 0.6 : 0)) * dt;
      while (particleAccum >= 1) {
        particleAccum -= 1;
        // Emit from mid-body and tail tip for a subtle organic wake
        const idx = Math.random() < 0.65 ? N - 1 : Math.floor(N * 0.55);
        spawnParticle(P[idx].x, P[idx].y, baseHue, speed);
      }
    }

    ctx.clearRect(0, 0, W, H);

    // Living border highlight on the hovered button or card
    if (isOrbiting && orbitRect) {
      ctx.save();
      const glowR = orbitKind === "button" ? 64 : 130;
      const grad = ctx.createRadialGradient(P[0].x, P[0].y, 3, P[0].x, P[0].y, glowR);
      grad.addColorStop(0, `hsla(${baseHue}, 58%, 48%, 0.45)`);
      grad.addColorStop(1, `hsla(${baseHue}, 58%, 48%, 0)`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = orbitKind === "button" ? 1.8 : 2.2;
      ctx.beginPath();
      ctx.roundRect(orbitRect.left, orbitRect.top, orbitRect.width, orbitRect.height, orbitRad);
      ctx.stroke();
      ctx.restore();
    }

    // Draw fading micro-particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= p.decay * dt;
      if (p.life <= 0) {
        particles.splice(i, 1);
        continue;
      }
      ctx.fillStyle = `hsla(${p.hue}, 42%, 44%, ${(p.life * 0.55).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * p.life, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.lineCap = "round";

    for (let i = N - 1; i >= 1; i--) {
      const w = 1.6 + 8.2 * Math.pow(1 - i / N, 0.75);
      const pulse = shimmer > 0 ? Math.max(0, Math.sin((1 - shimmer) * Math.PI * 2 - i * 0.25)) * shimmer * 18 : 0;
      ctx.strokeStyle = `hsl(${baseHue}, ${32 + pulse}%, ${17 + (i / N) * 40 + pulse * 0.6}%)`;
      ctx.lineWidth = w + pulse * 0.08;
      ctx.beginPath(); ctx.moveTo(P[i].x, P[i].y); ctx.lineTo(P[i - 1].x, P[i - 1].y); ctx.stroke();
      ctx.strokeStyle = `rgba(255,255,255,${0.16 + shimmer * 0.22})`;
      ctx.lineWidth = w * 0.32;
      ctx.beginPath(); ctx.moveTo(P[i].x, P[i].y); ctx.lineTo(P[i - 1].x, P[i - 1].y); ctx.stroke();
    }

    // Head, eyes and a flicking tongue.
    const ang = Math.atan2(P[0].y - P[2].y, P[0].x - P[2].x);
    ctx.save();
    ctx.translate(P[0].x, P[0].y); ctx.rotate(ang);
    const flick = boost > 0.2 ? 1 : Math.pow(Math.max(0, Math.sin(t * 2.4)), 14);
    if (flick > 0.02) {
      const L = 14 * flick;
      ctx.strokeStyle = "#8e3a32"; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(8, 0); ctx.lineTo(8 + L, 0);
      ctx.moveTo(8 + L, 0); ctx.lineTo(8 + L + 4, -3);
      ctx.moveTo(8 + L, 0); ctx.lineTo(8 + L + 4, 3); ctx.stroke();
    }
    ctx.fillStyle = "#12302b";
    ctx.beginPath(); ctx.ellipse(1, 0, 10, 6.6, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#e8eeea";
    ctx.beginPath(); ctx.arc(3.5, -3, 1.5, 0, Math.PI * 2); ctx.arc(3.5, 3, 1.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();

