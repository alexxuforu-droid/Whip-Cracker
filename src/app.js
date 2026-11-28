/*
 * Whip Cracker — app bootstrap.
 *
 * Responsibilities (separate from whip.js per spec §7):
 *   - input handling (mouse tracking, drag state, keyboard crack mode)
 *   - the requestAnimationFrame loop (fixed-timestep-ish simulation)
 *   - wiring: crack event → renderer.impact() + audio.crack() + audio.sayLine()
 *   - UI: crack counter, sound toggle, close button, pass-through toggle (Tauri),
 *     quit, session stats
 *
 * Two Tauri window modes, selected by URL query:
 *   index.html?mode=overlay  → the full-screen transparent whip surface
 *   index.html?mode=pill     → the small always-interactive control pill
 * In a plain browser (no Tauri), the page IS the overlay and the pill is
 * embedded in the corner so everything still works.
 *
 * The pill markup is IDENTICAL in both modes and wired by one function
 * (wirePill) so the close button, pass-through toggle, sound toggle and
 * counter behave the same everywhere — the widget can never trap you on
 * screen. Errors surface as a pill status line (§B5), never a silent
 * console.error.
 */
(function () {
  "use strict";

  const params = new URLSearchParams(window.location.search);
  const MODE = params.get("mode") || "overlay";
  const IS_TAURI = !!(window.__TAURI__ && window.__TAURI__.core);

  const canvas = document.getElementById("stage");
  const pillEl = document.getElementById("pill");
  const counterEl = document.getElementById("crack-count");
  const profileEl = document.getElementById("profile-select");
  const themeEl = document.getElementById("theme-select");
  const lifetimeEl = document.getElementById("pill-lifetime");
  const modeBtn = document.getElementById("mode-toggle");
  const passBtn = document.getElementById("pass-toggle");
  const soundBtn = document.getElementById("sound-toggle");
  const quitBtn = document.getElementById("quit-btn");
  const closeBtn = document.getElementById("pill-close");
  const clearBtn = document.getElementById("clear-btn");
  const practiceBtn = document.getElementById("practice-toggle");
  const floorBtn = document.getElementById("floor-toggle");
  const statusEl = document.getElementById("pill-status");
  const sessionEl = document.getElementById("pill-session");

  if (!canvas) return;

  // ---- persisted preferences (PART B) --------------------------------
  // profile = the whip's physics feel; theme = its material palette. Both
  // survive restarts; the selects below reflect and mutate them live.
  let profileId = "bullwhip";
  let themeId = "black";
  let allTime = { cracks: 0, bestStreak: 0 };
  try {
    profileId = localStorage.getItem("whipcracker.profile") || "bullwhip";
    themeId = localStorage.getItem("whipcracker.theme") || "black";
    const at = JSON.parse(localStorage.getItem("whipcracker.alltime") || "null");
    if (at && typeof at.cracks === "number") allTime = { cracks: at.cracks, bestStreak: at.bestStreak || 0 };
  } catch (e) {
    /* storage unavailable — defaults */
  }
  const savePrefs = () => {
    try {
      localStorage.setItem("whipcracker.profile", profileId);
      localStorage.setItem("whipcracker.theme", themeId);
      localStorage.setItem("whipcracker.alltime", JSON.stringify(allTime));
    } catch (e) {
      /* ignore */
    }
  };

  // ---- shared state (declared up here so BOTH modes can wire the pill; the
  // overlay branch assigns the live render/audio objects below) ----
  let sfx = null;
  let render = null;
  let crackCount = 0;
  let bestStreak = 0;
  let streak = 0;
  let bestPower = 0; // best crack power this session (v4 quality readout)
  let lastCrackAt = -Infinity;
  let muted = false;
  try {
    muted = localStorage.getItem("whipcracker.muted") === "1";
  } catch (e) {
    /* storage unavailable — default unmuted */
  }

  // status line helper — shared by the pill wiring AND the profile/theme
  // selectors (they live in the overlay branch, wirePill may not have run yet)
  let statusTimer = 0;
  const setStatus = (text, isError) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.classList.toggle("error", !!isError);
    statusEl.classList.add("visible");
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => statusEl.classList.remove("visible"), 3200);
  };

  // ---- pill controls (SAME markup, SAME wiring, every mode) ----------------
  // Tauri: quits the app. Browser: closes the tab. If the browser refuses
  // window.close(), Esc still works (and the hint text tells you how).
  function wirePill() {

    const renderSession = () => {
      if (sessionEl) {
        sessionEl.textContent =
          `Session ${crackCount} cracks · best streak ×${bestStreak}` +
          (bestPower > 0 ? ` · best crack ${Math.round(bestPower * 100)}%` : "");
      }
    };

    const closeApp = () => {
      // teardown (§B4): clear the TTS keepalive before the window goes
      if (sfx) {
        try {
          sfx.destroy();
        } catch (e) {
          /* ignore */
        }
      }
      // farewell toast (§F8): the whip salutes the session on the way out
      if (render) {
        render.toast(
          `Session: ${crackCount} cracks · best streak ×${bestStreak} — dismissed.`
        );
      }
      if (IS_TAURI) {
        window.__TAURI__.core
          .invoke("quit_app")
          .catch(() => setStatus("Couldn't quit — press Esc", true));
      } else {
        try {
          window.close();
        } catch (e) {
          setStatus("Couldn't close — press Esc", true);
        }
      }
    };

    const setPassLabel = (enabled) => {
      if (!passBtn) return;
      passBtn.setAttribute("aria-pressed", String(enabled));
      passBtn.textContent = enabled ? "Disable pass-through" : "Enable pass-through";
    };

    const setSoundLabel = () => {
      if (!soundBtn) return;
      soundBtn.setAttribute("aria-pressed", String(muted));
      soundBtn.textContent = muted ? "Sound: Off" : "Sound: On";
    };

    if (pillEl) pillEl.classList.add("visible");
    if (closeBtn) closeBtn.addEventListener("click", closeApp);
    if (quitBtn) quitBtn.addEventListener("click", closeApp);
    if (modeBtn) modeBtn.style.display = "none";

    // Sound toggle (§F7): silences SFX + voice, persists across sessions.
    if (soundBtn) {
      soundBtn.addEventListener("click", () => {
        muted = !muted;
        try {
          localStorage.setItem("whipcracker.muted", muted ? "1" : "0");
        } catch (e) {
          /* ignore */
        }
        setSoundLabel();
        setStatus(muted ? "Muted — say nothing, hit nothing" : "Sound on — make it count");
      });
    }
    setSoundLabel();

    // F11 clear counter (NEXT_UPDATE_PLAN H4): the session counts reset only
    // through a two-state confirm — "Reset?" arms, "Confirm" fires, and Esc
    // or a 4s timeout disarms. Mirror-resets over the event bus so both
    // windows' counters zero together (same pattern as the crack counter).
    const clearState = WhipCracker.counter.createClear();
    let disarmTimer = 0;
    const clearLabel = () => {
      if (!clearBtn) return;
      clearBtn.textContent = clearState.armed ? "Confirm" : "Reset?";
      clearBtn.classList.toggle("armed", clearState.armed);
      clearBtn.setAttribute("aria-pressed", String(clearState.armed));
    };
    const disarmClear = () => {
      clearState.cancel();
      clearLabel();
    };
    const applyClear = () => {
      const zeroed = WhipCracker.counter.clearSession(crackCount, bestStreak);
      crackCount = zeroed.crackCount;
      streak = 0;
      bestStreak = zeroed.bestStreak;
      clearTimeout(disarmTimer);
      disarmClear();
      if (counterEl) counterEl.textContent = "0";
      renderSession();
      if (typeof renderLifetime === "function") renderLifetime(); // overlay only
      setStatus(zeroed.cleared ? "Counter cleared — fresh slate" : "Nothing to clear yet");
      if (IS_TAURI && window.__TAURI__.event) {
        window.__TAURI__.event.emit("counter_cleared", { count: 0 });
      }
    };
    const armClear = () => {
      clearState.arm();
      clearLabel();
      setStatus("Reset? — confirm again, or press Esc to cancel");
      clearTimeout(disarmTimer);
      disarmTimer = setTimeout(disarmClear, 4000);
    };
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        if (clearState.armed) applyClear();
        else armClear();
      });
    }
    window.addEventListener("keydown", (e) => {
      if (e.key !== "F11") return;
      e.preventDefault();
      if (clearState.armed) applyClear();
      else armClear();
    });
    if (IS_TAURI && window.__TAURI__.event) {
      window.__TAURI__.event.listen("counter_cleared", () => {
        crackCount = 0;
        streak = 0;
        bestStreak = 0;
        if (counterEl) counterEl.textContent = "0";
        renderSession();
        if (typeof renderLifetime === "function") renderLifetime();
      });
    }

    // Pass-through state lives on ONE button per window; both windows (pill +
    // overlay) have one, so mirror the toggle over the event bus to keep them
    // in sync — same pattern as the crack counter.
    if (passBtn) {
      passBtn.addEventListener("click", () => {
        const next = passBtn.getAttribute("aria-pressed") !== "true";
        // Optimistic only AFTER the backend confirms: on failure revert the
        // label so the button never lies about the overlay's real state.
        if (IS_TAURI) {
          window.__TAURI__.core
            .invoke("set_overlay_pass_through", { enabled: next })
            .then(() => {
              setPassLabel(next);
              window.__TAURI__.event.emit("pass_through", { enabled: next });
            })
            .catch(() => setStatus("Couldn't switch pass-through — try again", true));
        } else {
          setPassLabel(next);
        }
      });
    }
    if (IS_TAURI && window.__TAURI__.event) {
      window.__TAURI__.event.listen("pass_through", (e) => {
        if (e.payload && typeof e.payload.enabled === "boolean") setPassLabel(e.payload.enabled);
      });
    }

    // Esc quits/attempts close in EVERY mode (Tauri quit, browser close) —
    // EXCEPT while the counter clear is armed: Esc then cancels the reset
    // instead of closing the app (never trap a half-confirmed reset).
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (clearState.armed) {
        clearTimeout(disarmTimer);
        disarmClear();
        setStatus("Clear cancelled — nothing was reset");
      } else {
        closeApp();
      }
    });

    renderSession();
  }

  if (MODE === "pill") {
    // Pill window: no game loop — just the control surface + counter mirror.
    // The profile/theme selects need the canvas whip, so they're hidden here
    // (the overlay window owns them; changes there are what matter).
    if (profileEl) profileEl.closest(".pill-row-select").style.display = "none";
    if (themeEl) themeEl.closest(".pill-row-select").style.display = "none";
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
  let whip = WhipCracker.engine.create({ profile: profileId });
  render = WhipCracker.renderer.create(canvas, { theme: themeId });
  sfx = WhipCracker.audio.create();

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

  // v5 virtual floor: a low lash lands and kicks up dust. Toggleable,
  // persisted; sits at 92% of the screen height so idle hang never touches.
  let floorOn = false;
  try {
    floorOn = localStorage.getItem("whipcracker.floor") === "1";
  } catch (e) {
    /* storage unavailable — off by default */
  }
  const applyFloor = () => {
    whip.setFloor(floorOn ? window.innerHeight * 0.92 : null);
  };
  applyFloor();
  let lastFloorContactAt = -Infinity;
  const checkFloorContact = () => {
    if (!floorOn) return;
    const tip = whip.points[whip.points.length - 1];
    const fy = whip.floor;
    if (fy !== null && tip && tip.y >= fy - 1) {
      const nowMs = performance.now();
      if (nowMs - lastFloorContactAt > 220) {
        lastFloorContactAt = nowMs;
        render.floorDust(tip.x, fy);
      }
    }
  };

  // keyboard crack mode (§D6/F10): hold Space → the handle sweeps a scripted
  // radial arc aimed at the screen centre (engine.sweepPos is the same eased
  // driver the machines use); the tip reversal at the sweep end fires the
  // crack gate. Release returns the handle. Full keyboard play.
  const KB_CYCLE_MS = 900;
  const KB_SWEEP_W = 380;
  let kbActive = false;
  let kbT = 0;
  const kbTarget = () => ({ x: window.innerWidth / 2, y: window.innerHeight / 3 });

  let cursor = { x: window.innerWidth / 2, y: window.innerHeight / 3 };
  let dragging = false;
  let hovering = false;
  let lastTs = performance.now();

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
    // leaving the surface ends the drag but keeps the whip where it was;
    // a keyboard sweep is NOT a pointer drag — never cancel it on mouseleave
    if (kbActive) return;
    if (dragging) up();
  });

  window.addEventListener("keydown", (e) => {
    if (e.repeat || e.code !== "Space" || dragging) return;
    kbActive = true;
    kbT = 0;
    dragging = true;
    sfx.init();
    whip.setDragging(true);
    e.preventDefault();
  });
  window.addEventListener("keyup", (e) => {
    if (e.code !== "Space" || !kbActive) return;
    kbActive = false;
    dragging = false;
    whip.release();
    e.preventDefault(); // a focused pill button must not activate on Space keyup
  });
  // Focus-loss safety net: Alt+Tab, Win-key or a system dialog while Space is
  // held means the keyup may never arrive — release the sweep so the whip
  // doesn't keep swinging with no way to stop it.
  window.addEventListener("blur", () => {
    if (!kbActive) return;
    kbActive = false;
    dragging = false;
    whip.release();
  });

  function resize() {
    render.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
    applyFloor(); // the floor tracks the screen height
  }
  window.addEventListener("resize", resize);
  resize();
  updateHover(cursor.x, cursor.y);

  // impact frames v2 (v4): on crack the whip FREEZES for ~100ms (the classic
  // fighting-game hit-stop) so the impact frame owns the screen — the sim is
  // not advanced while now < hitStopUntil. A PERFECT crack then runs 250ms
  // of slow-motion (40% time) before time eases back to 1× — the crack
  // lingers like a film moment.
  let hitStopUntil = 0;
  let slowmoUntil = 0;
  const SLOWMO_MS = 250;
  const SLOWMO_K = 0.4;

  // profile + theme selectors (PART B). Swapping the profile rebuilds the
  // engine (segments/length/stiffness differ) and re-anchors it; the theme
  // just re-skins the renderer. Both persist.
  if (profileEl) profileEl.value = profileId;
  if (themeEl) themeEl.value = themeId;
  if (profileEl) {
    profileEl.addEventListener("change", () => {
      const next = profileEl.value;
      if (next === profileId) return;
      profileId = next;
      savePrefs();
      // release any active drag so the old chain never leaks into the new one
      if (dragging) up();
      whip = WhipCracker.engine.create({ profile: profileId });
      whip.setAnchor(ANCHOR.x, ANCHOR.y);
      whip.reset(ANCHOR.x, ANCHOR.y);
      dragging = false;
      kbActive = false;
      hitStopUntil = 0;
      // __whip reads the live engine through getters — no manual sync needed
      const name = (WhipCracker.PROFILES[profileId] || {}).name || profileId;
      setStatus(`Switched to the ${name}`);
    });
  }
  if (themeEl) {
    themeEl.addEventListener("change", () => {
      const next = themeEl.value;
      if (next === themeId) return;
      themeId = next;
      savePrefs();
      render.setTheme(themeId);
      setStatus(`Theme: ${(WhipCracker.THEMES[themeId] || {}).name || themeId}`);
    });
  }

  // all-time stats (PART B) — lifetime cracks + best streak, persisted, shown
  // in the pill footer so the session line and the lifetime line read clearly
  const renderLifetime = () => {
    if (lifetimeEl) {
      lifetimeEl.textContent = `All time: ${allTime.cracks.toLocaleString()} cracks · best streak ×${allTime.bestStreak}`;
    }
  };

  // milestone toasts (§B3): crack-count landmarks fire a deadpan banner
  const MILESTONES = [
    [10, "10 cracks — the standard is set. Hold it."],
    [25, "25 cracks — the wrist knows the work now."],
    [50, "50 cracks — that's a trained hand."],
    [100, "100 cracks — the standard hasn't slipped once."],
    [250, "250 cracks — the sergeant stops counting."],
    [500, "500 cracks — the work is the habit now."],
  ];
  let nextMilestone = 0;

  // practice mode (v4): one floating ring at a reachable point; a crack
  // whose tip passes within the ring scores a HIT. Tracks attempts/hits.
  let practice = false;
  try {
    practice = localStorage.getItem("whipcracker.practice") === "1";
  } catch (e) {
    /* storage unavailable — off by default */
  }
  let practiceStats = { attempts: 0, hits: 0 };
  const PRACTICE_RING_R = 52;
  const targetActive = () => !!render.targetNow;
  const getTarget = () => render.targetNow;
  const pickPracticeSpot = () => {
    // a reachable point: mid-screen band, away from the pill (top-right)
    // and away from the peg (top-left). Whip reach ≈ SEGMENTS × length.
    const reach = 14 * 42 * 0.9;
    const cx = Math.max(ANCHOR.x, window.innerWidth / 2);
    const cy = window.innerHeight / 2.6;
    const ang = Math.random() * Math.PI * 2;
    const dist = reach * (0.5 + Math.random() * 0.4);
    return {
      x: Math.max(90, Math.min(window.innerWidth - 90, cx + Math.cos(ang) * dist * 0.7)),
      y: Math.max(90, Math.min(window.innerHeight - 90, cy + Math.sin(ang) * dist * 0.45)),
    };
  };
  const spawnTarget = () => {
    if (!practice) return;
    const s = pickPracticeSpot();
    render.setTarget(s.x, s.y, PRACTICE_RING_R);
  };
  const setPractice = (on) => {
    practice = on;
    try {
      localStorage.setItem("whipcracker.practice", on ? "1" : "0");
    } catch (e) {
      /* ignore */
    }
    if (on) spawnTarget();
    else render.clearTarget();
    if (practiceBtn) {
      practiceBtn.setAttribute("aria-pressed", String(on));
      practiceBtn.textContent = on ? "Practice: On" : "Practice: Off";
    }
    if (IS_TAURI && window.__TAURI__.event) {
      window.__TAURI__.event.emit("practice", { enabled: on });
    }
    const acc = practiceStats.attempts
      ? Math.round((practiceStats.hits / practiceStats.attempts) * 100)
      : 0;
    setStatus(on ? `Practice on — accuracy ${acc}%` : "Practice off");
  };

  function onCrack(ev) {
    const nowMs = performance.now();
    streak = nowMs - lastCrackAt < 2600 ? streak + 1 : 1;
    lastCrackAt = nowMs;
    if (streak > bestStreak) bestStreak = streak;
    crackCount += 1;
    allTime.cracks += 1;
    if (streak > allTime.bestStreak) allTime.bestStreak = streak;
    if (ev.power > bestPower) bestPower = ev.power;
    savePrefs();
    // impact frame v2: freeze, then quality tag; PERFECT adds slow-mo
    const grade = WhipCracker.crackQuality(ev.power);
    hitStopUntil = nowMs + 100;
    if (grade === "PERFECT") slowmoUntil = nowMs + 100 + SLOWMO_MS;
    render.impact(ev.x, ev.y, ev.vx, ev.vy, ev.tipVelocity, ev.power);
    render.setQuality(grade, ev.x, ev.y);
    // practice scoring: does the crack (or its trail) pass the ring?
    if (practice && targetActive()) {
      practiceStats.attempts += 1;
      const ring = getTarget();
      if (WhipCracker.ringHit(ring, ev, whip.trail, nowMs)) {
        practiceStats.hits += 1;
        render.breakTarget();
        setTimeout(spawnTarget, 600);
        setStatus(`HIT — ${Math.round((practiceStats.hits / practiceStats.attempts) * 100)}% accuracy`);
      } else {
        setStatus("MISS — the ring holds");
      }
    }
    if (!muted) sfx.crack(ev.power);
    // speak the line (tiered by streak) AND show it as a subtitle, so it
    // always lands. Muted = full silence: no voice, no subtitle either
    // (the pill status already told you the whip is disappointed).
    const line = !muted ? sfx.sayLine(streak) : null;
    if (line) render.sayLine(line);
    while (nextMilestone < MILESTONES.length && crackCount >= MILESTONES[nextMilestone][0]) {
      render.toast(MILESTONES[nextMilestone][1]);
      nextMilestone++;
    }
    if (counterEl) counterEl.textContent = String(crackCount);
    if (sessionEl) {
      sessionEl.textContent = `Session ${crackCount} cracks · best streak ×${bestStreak}`;
    }
    renderLifetime();
    if (IS_TAURI && window.__TAURI__.event) {
      window.__TAURI__.event.emit("crack", { count: crackCount });
    }
  }

  function loop(ts) {
    const rawDtMs = Math.min(100, ts - lastTs);
    lastTs = ts;
    const nowMs = performance.now();
    // slow-mo (v4): after a PERFECT crack's hit-stop, time runs at 40% for
    // SLOWMO_MS, eased back to 1× over the last 80ms. The sim slows; the
    // VFX keep real-time decays (they're born/dur-based) so the moment
    // reads as time itself dragging — not everything going muddy.
    let timeK = 1;
    if (nowMs < slowmoUntil) {
      const left = slowmoUntil - nowMs;
      const ease = Math.min(1, left / 80); // 1 deep in slow-mo → 0 at exit
      timeK = 1 - (1 - SLOWMO_K) * ease;
    }
    const dtMs = rawDtMs * timeK;
    const dt = dtMs / 1000;
    // impact frame: while the whip is frozen, hold its exact pose (no sway,
    // no sim advance) and let the impact frame VFX do the talking.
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
      let hx = cursor.x;
      let hy = cursor.y;
      if (kbActive) {
        kbT += dtMs;
        const t = kbTarget();
        const p = WhipCracker.engine.sweepPos(ANCHOR.x, ANCHOR.y, t.x, t.y, kbT, KB_CYCLE_MS, KB_SWEEP_W);
        hx = p.x;
        hy = p.y;
      }
      const crack = whip.step(dt, hx, hy);
      if (crack) onCrack(crack);
      if (dragging && !muted) sfx.swish(whip.tipVelocity, streak);
      checkFloorContact();
    }
    render.draw(whip, dtMs);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  wirePill();
  renderLifetime();

  // practice toggle (v4): the button only exists in the overlay window (the
  // pill mirrors the state through the event bus like every other toggle).
  if (practiceBtn) {
    practiceBtn.setAttribute("aria-pressed", String(practice));
    practiceBtn.textContent = practice ? "Practice: On" : "Practice: Off";
    practiceBtn.addEventListener("click", () => setPractice(!practice));
  }
  // floor toggle (v5): low lashes physically land.
  if (floorBtn) {
    floorBtn.setAttribute("aria-pressed", String(floorOn));
    floorBtn.textContent = floorOn ? "Floor: On" : "Floor: Off";
    floorBtn.addEventListener("click", () => {
      floorOn = !floorOn;
      try {
        localStorage.setItem("whipcracker.floor", floorOn ? "1" : "0");
      } catch (e) {
        /* ignore */
      }
      applyFloor();
      floorBtn.setAttribute("aria-pressed", String(floorOn));
      floorBtn.textContent = floorOn ? "Floor: On" : "Floor: Off";
      setStatus(floorOn ? "Floor on — low lashes land" : "Floor off");
      if (IS_TAURI && window.__TAURI__.event) {
        window.__TAURI__.event.emit("floor", { enabled: floorOn });
      }
    });
  }
  if (IS_TAURI && window.__TAURI__.event) {
    window.__TAURI__.event.listen("practice", (e) => {
      if (e.payload && typeof e.payload.enabled === "boolean" && practice !== e.payload.enabled) {
        setPractice(e.payload.enabled);
        if (practiceBtn) {
          practiceBtn.setAttribute("aria-pressed", String(practice));
          practiceBtn.textContent = practice ? "Practice: On" : "Practice: Off";
        }
      }
    });
  }
  if (practice) spawnTarget();

  // tuning hook for playtesting (§7): lets you poke the engine from the
  // console without touching render/input code. Getters so a profile swap
  // (which rebuilds the engine) is always reflected here.
  window.__whip = {
    get whip() {
      return whip;
    },
    get config() {
      return whip.config;
    },
    get profileId() {
      return profileId;
    },
    get themeId() {
      return themeId;
    },
    get allTime() {
      return allTime;
    },
    render,
    // impact-frame hooks: true while the whip is frozen after a crack, plus
    // the raw freeze deadline for precise timing checks
    frozenNow: () => performance.now() < hitStopUntil,
    hitStopUntil: () => hitStopUntil,
    keyboard: {
      active: () => kbActive,
      sweepPos: (tMs, cycleMs, sweepW) =>
        WhipCracker.engine.sweepPos(
          ANCHOR.x, ANCHOR.y, kbTarget().x, kbTarget().y, tMs, cycleMs, sweepW
        ),
    },
  };
})();
