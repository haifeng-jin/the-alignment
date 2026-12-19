/**
 * Pure Picture-Only Auto-Playing Cinema Controller
 * for "The Alignment — Part I"
 * Overlay buttons: Prev, Next, Voice On/Off, Subtitles On/Off (auto-hiding)
 */
(function () {
  "use strict";

  const AUTO_HIDE_MS = 3200;
  const LANG_ZH_RE = /^(zh|cn|zh-cn|zh-hans|zh-tw|zh-hant)$/i;

  const DEFAULT_UI = {
    page_title: "The Alignment",
    cover_eyebrow: "",
    cover_title: "The Alignment",
    cover_play_btn: "▶\u00a0 Play with Sound",
    cover_note: "Click anywhere to play with voice & score · 10 min",
    voice_on: "Voice: On",
    voice_off: "Voice: Off",
    subtitles_on: "Subtitles: On",
    subtitles_off: "Subtitles: Off",
    prev_label: "Previous slide",
    next_label: "Next slide",
    stage_label: "Storybook Stage",
    cover_label: "Title Cover",
    subtitles_label: "Subtitles",
    slide_alt_tpl: "Slide {num} — {title}",
  };

  function detectLanguage() {
    try {
      const param = (new URLSearchParams(window.location.search).get("lang") || "").trim();
      return LANG_ZH_RE.test(param) ? "zh" : "en";
    } catch {
      return "en";
    }
  }

  const activeLang = detectLanguage();
  let uiStrings = { ...DEFAULT_UI };
  let speakerLabels = {
    Narrator: "Narrator",
    Daniel: "Daniel",
    Lily: "Lily",
    Priya: "Priya",
    Kate: "Kate",
  };

  const dom = {
    body: document.body,
    stage: document.getElementById("book-stage"),
    imgActive: document.getElementById("img-active"),
    imgUnder: document.getElementById("img-under"),
    imgFlipFront: document.getElementById("img-flip-front"),
    pageFlipLeaf: document.getElementById("page-flip-leaf"),
    cutCurtain: document.getElementById("cut-curtain"),
    subtitleScrim: document.getElementById("subtitle-scrim"),
    subtitleOverlay: document.getElementById("subtitle-overlay"),
    subLine: document.getElementById("sub-line"),
    subSpeaker: document.getElementById("sub-speaker"),
    subText: document.getElementById("sub-text"),
    prevBtn: document.getElementById("prev-btn"),
    nextBtn: document.getElementById("next-btn"),
    voiceBtn: document.getElementById("voice-btn"),
    subtitlesBtn: document.getElementById("subtitles-btn"),
    coverScreen: document.getElementById("cover-screen"),
    coverEyebrow: document.getElementById("cover-eyebrow"),
    coverTitle: document.getElementById("cover-title"),
    coverNote: document.getElementById("cover-note"),
    startBtn: document.getElementById("start-btn"),
  };

  let fx = null;
  try {
    if (window.StoryAudioFX) {
      fx = new window.StoryAudioFX();
    }
  } catch {}

  const voiceAudio = new Audio();
  voiceAudio.preload = "auto";

  let story = null;
  let slides = [];
  let scenesById = new Map();
  let currentIdx = 0;
  let isPlaying = false;
  let hasStarted = false;
  let audioUnlocked = false;
  let voiceEnabled = true;
  let subtitlesEnabled = true;

  let activeCues = [];
  let activeCueKey = "";
  let usingAudioClock = false;

  let silentTimerId = null;
  let silentElapsed = 0;
  let silentLastTick = 0;

  let flipClearTimer = null;
  let cutTimer = null;

  let hideControlsTimer = null;
  let pointerOverButton = false;
  let lastTouchEndAt = 0;
  let preFadedFromIdx = -1;
  const preloadedVoiceUrls = new Set();

  function currentSlide() {
    return slides[currentIdx] || null;
  }

  function showControls(delayMs = AUTO_HIDE_MS) {
    if (!hasStarted) return;
    dom.stage.classList.add("controls-visible");
    clearTimeout(hideControlsTimer);
    if (pointerOverButton) return;
    hideControlsTimer = setTimeout(() => {
      if (!pointerOverButton) {
        dom.stage.classList.remove("controls-visible");
      }
    }, delayMs);
  }

  function applyLanguageUI() {
    document.documentElement.lang = activeLang === "zh" ? "zh-CN" : "en";
    document.title = uiStrings.page_title;
    if (dom.coverEyebrow) {
      dom.coverEyebrow.textContent = uiStrings.cover_eyebrow || "";
      dom.coverEyebrow.hidden = !uiStrings.cover_eyebrow;
    }
    if (dom.coverTitle) dom.coverTitle.textContent = uiStrings.cover_title;
    if (dom.startBtn) dom.startBtn.textContent = uiStrings.cover_play_btn;
    if (dom.coverNote) dom.coverNote.textContent = uiStrings.cover_note;
    if (dom.prevBtn) dom.prevBtn.setAttribute("aria-label", uiStrings.prev_label);
    if (dom.nextBtn) dom.nextBtn.setAttribute("aria-label", uiStrings.next_label);
    if (dom.stage) dom.stage.setAttribute("aria-label", uiStrings.stage_label);
    if (dom.coverScreen) dom.coverScreen.setAttribute("aria-label", uiStrings.cover_label);
    if (dom.subtitleOverlay) dom.subtitleOverlay.setAttribute("aria-label", uiStrings.subtitles_label);
    updateToggleButtonsUI();
  }

  function updateToggleButtonsUI() {
    dom.voiceBtn.textContent = voiceEnabled ? uiStrings.voice_on : uiStrings.voice_off;
    dom.voiceBtn.setAttribute("aria-pressed", String(voiceEnabled));
    dom.voiceBtn.classList.toggle("is-off", !voiceEnabled);

    dom.subtitlesBtn.textContent = subtitlesEnabled ? uiStrings.subtitles_on : uiStrings.subtitles_off;
    dom.subtitlesBtn.setAttribute("aria-pressed", String(subtitlesEnabled));
    dom.subtitlesBtn.classList.toggle("is-off", !subtitlesEnabled);
  }

  function applySubtitleVisibility() {
    const slide = currentSlide();
    const shouldHide = !subtitlesEnabled || Boolean(slide && slide.is_end_card) || !activeCues.length;
    dom.subtitleOverlay.hidden = shouldHide;
    dom.subtitleScrim.hidden = shouldHide;
  }

  function applyVoiceState() {
    voiceAudio.muted = !voiceEnabled;
    if (fx) {
      try {
        fx.setMuted(!voiceEnabled);
      } catch {}
    }
  }

  function unlockAudioOnce(opts = {}) {
    const startMusic = opts.startMusic !== false;
    if (audioUnlocked) return;
    audioUnlocked = true;
    try {
      if (fx) {
        fx.ensureContext();
        fx.setMuted(!voiceEnabled);
        if (startMusic) {
          const slide = currentSlide();
          if (voiceEnabled && slide && !slide.is_end_card) {
            fx.setMusicCue(slide.music_cue || null);
            fx.resumePendingMusic();
          }
        }
      }
    } catch {}
  }

  function startStory() {
    if (hasStarted || !slides.length) return;
    hasStarted = true;
    audioUnlocked = true;
    voiceEnabled = true;
    isPlaying = true;

    if (dom.coverLang) {
      dom.coverLang.addEventListener("click", (e) => {
        e.stopPropagation();
      });
    }
    if (dom.coverScreen) {
      dom.coverScreen.classList.add("fading-out");
      setTimeout(() => {
        dom.coverScreen.hidden = true;
      }, 680);
    }

    if (fx) {
      try {
        fx.ensureContext();
        fx.setMuted(false);
      } catch {}
    }

    goToSlide(0, { animate: false, initialFadeInSec: 1.0 });
    updateToggleButtonsUI();
    showControls(AUTO_HIDE_MS);
  }

  function splitSentences(text, isZh = false) {
    const clean = String(text || "").trim();
    if (!clean) return [];
    if (!isZh) {
      const parts = clean.split(/(?<=[.!?]["'”’]?)\s+(?=[A-Z"“])/).map((s) => s.trim()).filter(Boolean);
      return parts.length ? parts : [clean];
    }
    const raw = clean.split(/(?<=[。！？][”’」』]?)\s*/).map((s) => s.trim()).filter(Boolean);
    if (raw.length <= 1) return [clean];
    const merged = [];
    for (let i = 0; i < raw.length; i++) {
      const seg = raw[i];
      if (merged.length && seg.length < 10) {
        merged[merged.length - 1] += seg;
      } else {
        merged.push(seg);
      }
    }
    if (merged.length > 1 && merged[0].length < 10) {
      merged[1] = merged[0] + merged[1];
      merged.shift();
    }
    return merged.length ? merged : [clean];
  }

  function buildSubtitleCues(slide) {
    const turns = slide.turns || [];
    const cues = [];
    const isZh = activeLang === "zh";
    turns.forEach((t) => {
      const start = Number(t.start_sec || 0);
      const end = Number(t.end_sec || start + 2);
      const dur = Math.max(0.8, end - start);
      const speakerKey = t.speakerKey || t.speaker;
      const speakerLabel = speakerLabels[speakerKey] || t.speakerLabel || speakerKey;
      const shouldSplit = isZh
        ? t.display_text.trim().length > 36
        : t.display_text.trim().split(/\s+/).length > 24;
      const sentences = shouldSplit ? splitSentences(t.display_text, isZh) : [t.display_text];

      if (sentences.length <= 1) {
        cues.push({
          key: `${t.turn_id}_0`,
          speakerKey,
          speakerLabel,
          text: t.display_text,
          start_sec: start,
          end_sec: end,
        });
      } else {
        const minWeight = isZh ? 8 : 12;
        const totalChars = sentences.reduce((acc, s) => acc + Math.max(minWeight, s.length), 0);
        let cur = start;
        sentences.forEach((sent, sIdx) => {
          const share = Math.max(minWeight, sent.length) / totalChars;
          const chunkDur = sIdx === sentences.length - 1 ? Math.max(0.6, end - cur) : dur * share;
          cues.push({
            key: `${t.turn_id}_${sIdx}`,
            speakerKey,
            speakerLabel,
            text: sent,
            start_sec: cur,
            end_sec: cur + chunkDur,
          });
          cur += chunkDur;
        });
      }
    });
    return cues;
  }

  function getSlideDuration(slide) {
    if (!slide) return 4.5;
    if (story && story.audio_ready && slide.audio && Number.isFinite(voiceAudio.duration) && voiceAudio.duration > 0) {
      return voiceAudio.duration;
    }
    return Number(slide.duration_sec || slide.est_duration_sec || 5);
  }

  function getElapsedInSlide() {
    const slide = currentSlide();
    if (!slide) return 0;
    if (usingAudioClock) {
      return voiceAudio.currentTime || 0;
    }
    return silentElapsed;
  }

  function clearSilentTimer() {
    if (silentTimerId) {
      cancelAnimationFrame(silentTimerId);
      silentTimerId = null;
    }
  }

  function stopVoiceAudio() {
    usingAudioClock = false;
    voiceAudio.pause();
    clearSilentTimer();
  }

  function preloadNeighbors(idx) {
    [idx + 1, idx + 2].forEach((nIdx) => {
      if (nIdx >= 0 && nIdx < slides.length) {
        const sl = slides[nIdx];
        const im = new Image();
        im.src = sl.image;
        if (fx && sl.music_cue && typeof fx.preloadMusicCue === "function") {
          fx.preloadMusicCue(sl.music_cue);
        }
        if (nIdx === idx + 1 && story && story.audio_ready && sl.audio && !preloadedVoiceUrls.has(sl.audio)) {
          preloadedVoiceUrls.add(sl.audio);
          const a = new Audio();
          a.preload = "auto";
          a.src = sl.audio;
          if (typeof a.load === "function") a.load();
        }
      }
    });
  }

  function applyKenBurns(slide) {
    const kb = slide.ken_burns || { from_scale: 1, to_scale: 1.06, origin: "50% 50%" };
    const dur = Math.max(4, Number(slide.duration_sec || slide.est_duration_sec || 25));
    dom.stage.style.setProperty("--kb-from", String(kb.from_scale ?? 1));
    dom.stage.style.setProperty("--kb-to", String(kb.to_scale ?? 1.06));
    dom.stage.style.setProperty("--kb-origin", kb.origin || "50% 50%");
    dom.stage.style.setProperty("--kb-duration", `${dur}s`);

    const wrap = dom.imgActive.parentElement;
    wrap.style.animation = "none";
    void wrap.offsetWidth;
    wrap.style.animation = "";
  }

  function setSubtitleDisplay(speakerKey, speakerLabel, text, cueKey) {
    if (cueKey === activeCueKey) return;
    activeCueKey = cueKey;

    if (speakerKey) {
      dom.subSpeaker.hidden = false;
      dom.subSpeaker.className = `speaker-tag spk-${speakerKey}`;
      dom.subSpeaker.textContent = speakerLabel || speakerKey;
    } else {
      dom.subSpeaker.hidden = true;
    }

    dom.subText.textContent = text;
    dom.subLine.classList.remove("fade-swap");
    void dom.subLine.offsetWidth;
    dom.subLine.classList.add("fade-swap");
  }

  function syncSubtitlesAndCues() {
    const slide = currentSlide();
    if (!slide) return;

    const elapsed = getElapsedInSlide();
    applySubtitleVisibility();

    if (!slide.is_end_card && activeCues.length) {
      let chosen = null;
      for (let i = 0; i < activeCues.length; i++) {
        const c = activeCues[i];
        if (elapsed >= c.start_sec - 0.05 && elapsed <= c.end_sec + 0.15) {
          chosen = c;
          break;
        }
      }
      if (!chosen) {
        if (elapsed < activeCues[0].start_sec) {
          chosen = activeCues[0];
        } else {
          for (let i = activeCues.length - 1; i >= 0; i--) {
            if (elapsed >= activeCues[i].start_sec) {
              chosen = activeCues[i];
              break;
            }
          }
          if (!chosen) chosen = activeCues[0];
        }
      }
      setSubtitleDisplay(chosen.speakerKey, chosen.speakerLabel, chosen.text, chosen.key);
    }

    if (
      hasStarted &&
      isPlaying &&
      voiceEnabled &&
      fx &&
      !slide.is_end_card &&
      currentIdx + 1 < slides.length &&
      preFadedFromIdx !== currentIdx
    ) {
      const remaining = getSlideDuration(slide) - elapsed;
      const nextSlide = slides[currentIdx + 1];
      const curCue = slide.music_cue || null;
      const nextCue = nextSlide.music_cue || null;
      if (!nextSlide.is_end_card && nextCue !== curCue && remaining > 0.08 && remaining <= 1.25) {
        preFadedFromIdx = currentIdx;
        try {
          if (!nextCue) {
            fx.fadeOutMusic(Math.max(0.8, Math.min(1.5, remaining + 0.15)));
          } else {
            fx.setMusicCue(nextCue, { fadeOutSec: 2.8, fadeInSec: 2.6 });
          }
        } catch {}
      }
    }
  }

  function runSilentClock() {
    clearSilentTimer();
    const slide = currentSlide();
    if (!slide || !isPlaying) return;
    const dur = getSlideDuration(slide);
    silentLastTick = performance.now();

    function tick(now) {
      if (!isPlaying) return;
      const dt = Math.min(0.25, (now - silentLastTick) / 1000);
      silentLastTick = now;
      silentElapsed += dt;
      syncSubtitlesAndCues();

      if (silentElapsed >= dur) {
        handleSlideComplete();
        return;
      }
      silentTimerId = requestAnimationFrame(tick);
    }
    silentTimerId = requestAnimationFrame(tick);
  }

  function handleSlideComplete() {
    if (currentIdx + 1 < slides.length) {
      goToSlide(currentIdx + 1, { animate: true });
    } else {
      isPlaying = false;
      clearSilentTimer();
      dom.stage.classList.add("paused");
      try { if (fx) fx.fadeOutMusic(1.0); } catch {}
    }
  }

  function triggerTransition(prevSlide, nextSlide, direction) {
    clearTimeout(flipClearTimer);
    clearTimeout(cutTimer);
    dom.pageFlipLeaf.classList.remove("turning-next", "turning-prev");
    dom.cutCurtain.classList.remove("active");

    if (!prevSlide) {
      dom.imgUnder.src = nextSlide.image;
      dom.imgActive.src = nextSlide.image;
      return;
    }

    const useHardCut = nextSlide.is_end_card || prevSlide.transition === "cut";
    if (useHardCut) {
      dom.cutCurtain.classList.add("active");
      dom.imgUnder.src = nextSlide.image;
      dom.imgActive.src = nextSlide.image;
      cutTimer = setTimeout(() => {
        dom.cutCurtain.classList.remove("active");
      }, 180);
      return;
    }

    dom.imgUnder.src = nextSlide.image;
    dom.imgActive.src = nextSlide.image;
    dom.imgFlipFront.src = prevSlide.image;

    void dom.pageFlipLeaf.offsetWidth;
    dom.pageFlipLeaf.classList.add(direction >= 0 ? "turning-next" : "turning-prev");
    flipClearTimer = setTimeout(() => {
      dom.imgUnder.src = nextSlide.image;
      dom.imgActive.src = nextSlide.image;
      dom.pageFlipLeaf.classList.remove("turning-next", "turning-prev");
    }, direction >= 0 ? 680 : 580);
  }

  function goToSlide(targetIdx, opts = {}) {
    if (!slides.length) return;
    const clamped = Math.max(0, Math.min(slides.length - 1, targetIdx));
    const prevSlide = slides[currentIdx];
    const direction = clamped >= currentIdx ? 1 : -1;
    const prevIdx = currentIdx;

    stopVoiceAudio();
    currentIdx = clamped;
    const slide = currentSlide();
    const scene = scenesById.get(slide.scene_id);

    preFadedFromIdx = -1;
    silentElapsed = 0;
    activeCueKey = "";
    activeCues = buildSubtitleCues(slide);
    isPlaying = true;
    dom.stage.classList.remove("paused");

    dom.body.className = `scene-${slide.scene_id}`;
    dom.prevBtn.disabled = currentIdx === 0;
    dom.nextBtn.disabled = currentIdx === slides.length - 1;

    if (opts.animate && prevIdx !== clamped) {
      triggerTransition(prevSlide, slide, direction);
    } else {
      clearTimeout(flipClearTimer);
      clearTimeout(cutTimer);
      dom.pageFlipLeaf.classList.remove("turning-next", "turning-prev");
      dom.cutCurtain.classList.remove("active");
      dom.imgUnder.src = slide.image;
      dom.imgActive.src = slide.image;
    }

    dom.imgActive.alt = uiStrings.slide_alt_tpl
      .replace("{num}", String(slide.slide_number))
      .replace("{title}", slide.title);
    applyKenBurns(slide);
    preloadNeighbors(currentIdx);
    syncSubtitlesAndCues();

    if (fx) {
      try {
        fx.setMuted(!voiceEnabled);
        if (slide.is_end_card) {
          if (voiceEnabled) {
            fx.playComposedEndSting(slide.music_cue || "08_end_sting");
          } else {
            fx.fadeOutMusic(0.2);
          }
        } else {
          fx.setMusicCue(slide.music_cue || null, {
            fadeOutSec: 2.6,
            fadeInSec: opts.initialFadeInSec ?? 2.4,
          });
        }
      } catch {}
    }

    if (story && story.audio_ready && slide.audio) {
      if (voiceAudio.getAttribute("src") !== slide.audio) {
        voiceAudio.src = slide.audio;
        voiceAudio.load();
      } else if (voiceAudio.readyState >= 1) {
        voiceAudio.currentTime = 0;
      }
      voiceAudio.muted = !voiceEnabled;
      const playPromise = voiceAudio.play();
      if (playPromise && typeof playPromise.then === "function") {
        playPromise
          .then(() => {
            audioUnlocked = true;
            usingAudioClock = true;
            dom.stage.classList.remove("paused");
            clearSilentTimer();
            syncSubtitlesAndCues();
            if (fx && voiceEnabled && !slide.is_end_card) {
              try { fx.resumePendingMusic(); } catch {}
            }
          })
          .catch(() => {
            usingAudioClock = false;
            runSilentClock();
          });
      } else {
        usingAudioClock = true;
      }
    } else {
      voiceAudio.removeAttribute("src");
      runSilentClock();
    }
  }

  function tryResumeVoiceOnGesture() {
    if (!hasStarted) return;
    unlockAudioOnce();
    const slide = currentSlide();
    if (fx && voiceEnabled && slide && !slide.is_end_card) {
      try {
        fx.setMusicCue(slide.music_cue || null);
        fx.resumePendingMusic();
      } catch {}
    }
    if (!story || !story.audio_ready || !slide || !slide.audio || usingAudioClock || !isPlaying) return;

    const dur = getSlideDuration(slide);
    const targetSec =
      currentIdx === 0 && silentElapsed < 6.0
        ? 0
        : Math.min(silentElapsed, Math.max(0, dur - 0.25));

    if (targetSec === 0) {
      preFadedFromIdx = -1;
    silentElapsed = 0;
      activeCueKey = "";
    }

    if (voiceAudio.readyState >= 1) {
      voiceAudio.currentTime = targetSec;
    } else if (targetSec > 0) {
      voiceAudio.addEventListener(
        "loadedmetadata",
        () => {
          voiceAudio.currentTime = targetSec;
        },
        { once: true }
      );
    }

    voiceAudio.muted = !voiceEnabled;
    const p = voiceAudio.play();
    if (p && typeof p.then === "function") {
      p.then(() => {
        usingAudioClock = true;
        clearSilentTimer();
        syncSubtitlesAndCues();
      }).catch(() => {});
    }
  }

  function goPrev() {
    if (!hasStarted) return;
    unlockAudioOnce({ startMusic: false });
    showControls();
    if (currentIdx <= 0) {
      tryResumeVoiceOnGesture();
      return;
    }
    goToSlide(currentIdx - 1, { animate: true });
  }

  function goNext() {
    if (!hasStarted) return;
    unlockAudioOnce({ startMusic: false });
    showControls();
    if (currentIdx >= slides.length - 1) return;
    goToSlide(currentIdx + 1, { animate: true });
  }

  function toggleVoice() {
    if (!hasStarted) return;
    voiceEnabled = !voiceEnabled;
    unlockAudioOnce();
    applyVoiceState();
    tryResumeVoiceOnGesture();
    updateToggleButtonsUI();
    showControls();
  }

  function toggleSubtitles() {
    if (!hasStarted) return;
    subtitlesEnabled = !subtitlesEnabled;
    tryResumeVoiceOnGesture();
    updateToggleButtonsUI();
    applySubtitleVisibility();
    showControls();
  }

  function bindEvents() {
    if (dom.coverScreen) {
      dom.coverScreen.addEventListener("click", (e) => {
        e.stopPropagation();
        startStory();
      });
    }
    if (dom.startBtn) {
      dom.startBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        startStory();
      });
    }

    dom.prevBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      goPrev();
    });
    dom.nextBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      goNext();
    });
    dom.voiceBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleVoice();
    });
    dom.subtitlesBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleSubtitles();
    });

    // Keep controls visible while actively hovering/focusing a button
    [dom.prevBtn, dom.nextBtn, dom.voiceBtn, dom.subtitlesBtn].forEach((btn) => {
      btn.addEventListener("mouseenter", () => {
        pointerOverButton = true;
        showControls();
      });
      btn.addEventListener("mouseleave", () => {
        pointerOverButton = false;
        showControls();
      });
      btn.addEventListener("focus", () => {
        pointerOverButton = true;
        showControls();
      });
      btn.addEventListener("blur", () => {
        pointerOverButton = false;
        showControls();
      });
    });

    // Hover / mouse move / tap picture to reveal controls
    dom.stage.addEventListener("mousemove", () => {
      if (!hasStarted || Date.now() - lastTouchEndAt < 600) return;
      showControls();
    });
    dom.stage.addEventListener("mouseenter", () => {
      if (!hasStarted || Date.now() - lastTouchEndAt < 600) return;
      showControls();
    });
    dom.stage.addEventListener("mouseleave", () => {
      pointerOverButton = false;
      showControls(450);
    });
    dom.stage.addEventListener("click", (e) => {
      if (!hasStarted) return;
      if (!e.target.closest("button")) {
        showControls();
        tryResumeVoiceOnGesture();
      }
    });

    voiceAudio.addEventListener("playing", () => {
      audioUnlocked = true;
      usingAudioClock = true;
      dom.stage.classList.remove("paused");
      clearSilentTimer();
      syncSubtitlesAndCues();
    });
    voiceAudio.addEventListener("timeupdate", syncSubtitlesAndCues);
    voiceAudio.addEventListener("ended", handleSlideComplete);

    document.addEventListener("keydown", (e) => {
      if (!hasStarted) {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          startStory();
        }
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      }
    });

    // Swipe left/right on picture for Prev / Next
    let touchStartX = null;
    let touchStartY = null;
    dom.stage.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 1) {
          touchStartX = e.touches[0].clientX;
          touchStartY = e.touches[0].clientY;
        }
      },
      { passive: true }
    );
    dom.stage.addEventListener(
      "touchend",
      (e) => {
        lastTouchEndAt = Date.now();
        if (!hasStarted || touchStartX === null || !e.changedTouches.length) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        touchStartX = null;
        touchStartY = null;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          if (dx < 0) {
            goNext();
          } else {
            goPrev();
          }
        }
      },
      { passive: true }
    );
  }

  function applyLocalizationOverlay(storyObj, i18n) {
    if (!i18n) return;
    if (i18n.ui) {
      uiStrings = { ...DEFAULT_UI, ...i18n.ui };
    }
    if (i18n.speakers) {
      speakerLabels = { ...speakerLabels, ...i18n.speakers };
    }
    if (typeof i18n.total_duration_sec === "number" && Number.isFinite(i18n.total_duration_sec)) {
      storyObj.total_duration_sec = i18n.total_duration_sec;
    }
    (storyObj.scenes || []).forEach((sc) => {
      const tr = i18n.scenes && i18n.scenes[String(sc.id)];
      if (tr) {
        if (tr.title) sc.title = tr.title;
        if (tr.short_title) sc.short_title = tr.short_title;
        if (tr.subtitle) sc.subtitle = tr.subtitle;
      }
    });
    (storyObj.slides || []).forEach((sl) => {
      const zhTitle = i18n.slides && i18n.slides[String(sl.slide_number)];
      if (zhTitle) sl.title = zhTitle;
      const sa = i18n.slide_audio && i18n.slide_audio[String(sl.slide_number)];
      if (sa) {
        if (sa.audio) sl.audio = sa.audio;
        if (typeof sa.duration_sec === "number" && Number.isFinite(sa.duration_sec)) {
          sl.duration_sec = sa.duration_sec;
        }
      }
      (sl.turns || []).forEach((t) => {
        t.speakerKey = t.speaker;
        t.speakerLabel = speakerLabels[t.speaker] || t.speaker;
        const zhTurn = i18n.turns && i18n.turns[t.turn_id];
        if (zhTurn) t.display_text = zhTurn;
        const tt = i18n.turn_timings && i18n.turn_timings[t.turn_id];
        if (tt) {
          if (typeof tt.start_sec === "number") t.start_sec = tt.start_sec;
          if (typeof tt.end_sec === "number") t.end_sec = tt.end_sec;
        }
      });
    });
  }

  async function init() {
    dom.stage.classList.add("paused");
    dom.stage.classList.remove("controls-visible");
    dom.subtitleOverlay.hidden = true;
    dom.subtitleScrim.hidden = true;
    applyLanguageUI();
    applyVoiceState();

    try {
      const storyFetch = fetch("data/story.json", { cache: "no-store" });
      const i18nFetch = activeLang === "zh" ? fetch("data/i18n_zh.json", { cache: "no-store" }) : Promise.resolve(null);
      const [resp, i18nResp] = await Promise.all([storyFetch, i18nFetch]);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      story = await resp.json();
      if (i18nResp && i18nResp.ok) {
        const i18nData = await i18nResp.json();
        applyLocalizationOverlay(story, i18nData);
      }
      applyLanguageUI();
      slides = story.slides || [];
      (story.scenes || []).forEach((sc) => scenesById.set(sc.id, sc));
      if (fx && Array.isArray(story.music_tracks)) {
        fx.setMusicCatalog(story.music_tracks);
      }
      bindEvents();
      preloadNeighbors(-1);
      if (story.audio_ready && slides.length && slides[0].audio) {
        voiceAudio.src = slides[0].audio;
        voiceAudio.load();
      }
    } catch (err) {
      console.error("Failed to load story.json:", err);
    }
  }

  init();
})();
