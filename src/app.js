/*
 * Whip Cracker — app bootstrap.
 *
 * Responsibilities (separate from whip.js per spec §7):
 *   - input handling (mouse tracking, drag state)
 *   - the requestAnimationFrame loop (fixed-timestep-ish simulation)
 *   - wiring: crack event → renderer.impact() + audio.crack() + audio.sayLine()
 *   - UI: crack counter, close button, pass-through toggle (Tauri), quit
 *
 * Two Tauri window modes, selected by URL query:
 *   index.html?mode=overlay  → the full-screen transparent whip surface
 *   index.html?mode=pill     → the small always-interactive control pill
 * In a plain browser (no Tauri), the page IS the overlay and the pill is
 * embedded in the corner so everything still works.
 *
 * The pill markup is IDENTICAL in both modes and wired by one function
 * (wirePill) so the close button, pass-through toggle and counter behave the
 * same everywhere — the widget can never trap you on screen.
 */
(function () {
  "use strict";

  const params = new URLSearchParams(window.location.search);
  const MODE = params.get("mode") || "overlay";
  const IS_TAURI = !!(window.__TAURI__ && window.__TAURI__.core);

  const canvas = document.getElementById("stage");
  const pillEl = document.getElementById("pill");
  const counterEl = document.getElementById("crack-count");
  const modeBtn = document.getElementById("mode-toggle");
  const passBtn = document.getElementById("pass-toggle");
  const quitBtn = document.getElementById("quit-btn");
  const closeBtn = document.getElementById("pill-close");

  if (!canvas) return;

  // ---- pill controls (SAME markup, SAME wiring, every mode) ----------------
  // Tauri: quits the app. Browser: closes the tab. If the browser refuses
  // window.close(), Esc still works (and the hint text tells you how).
  function wirePill() {
    const closeApp = () => {
      if (IS_TAURI) {
        window.__TAURI__.core.invoke("quit_app").catch((e) => console.error("quit:", e));
      } else {
        try {
          window.close();
        } catch (e) {
          /* some browsers block window.close(); Esc is the fallback */
        }
      }
    };

    const setPassLabel = (enabled) => {
      if (!passBtn) return;
      passBtn.setAttribute("aria-pressed", String(enabled));
      passBtn.textContent = enabled ? "Disable pass-through" : "Enable pass-through";
    };

    if (pillEl) pillEl.classList.add("visible");
    if (closeBtn) closeBtn.addEventListener("click", closeApp);
    if (quitBtn) quitBtn.addEventListener("click", closeApp);
    if (modeBtn) modeBtn.style.display = "none";

    // Pass-through state lives on ONE button per window; both windows (pill +
    // overlay) have one, so mirror the toggle over the event bus to keep them
    // in sync — same pattern as the crack counter.
    if (passBtn) {
      passBtn.addEventListener("click", () => {
        const next = passBtn.getAttribute("aria-pressed") !== "true";
        setPassLabel(next);
        if (IS_TAURI) {
          window.__TAURI__.core
            .invoke("set_overlay_pass_through", { enabled: next })
            .catch((e) => console.error("pass-through:", e));
          window.__TAURI__.event.emit("pass_through", { enabled: next });
        }
      });
    }
    if (IS_TAURI && window.__TAURI__.event) {
      window.__TAURI__.event.listen("pass_through", (e) => {
        if (e.payload && typeof e.payload.enabled === "boolean") setPassLabel(e.payload.enabled);
      });
    }

    // Esc quits/attempts close in EVERY mode (Tauri quit, browser close).
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeApp();
    });
  }

  if (MODE === "pill") {
    // Pill window: no game loop — just the control surface + counter mirror.
    wirePill();
    if (counterEl) counterEl.textContent = "0";
    if (IS_TAURI && window.__TAURI__.event) {
      window.__TAURI__.event.listen("crack", (e) => {
        if (counterEl && e.payload && typeof e.payload.count === "number") {
          counterEl.textContent = String(e.payload.count);
        }
      });
    }
    return;
  }

  // ---- overlay mode -------------------------------------------------------
  const whip = WhipCracker.engine.create();
  const render = WhipCracker.renderer.create(canvas);
  const sfx = WhipCracker.audio.create();

  // Idle rest pose (§2a): the whip hangs from a fixed peg near the top-left.
  // While unheld it sways on a slow lazy pendulum (§B2) so it feels alive
  // instead of frozen — the sway moves the anchor, and the engine's idle pose
  // follows it (the whole chain sways together). The grab hit-zone reads the
  // live handle position, so the swaying grip stays grabbable.
  const ANCHOR = { x: 170, y: 120 };
  const SWAY = { ampX: 12, ampY: 5, periodMs: 3400, bobMs: 2400 };
  let idleT = 0;
  const swayPhase = Math.random() * Math.PI * 2;
  whip.setAnchor(ANCHOR.x, ANCHOR.y);
  whip.reset(ANCHOR.x, ANCHOR.y);

  let cursor = { x: window.innerWidth / 2, y: window.innerHeight / 3 };
  let dragging = false;
  let hovering = false;
  let lastTs = performance.now();
  let crackCount = 0;

  // input — listen to BOTH pointer and mouse events so the widget works in
  // every webview/automation context, not just ones that fire PointerEvents.
  const down = (e) => {
    // §2a: the drag must start ON the grip. Clicks elsewhere do nothing.
    if (!whip.withinGrab(e.clientX, e.clientY)) return;
    dragging = true;
    sfx.init(); // user gesture — unlocks AudioContext
    whip.setDragging(true);
    e.preventDefault();
  };
  const up = () => {
    if (!dragging) return;
    dragging = false;
    whip.release(); // point 0 eases back to the anchor (§2a)
    sfx.swish(0); // no-op below the swish threshold — the 130ms throttle just expires
    updateHover(cursor.x, cursor.y);
  };
  const move = (e) => {
    cursor.x = e.clientX;
    cursor.y = e.clientY;
  };
  // discoverability cue (§2a): grab cursor + grip glow while over the handle
  const updateHover = (x, y) => {
    hovering = !dragging && whip.withinGrab(x, y);
    canvas.style.cursor = dragging ? "grabbing" : hovering ? "grab" : "default";
    render.setGrip(dragging ? "grabbed" : hovering ? "hover" : "idle");
  };
  window.addEventListener("pointerdown", down);
  window.addEventListener("mousedown", down);
  window.addEventListener("pointerup", up);
  window.addEventListener("mouseup", up);
  window.addEventListener("pointermove", (e) => { move(e); updateHover(e.clientX, e.clientY); });
  window.addEventListener("mousemove", (e) => { move(e); updateHover(e.clientX, e.clientY); });
  window.addEventListener("pointercancel", up);
  window.addEventListener("mouseleave", () => {
    // leaving the surface ends the drag but keeps the whip where it was
    if (dragging) up();
  });

  function resize() {
    render.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  }
  window.addEventListener("resize", resize);
  resize();
  updateHover(cursor.x, cursor.y);

  // streak (§B3): consecutive cracks within 2.6s build it up — it escalates
  // the drill sergeant's rage tiers and the swish pitch; any pause resets it
  let streak = 0;
  let lastCrackAt = -Infinity;

  // impact frames: on crack the whip FREEZES for ~100ms (the classic
  // fighting-game hit-stop) so the comic stamp + burst own the screen — the
  // sim is not advanced while now < hitStopUntil.
  let hitStopUntil = 0;

  // milestone toasts (§B3): crack-count landmarks fire a deadpan banner
  const MILESTONES = [
    [10, "10 cracks — the whip is now a percussion instrument"],
    [25, "25 cracks — your forearm has filed a complaint"],
    [50, "50 cracks — the whip has unionized"],
    [100, "100 cracks — air is legally required to break for you"],
    [250, "250 cracks — the drill sergeant is emotionally invested"],
    [500, "500 cracks — the whip writes home about you"],
  ];
  let nextMilestone = 0;

  function onCrack(ev) {
    const nowMs = performance.now();
    streak = nowMs - lastCrackAt < 2600 ? streak + 1 : 1;
    lastCrackAt = nowMs;
    crackCount += 1;
    hitStopUntil = nowMs + 100; // freeze the whip for the impact frame
    render.impact(ev.x, ev.y, ev.vx, ev.vy, ev.tipVelocity);
    sfx.crack();
    // speak the line (tiered by streak) AND show it as a subtitle, so it
    // always lands
    const line = sfx.sayLine(streak);
    if (line) render.sayLine(line);
    while (nextMilestone < MILESTONES.length && crackCount >= MILESTONES[nextMilestone][0]) {
      render.toast(MILESTONES[nextMilestone][1]);
      nextMilestone++;
    }
    if (counterEl) counterEl.textContent = String(crackCount);
    if (IS_TAURI && window.__TAURI__.event) {
      window.__TAURI__.event.emit("crack", { count: crackCount });
    }
  }

  function loop(ts) {
    const dtMs = Math.min(100, ts - lastTs);
    lastTs = ts;
    const dt = dtMs / 1000;
    // impact frame: while the whip is frozen, hold its exact pose (no sway,
    // no sim advance) and let the stamp + burst VFX do the talking.
    const frozen = ts < hitStopUntil;
    if (!frozen) {
      // idle pendulum sway (§B2) — the anchor drifts on a slow lazy arc while
      // the whip is not held (also runs during the release ease-back, which
      // simply tracks the moving anchor)
      if (!dragging) {
        idleT += dtMs;
        const ph = swayPhase + (idleT / SWAY.periodMs) * Math.PI * 2;
        const bob = (idleT / SWAY.bobMs) * Math.PI * 2;
        whip.setAnchor(
          ANCHOR.x + Math.sin(ph) * SWAY.ampX,
          ANCHOR.y + Math.sin(bob) * SWAY.ampY * 0.5 + Math.abs(Math.cos(ph * 0.5)) * SWAY.ampY * 0.5
        );
      }
      const crack = whip.step(dt, cursor.x, cursor.y);
      if (crack) onCrack(crack);
      if (dragging) sfx.swish(whip.tipVelocity, streak);
    }
    render.draw(whip, dtMs);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  wirePill();

  // tuning hook for playtesting (§7): lets you poke the engine from the
  // console without touching render/input code
  window.__whip = {
    whip,
    config: whip.config,
    render,
    // impact-frame hooks: true while the whip is frozen after a crack, plus
    // the raw freeze deadline for precise timing checks
    frozenNow: () => performance.now() < hitStopUntil,
    hitStopUntil: () => hitStopUntil,
  };
})();
