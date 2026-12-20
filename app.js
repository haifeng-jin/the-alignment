/**
 * Unified Dual-Slot Slide-Deck Cinema Controller for "The Alignment"
 * Treats Cover, Story (image + voice), and Part-Intermission screens as equal
 * first-class slides in a single ordered deck[] rendered through #slot-0 / #slot-1.
 */
(function () {
  "use strict";

  const AUTO_HIDE_MS = 3200;
  const INTERMISSION_COUNTDOWN_MS = 5000;
  const LANG_ZH_RE = /^(zh|cn|zh-cn|zh-hans|zh-tw|zh-hant)$/i;

  const DEFAULT_UI = {
    page_title: "The Alignment",
    cover_eyebrow: "",
    cover_title: "The Alignment",
    cover_play_btn: "▶\u00a0 Play from Start",
    pause_btn: "Pause",
    play_btn: "Play",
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
    part_label_tpl: "Part {num}",
    part_complete_tpl: "Part {num} Complete",
    continue_tpl: "▶\u00a0 Continue to Part {num}",
    replay_from_start: "↺\u00a0 Play from Start",
    intermission_label: "Part Complete",
    parts_nav_label: "Jump to part",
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
    slots: [
      document.getElementById("slot-0"),
      document.getElementById("slot-1"),
    ],
    cutCurtain: document.getElementById("cut-curtain"),
    subtitleScrim: document.getElementById("subtitle-scrim"),
    subtitleOverlay: document.getElementById("subtitle-overlay"),
    subLine: document.getElementById("sub-line"),
    subSpeaker: document.getElementById("sub-speaker"),
    subText: document.getElementById("sub-text"),
    prevBtn: document.getElementById("prev-btn"),
    nextBtn: document.getElementById("next-btn"),
    playPauseBtn: document.getElementById("play-pause-btn"),
    voiceBtn: document.getElementById("voice-btn"),
    subtitlesBtn: document.getElementById("subtitles-btn"),
  };

  let fx = null;
  try {
    if (window.StoryAudioFX) {
      fx = new window.StoryAudioFX();
    }
  } catch {}

  const voiceAudio = new Audio();
  voiceAudio.preload = "auto";

  // Unified deck state
  let story = null;
  let deck = [];
  let partIds = [];
  let partStartIndex = new Map();
  let completedParts = new Set();
  let scenesById = new Map();

  let currentIdx = 0;
  let activeSlotIdx = 0;
  let navToken = 0;
  let exitTimer = null;
  let cutTimer = null;

  // Audio & subtitle state
  let audioInitialized = false;
  let voiceEnabled = true;
  let subtitlesEnabled = true;
  let isPlaying = false;
  let usingAudioClock = false;
  let activeCues = [];
  let activeCueKey = "";
  let silentTimerId = null;
  let silentElapsed = 0;
  let silentLastTick = 0;
  let preFadedFromIdx = -1;
  const preloadedVoiceUrls = new Set();

  // Intermission countdown state
  let countdownRafId = null;
  let countdownPaused = false;
  let countdownRemainingMs = INTERMISSION_COUNTDOWN_MS;
  let countdownLastTs = 0;
  let activeCountdownFill = null;

  // Overlay auto-hide state
  let hideControlsTimer = null;
  let pointerOverButton = false;
  let lastTouchEndAt = 0;

  function currentSlide() {
    return deck[currentIdx] || null;
  }

  function partLabel(partId) {
    return uiStrings.part_label_tpl.replace("{num}", String(partId));
  }

  function decodeImageUrl(url) {
    if (!url) return Promise.resolve();
    const im = new Image();
    im.src = url;
    if (typeof im.decode === "function") {
      return im.decode().catch(() => {});
    }
    return Promise.resolve();
  }

  function decodeImageEl(imgEl, url) {
    if (!imgEl || !url) return Promise.resolve();
    if (imgEl.getAttribute("src") !== url) {
      imgEl.src = url;
    }
    if (typeof imgEl.decode === "function") {
      return imgEl.decode().catch(() => {});
    }
    return Promise.resolve();
  }

  function applyLanguageUI() {
    document.documentElement.lang = activeLang === "zh" ? "zh-CN" : "en";
    document.title = uiStrings.page_title;
    if (dom.prevBtn) dom.prevBtn.setAttribute("aria-label", uiStrings.prev_label);
    if (dom.nextBtn) dom.nextBtn.setAttribute("aria-label", uiStrings.next_label);
    if (dom.stage) dom.stage.setAttribute("aria-label", uiStrings.stage_label);
    if (dom.subtitleOverlay) dom.subtitleOverlay.setAttribute("aria-label", uiStrings.subtitles_label);
    updateToggleButtonsUI();
  }

  function updateToggleButtonsUI() {
    if (dom.playPauseBtn) {
      const slide = currentSlide();
      const pausedState = !slide
        ? true
        : slide.type === "story"
          ? !isPlaying
          : slide.type === "intermission"
            ? (!slide.next_part_id || countdownPaused)
            : true;
      const ppLabel = pausedState ? uiStrings.play_btn : uiStrings.pause_btn;
      dom.playPauseBtn.setAttribute("aria-label", ppLabel);
      dom.playPauseBtn.setAttribute("title", ppLabel);
      dom.playPauseBtn.setAttribute("aria-pressed", String(pausedState));
      dom.playPauseBtn.classList.toggle("is-paused", pausedState);
    }

    dom.voiceBtn.textContent = voiceEnabled ? uiStrings.voice_on : uiStrings.voice_off;
    dom.voiceBtn.setAttribute("aria-pressed", String(voiceEnabled));
    dom.voiceBtn.classList.toggle("is-off", !voiceEnabled);

    dom.subtitlesBtn.textContent = subtitlesEnabled ? uiStrings.subtitles_on : uiStrings.subtitles_off;
    dom.subtitlesBtn.setAttribute("aria-pressed", String(subtitlesEnabled));
    dom.subtitlesBtn.classList.toggle("is-off", !subtitlesEnabled);
  }

  function showControls(delayMs = AUTO_HIDE_MS) {
    const slide = currentSlide();
    if (!slide || slide.type === "cover") {
      dom.stage.classList.remove("controls-visible");
      clearTimeout(hideControlsTimer);
      return;
    }
    dom.stage.classList.add("controls-visible");
    clearTimeout(hideControlsTimer);
    if (pointerOverButton) return;
    hideControlsTimer = setTimeout(() => {
      if (!pointerOverButton) {
        dom.stage.classList.remove("controls-visible");
      }
    }, delayMs);
  }

  function applySubtitleVisibility() {
    const slide = currentSlide();
    const shouldHide =
      !subtitlesEnabled ||
      !slide ||
      slide.type !== "story" ||
      Boolean(slide.is_end_card) ||
      !activeCues.length;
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
    try {
      if (fx) {
        fx.ensureContext();
        fx.setMuted(!voiceEnabled);
        if (startMusic && isPlaying) {
          const slide = currentSlide();
          if (voiceEnabled && slide && slide.type === "story" && !slide.is_end_card) {
            fx.setMusicCue(slide.music_cue || null);
            fx.resumePendingMusic();
          }
        }
      }
    } catch {}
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

  function stopCountdown() {
    if (countdownRafId) {
      cancelAnimationFrame(countdownRafId);
      countdownRafId = null;
    }
  }

  function pauseCountdown() {
    const slide = currentSlide();
    if (!slide || slide.type !== "intermission" || !slide.next_part_id || countdownPaused) return;
    countdownPaused = true;
    stopCountdown();
    updateToggleButtonsUI();
  }

  function resumeCountdown() {
    const slide = currentSlide();
    if (!slide || slide.type !== "intermission" || !slide.next_part_id || !countdownPaused) return;
    countdownPaused = false;
    updateToggleButtonsUI();
    startCountdownLoop(slide);
  }

  function startCountdownLoop(slide) {
    stopCountdown();
    if (!slide || slide.type !== "intermission" || !slide.next_part_id || countdownPaused) return;
    countdownLastTs = performance.now();
    const targetNextIdx = slide.index + 1;

    function tick(now) {
      const cur = currentSlide();
      if (!cur || cur.index !== slide.index || countdownPaused) return;
      const dt = Math.min(250, Math.max(0, now - countdownLastTs));
      countdownLastTs = now;
      countdownRemainingMs = Math.max(0, countdownRemainingMs - dt);
      if (activeCountdownFill) {
        const pct = ((INTERMISSION_COUNTDOWN_MS - countdownRemainingMs) / INTERMISSION_COUNTDOWN_MS) * 100;
        activeCountdownFill.style.width = `${Math.max(0, Math.min(100, pct)).toFixed(2)}%`;
      }
      if (countdownRemainingMs <= 0) {
        goToIndex(targetNextIdx, { direction: 1 });
        return;
      }
      countdownRafId = requestAnimationFrame(tick);
    }
    countdownRafId = requestAnimationFrame(tick);
  }

  // --- Localization & Unified Deck Construction ---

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
    if (i18n.part_audio_overrides && Array.isArray(storyObj.parts)) {
      storyObj.parts = storyObj.parts.map((part) => {
        const ov = i18n.part_audio_overrides[String(part.id)];
        return ov ? { ...part, ...ov } : part;
      });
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

  function buildDeck(storyObj) {
    const rawSlides = storyObj.slides || [];
    const specs = Array.isArray(storyObj.parts) && storyObj.parts.length
      ? storyObj.parts
      : [{ id: 1, start_slide: 1, end_slide: rawSlides.length }];

    const byNum = new Map(rawSlides.map((s) => [s.slide_number, s]));
    const unified = [];
    const builtPartIds = [];
    const builtPartStarts = new Map();

    unified.push({ index: 0, type: "cover" });

    specs.forEach((part, pIdx) => {
      builtPartIds.push(part.id);
      const startIdx = unified.length;
      builtPartStarts.set(part.id, startIdx);

      let lastStorySlide = null;
      for (let sn = part.start_slide; sn <= part.end_slide; sn++) {
        const raw = byNum.get(sn);
        if (!raw) continue;
        const clone = JSON.parse(JSON.stringify(raw));
        const rawTurns = raw.turns || [];
        let sliceStart = 0;
        let sliceEnd = rawTurns.length;
        let kbStartSec = null;
        let kbEndSec = null;

        if (sn === part.start_slide && part.start_turn_id) {
          const foundStart = rawTurns.findIndex((t) => t.turn_id === part.start_turn_id);
          if (foundStart >= 0) {
            sliceStart = foundStart;
            kbStartSec = foundStart > 0
              ? (Number(rawTurns[foundStart - 1].end_sec) + Number(rawTurns[foundStart].start_sec)) / 2
              : Math.max(0, Number(rawTurns[foundStart].start_sec) - 0.05);
          }
        }
        if (sn === part.end_slide && part.end_turn_id) {
          const foundEnd = rawTurns.findIndex((t) => t.turn_id === part.end_turn_id);
          if (foundEnd >= 0) {
            sliceEnd = foundEnd + 1;
            if (foundEnd + 1 < rawTurns.length) {
              kbEndSec = (Number(rawTurns[foundEnd].end_sec) + Number(rawTurns[foundEnd + 1].start_sec)) / 2;
            }
          }
        }

        clone.turns = (clone.turns || []).slice(sliceStart, sliceEnd);

        if (sn === part.start_slide && part.start_turn_override && clone.turns.length) {
          clone.turns[0] = { ...clone.turns[0], ...part.start_turn_override };
        }
        if (sn === part.end_slide && part.end_turn_override && clone.turns.length) {
          const lastIdx = clone.turns.length - 1;
          clone.turns[lastIdx] = { ...clone.turns[lastIdx], ...part.end_turn_override };
        }

        if (sn === part.end_slide && part.end_audio) {
          clone.audio = part.end_audio;
          if (typeof part.end_duration_sec === "number") {
            clone.duration_sec = part.end_duration_sec;
            kbEndSec = part.end_duration_sec;
          }
        }
        if (sn === part.start_slide && part.start_audio) {
          const offset = Number(part.start_offset_sec ?? kbStartSec ?? 0);
          clone.audio = part.start_audio;
          if (typeof part.start_duration_sec === "number") clone.duration_sec = part.start_duration_sec;
          if (typeof part.start_offset_sec === "number") kbStartSec = part.start_offset_sec;
          clone.turns = clone.turns.map((t) => {
            const shiftedStart = Math.max(0, Number((Number(t.start_sec) - offset).toFixed(3)));
            const shiftedEnd = Math.max(shiftedStart + 0.1, Number((Number(t.end_sec) - offset).toFixed(3)));
            return { ...t, start_sec: shiftedStart, end_sec: shiftedEnd };
          });
        }

        if (raw.ken_burns && (kbStartSec !== null || kbEndSec !== null)) {
          const fullDur = Math.max(1, Number(raw.duration_sec || raw.est_duration_sec || 25));
          const kbFrom = Number(raw.ken_burns.from_scale ?? 1);
          const kbTo = Number(raw.ken_burns.to_scale ?? 1.06);
          const f0 = kbStartSec !== null ? Math.max(0, Math.min(1, kbStartSec / fullDur)) : 0;
          const f1 = kbEndSec !== null ? Math.max(f0, Math.min(1, kbEndSec / fullDur)) : 1;
          clone.ken_burns = {
            from_scale: Number((kbFrom + (kbTo - kbFrom) * f0).toFixed(4)),
            to_scale: Number((kbFrom + (kbTo - kbFrom) * f1).toFixed(4)),
            origin: raw.ken_burns.origin || "50% 50%",
          };
        }

        clone.index = unified.length;
        clone.type = "story";
        clone.part_id = part.id;
        unified.push(clone);
        lastStorySlide = clone;
      }

      if (lastStorySlide) {
        const nextSpec = specs[pIdx + 1];
        unified.push({
          index: unified.length,
          type: "intermission",
          part_id: part.id,
          next_part_id: nextSpec ? nextSpec.id : null,
          backdrop_image: lastStorySlide.image,
          scene_id: lastStorySlide.scene_id,
        });
      }
    });

    deck = unified;
    partIds = builtPartIds;
    partStartIndex = builtPartStarts;
  }

  // --- Subtitles & Story Clock ---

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
    if (!slide || slide.type !== "story") return 4.5;
    if (
      story &&
      story.audio_ready &&
      slide.audio &&
      voiceAudio.getAttribute("src") === slide.audio &&
      voiceAudio.readyState >= 1 &&
      Number.isFinite(voiceAudio.duration) &&
      voiceAudio.duration > 0
    ) {
      return voiceAudio.duration;
    }
    return Number(slide.duration_sec || slide.est_duration_sec || 5);
  }

  function getElapsedInSlide() {
    const slide = currentSlide();
    if (!slide || slide.type !== "story") return 0;
    return usingAudioClock ? (voiceAudio.currentTime || 0) : silentElapsed;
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
    if (!slide || slide.type !== "story") return;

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

    const nextEntry = deck[currentIdx + 1];
    if (
      isPlaying &&
      voiceEnabled &&
      fx &&
      !slide.is_end_card &&
      nextEntry &&
      nextEntry.type === "story" &&
      !nextEntry.is_end_card &&
      preFadedFromIdx !== currentIdx
    ) {
      const remaining = getSlideDuration(slide) - elapsed;
      const curCue = slide.music_cue || null;
      const nextCue = nextEntry.music_cue || null;
      if (nextCue !== curCue && remaining > 0.08 && remaining <= 1.25) {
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

  function runSilentClock(slide, token) {
    clearSilentTimer();
    if (!slide || slide.type !== "story" || !isPlaying) return;
    const endSec = getSlideDuration(slide);
    silentLastTick = performance.now();

    function tick(now) {
      if (token !== navToken || !isPlaying) return;
      const cur = currentSlide();
      if (!cur || cur.type !== "story") return;
      const dt = Math.min(0.25, (now - silentLastTick) / 1000);
      silentLastTick = now;
      silentElapsed += dt;
      syncSubtitlesAndCues();

      if (silentElapsed >= endSec) {
        goNext({ auto: true });
        return;
      }
      silentTimerId = requestAnimationFrame(tick);
    }
    silentTimerId = requestAnimationFrame(tick);
  }

  function startStoryAudio(slide, token, opts = {}) {
    if (!audioInitialized) {
      audioInitialized = true;
      voiceEnabled = true;
      updateToggleButtonsUI();
    }
    if (fx) {
      try {
        fx.ensureContext();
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
            if (token !== navToken || !isPlaying) {
              voiceAudio.pause();
              return;
            }
            usingAudioClock = true;
            clearSilentTimer();
            syncSubtitlesAndCues();
            if (fx && voiceEnabled && !slide.is_end_card) {
              try { fx.resumePendingMusic(); } catch {}
            }
          })
          .catch(() => {
            if (token !== navToken) return;
            usingAudioClock = false;
            runSilentClock(slide, token);
          });
      } else {
        usingAudioClock = true;
      }
    } else {
      voiceAudio.removeAttribute("src");
      runSilentClock(slide, token);
    }
  }

  function tryResumeVoiceOnGesture() {
    const slide = currentSlide();
    if (!slide || slide.type !== "story") return;
    unlockAudioOnce();
    if (!story || !story.audio_ready || !slide.audio || usingAudioClock || !isPlaying) return;

    const dur = getSlideDuration(slide);
    const targetSec = slide.slide_number === 1 && silentElapsed < 6.0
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
          const cur = currentSlide();
          if (cur && cur.index === slide.index) {
            voiceAudio.currentTime = targetSec;
          }
        },
        { once: true }
      );
    }

    voiceAudio.muted = !voiceEnabled;
    const p = voiceAudio.play();
    if (p && typeof p.then === "function") {
      p.then(() => {
        const cur = currentSlide();
        if (!cur || cur.index !== slide.index) return;
        usingAudioClock = true;
        clearSilentTimer();
        syncSubtitlesAndCues();
      }).catch(() => {});
    }
  }

  function preloadNeighbors(idx) {
    let firstVoiceQueued = false;
    for (let offset = 1; offset <= 3; offset++) {
      const entry = deck[idx + offset];
      if (!entry) break;
      if (entry.type === "story") {
        decodeImageUrl(entry.image);
        if (fx && entry.music_cue && typeof fx.preloadMusicCue === "function") {
          fx.preloadMusicCue(entry.music_cue);
        }
        if (!firstVoiceQueued && story && story.audio_ready && entry.audio && !preloadedVoiceUrls.has(entry.audio)) {
          firstVoiceQueued = true;
          preloadedVoiceUrls.add(entry.audio);
          const a = new Audio();
          a.preload = "auto";
          a.src = entry.audio;
          if (typeof a.load === "function") a.load();
        }
      } else if (entry.type === "intermission" && entry.backdrop_image) {
        decodeImageUrl(entry.backdrop_image);
      }
    }
  }

  // --- Shared Pure-Text Part Pills Builder ---

  function createPartsRow(opts = {}) {
    const row = document.createElement("div");
    row.className = "parts-row";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", uiStrings.parts_nav_label);

    partIds.forEach((pid) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "part-pill";
      btn.dataset.part = String(pid);
      btn.textContent = partLabel(pid);
      if (opts.highlightNext && pid === opts.nextPartId) {
        btn.classList.add("is-next");
      } else if (opts.showCompleted && completedParts.has(pid)) {
        btn.classList.add("is-completed");
      }
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        jumpToPart(pid);
      });
      row.appendChild(btn);
    });
    return row;
  }

  // --- Pluggable Per-Type Slide Content Handlers ---

  const SLIDE_HANDLERS = {
    cover: {
      mount(slotEl) {
        const wrap = document.createElement("div");
        wrap.className = "cover-slide";
        wrap.setAttribute("role", "region");
        wrap.setAttribute("aria-label", uiStrings.cover_label);

        const glow = document.createElement("div");
        glow.className = "cover-glow";
        glow.setAttribute("aria-hidden", "true");

        const content = document.createElement("div");
        content.className = "cover-content";

        const eyebrow = document.createElement("div");
        eyebrow.className = "cover-eyebrow";
        eyebrow.textContent = uiStrings.cover_eyebrow || "";
        eyebrow.hidden = !uiStrings.cover_eyebrow;

        const title = document.createElement("h1");
        title.className = "cover-title";
        title.textContent = uiStrings.cover_title;

        const divider = document.createElement("div");
        divider.className = "cover-divider";
        divider.setAttribute("aria-hidden", "true");

        const playBtn = document.createElement("button");
        playBtn.type = "button";
        playBtn.className = "cover-play-btn";
        playBtn.dataset.action = "start-story";
        playBtn.textContent = uiStrings.cover_play_btn;
        playBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          jumpToPart(partIds[0] || 1);
        });

        content.append(eyebrow, title, divider, playBtn, createPartsRow());
        wrap.append(glow, content);
        wrap.addEventListener("click", (e) => {
          if (e.target.closest("button")) return;
          e.stopPropagation();
          jumpToPart(partIds[0] || 1);
        });

        slotEl.innerHTML = "";
        slotEl.appendChild(wrap);
        return Promise.resolve();
      },
      enter() {
        isPlaying = false;
        stopVoiceAudio();
        stopCountdown();
        activeCues = [];
        applySubtitleVisibility();
        dom.stage.classList.add("paused");
        dom.stage.classList.remove("controls-visible");
        clearTimeout(hideControlsTimer);
        updateToggleButtonsUI();
        try { if (fx) fx.fadeOutMusic(1.0); } catch {}
      },
      leave() {},
    },

    story: {
      mount(slotEl, slide) {
        const wrap = document.createElement("div");
        wrap.className = "story-slide";

        const kbWrap = document.createElement("div");
        kbWrap.className = "ken-burns-wrap";
        const kb = slide.ken_burns || { from_scale: 1, to_scale: 1.06, origin: "50% 50%" };
        const dur = Math.max(4, Number(slide.duration_sec || slide.est_duration_sec || 25));
        kbWrap.style.setProperty("--kb-from", String(kb.from_scale ?? 1));
        kbWrap.style.setProperty("--kb-to", String(kb.to_scale ?? 1.06));
        kbWrap.style.setProperty("--kb-origin", kb.origin || "50% 50%");
        kbWrap.style.setProperty("--kb-duration", `${dur}s`);

        const img = document.createElement("img");
        img.className = "slide-img";
        img.alt = uiStrings.slide_alt_tpl
          .replace("{num}", String(slide.slide_number))
          .replace("{title}", slide.title);

        const vignette = document.createElement("div");
        vignette.className = "film-vignette";
        vignette.setAttribute("aria-hidden", "true");

        kbWrap.appendChild(img);
        wrap.append(kbWrap, vignette);
        slotEl.innerHTML = "";
        slotEl.appendChild(wrap);

        return decodeImageEl(img, slide.image);
      },
      enter(slotEl, slide) {
        dom.body.className = `scene-${slide.scene_id}`;
        dom.stage.classList.remove("paused");
        preFadedFromIdx = -1;
        silentElapsed = 0;
        activeCueKey = "";
        activeCues = buildSubtitleCues(slide);
        syncSubtitlesAndCues();
        updateToggleButtonsUI();
        preloadNeighbors(slide.index);
      },
      leave() {
        stopVoiceAudio();
        activeCues = [];
        activeCueKey = "";
        applySubtitleVisibility();
      },
    },

    intermission: {
      mount(slotEl, slide) {
        const wrap = document.createElement("div");
        wrap.className = "intermission-slide";
        wrap.setAttribute("role", "region");
        wrap.setAttribute("aria-label", uiStrings.intermission_label);

        const backdrop = document.createElement("img");
        backdrop.className = "intermission-backdrop";
        backdrop.alt = "";
        backdrop.setAttribute("aria-hidden", "true");

        const glow = document.createElement("div");
        glow.className = "cover-glow";
        glow.setAttribute("aria-hidden", "true");

        const content = document.createElement("div");
        content.className = "intermission-content";

        const status = document.createElement("div");
        status.className = "intermission-status";
        status.textContent = uiStrings.part_complete_tpl.replace("{num}", String(slide.part_id));

        const continueBtn = document.createElement("button");
        continueBtn.type = "button";
        continueBtn.className = "cover-play-btn countdown-btn";

        const progressFill = document.createElement("span");
        progressFill.className = "countdown-fill";
        progressFill.setAttribute("aria-hidden", "true");

        const label = document.createElement("span");
        label.className = "countdown-label";
        label.textContent = slide.next_part_id
          ? uiStrings.continue_tpl.replace("{num}", String(slide.next_part_id))
          : uiStrings.replay_from_start;

        continueBtn.append(progressFill, label);
        continueBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          jumpToPart(slide.next_part_id || (partIds[0] || 1));
        });

        const divider = document.createElement("div");
        divider.className = "cover-divider intermission-divider";
        divider.setAttribute("aria-hidden", "true");

        const partsRow = createPartsRow({
          highlightNext: Boolean(slide.next_part_id),
          nextPartId: slide.next_part_id,
          showCompleted: true,
        });
        partsRow.addEventListener("mouseenter", pauseCountdown);
        partsRow.addEventListener("focusin", pauseCountdown);

        content.append(status, continueBtn, divider, partsRow);
        wrap.append(backdrop, glow, content);

        slotEl.innerHTML = "";
        slotEl.appendChild(wrap);
        return decodeImageEl(backdrop, slide.backdrop_image);
      },
      enter(slotEl, slide, ctx) {
        isPlaying = false;
        completedParts.add(slide.part_id);
        dom.body.className = `scene-${slide.scene_id || 1}`;
        dom.stage.classList.add("paused");
        activeCues = [];
        applySubtitleVisibility();
        activeCountdownFill = slotEl.querySelector(".countdown-fill");
        if (activeCountdownFill) activeCountdownFill.style.width = "0%";

        if (ctx && ctx.prevSlide && !ctx.prevSlide.is_end_card) {
          try { if (fx) fx.fadeOutMusic(1.3); } catch {}
        }

        countdownPaused = false;
        countdownRemainingMs = INTERMISSION_COUNTDOWN_MS;
        updateToggleButtonsUI();
        startCountdownLoop(slide);
      },
      leave() {
        stopCountdown();
        activeCountdownFill = null;
        countdownPaused = false;
      },
    },
  };

  // --- ONE Unified Navigation & Transition Engine ---

  function goToIndex(targetIdx, opts = {}) {
    if (!deck.length) return;
    const clamped = Math.max(0, Math.min(deck.length - 1, targetIdx));
    if (clamped === currentIdx && !opts.force) return;

    const token = ++navToken;
    const prevSlide = deck[currentIdx];
    const nextSlide = deck[clamped];
    const direction = typeof opts.direction === "number"
      ? opts.direction
      : (clamped >= currentIdx ? 1 : -1);

    if (prevSlide && SLIDE_HANDLERS[prevSlide.type]) {
      SLIDE_HANDLERS[prevSlide.type].leave();
    }

    currentIdx = clamped;
    dom.prevBtn.disabled = currentIdx <= 0;
    dom.nextBtn.disabled = currentIdx >= deck.length - 1;

    if (nextSlide.type === "story") {
      isPlaying = true;
      startStoryAudio(nextSlide, token, {
        initialFadeInSec: prevSlide && prevSlide.type !== "story" ? 1.0 : 2.4,
      });
    } else {
      isPlaying = false;
    }

    clearTimeout(exitTimer);
    clearTimeout(cutTimer);
    dom.cutCurtain.classList.remove("active");

    const outSlot = dom.slots[activeSlotIdx];
    const inSlot = dom.slots[1 - activeSlotIdx];

    inSlot.hidden = true;
    inSlot.classList.remove("slot-exiting", "exit-next", "exit-prev");

    SLIDE_HANDLERS[nextSlide.type].mount(inSlot, nextSlide).then(() => {
      if (token !== navToken) return;

      const useHardCut =
        nextSlide.is_end_card ||
        (prevSlide && prevSlide.transition === "cut");

      if (useHardCut) {
        dom.cutCurtain.classList.add("active");
        inSlot.hidden = false;
        outSlot.hidden = true;
        outSlot.classList.remove("slot-exiting", "exit-next", "exit-prev");
        activeSlotIdx = 1 - activeSlotIdx;
        SLIDE_HANDLERS[nextSlide.type].enter(inSlot, nextSlide, { prevSlide });
        cutTimer = setTimeout(() => {
          dom.cutCurtain.classList.remove("active");
        }, 180);
      } else {
        inSlot.hidden = false;
        outSlot.classList.remove("slot-exiting", "exit-next", "exit-prev");
        void outSlot.offsetWidth;
        outSlot.classList.add("slot-exiting", direction >= 0 ? "exit-next" : "exit-prev");
        activeSlotIdx = 1 - activeSlotIdx;
        SLIDE_HANDLERS[nextSlide.type].enter(inSlot, nextSlide, { prevSlide });

        const durMs = direction >= 0 ? 680 : 580;
        exitTimer = setTimeout(() => {
          outSlot.hidden = true;
          outSlot.classList.remove("slot-exiting", "exit-next", "exit-prev");
        }, durMs);
      }

      if (nextSlide.type === "cover") {
        dom.stage.classList.remove("controls-visible");
      } else if (prevSlide && prevSlide.type === "cover") {
        showControls(AUTO_HIDE_MS);
      }
    });
  }

  function goPrev() {
    if (currentIdx <= 0) return;
    unlockAudioOnce({ startMusic: false });
    showControls();
    goToIndex(currentIdx - 1, { direction: -1 });
  }

  function goNext(opts = {}) {
    if (currentIdx >= deck.length - 1) return;
    if (!opts.auto) {
      unlockAudioOnce({ startMusic: false });
      showControls();
    }
    goToIndex(currentIdx + 1, { direction: 1 });
  }

  function jumpToPart(partId) {
    const idx = partStartIndex.get(partId);
    if (idx === undefined) return;
    goToIndex(idx, { direction: idx >= currentIdx ? 1 : -1 });
  }

  function pauseStory() {
    if (!isPlaying) return;
    isPlaying = false;
    stopVoiceAudio();
    dom.stage.classList.add("paused");
    if (fx && typeof fx.pauseMusic === "function") {
      try { fx.pauseMusic(); } catch {}
    }
    updateToggleButtonsUI();
  }

  function resumeStory() {
    const slide = currentSlide();
    if (!slide || slide.type !== "story" || isPlaying) return;
    const token = navToken;
    isPlaying = true;
    dom.stage.classList.remove("paused");
    updateToggleButtonsUI();

    if (fx) {
      try {
        fx.ensureContext();
        fx.setMuted(!voiceEnabled);
        if (voiceEnabled) {
          if (fx.activeDeck && fx.currentCueId && !slide.is_end_card) {
            fx.resumeMusic();
          } else if (slide.is_end_card) {
            fx.resumeMusic();
          } else if (slide.music_cue) {
            fx.setMusicCue(slide.music_cue, { fadeOutSec: 0.4, fadeInSec: 0.6 });
          }
        }
      } catch {}
    }

    if (story && story.audio_ready && slide.audio) {
      if (voiceAudio.getAttribute("src") !== slide.audio) {
        voiceAudio.src = slide.audio;
        voiceAudio.load();
      }
      voiceAudio.muted = !voiceEnabled;
      const playPromise = voiceAudio.play();
      if (playPromise && typeof playPromise.then === "function") {
        playPromise
          .then(() => {
            if (token !== navToken || !isPlaying) {
              voiceAudio.pause();
              return;
            }
            usingAudioClock = true;
            clearSilentTimer();
            syncSubtitlesAndCues();
          })
          .catch(() => {
            if (token !== navToken || !isPlaying) return;
            usingAudioClock = false;
            runSilentClock(slide, token);
          });
      } else {
        usingAudioClock = true;
      }
    } else {
      runSilentClock(slide, token);
    }
  }

  function togglePlayPause() {
    const slide = currentSlide();
    if (!slide || slide.type === "cover") return;
    if (slide.type === "story") {
      if (isPlaying) {
        pauseStory();
      } else {
        resumeStory();
      }
    } else if (slide.type === "intermission") {
      if (!slide.next_part_id) {
        jumpToPart(partIds[0] || 1);
      } else if (countdownPaused) {
        resumeCountdown();
      } else {
        pauseCountdown();
      }
    }
    showControls();
  }

  function toggleVoice() {
    const slide = currentSlide();
    if (!slide || slide.type === "cover") return;
    voiceEnabled = !voiceEnabled;
    unlockAudioOnce();
    applyVoiceState();
    tryResumeVoiceOnGesture();
    updateToggleButtonsUI();
    showControls();
  }

  function toggleSubtitles() {
    const slide = currentSlide();
    if (!slide || slide.type === "cover") return;
    subtitlesEnabled = !subtitlesEnabled;
    tryResumeVoiceOnGesture();
    updateToggleButtonsUI();
    applySubtitleVisibility();
    showControls();
  }

  function bindEvents() {
    dom.prevBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      goPrev();
    });
    dom.nextBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      goNext();
    });
    if (dom.playPauseBtn) {
      dom.playPauseBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        togglePlayPause();
      });
    }
    dom.voiceBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleVoice();
    });
    dom.subtitlesBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleSubtitles();
    });

    [dom.playPauseBtn, dom.prevBtn, dom.nextBtn, dom.voiceBtn, dom.subtitlesBtn].filter(Boolean).forEach((btn) => {
      btn.addEventListener("mouseenter", () => {
        pointerOverButton = true;
        showControls();
      });
      btn.addEventListener("mouseleave", () => {
        pointerOverButton = false;
        if (dom.stage.classList.contains("controls-visible")) {
          showControls();
        }
      });
      btn.addEventListener("focus", () => {
        pointerOverButton = true;
        showControls();
      });
      btn.addEventListener("blur", () => {
        pointerOverButton = false;
        if (dom.stage.classList.contains("controls-visible")) {
          showControls();
        }
      });
    });

    dom.stage.addEventListener("mousemove", () => {
      const slide = currentSlide();
      if (!slide || slide.type === "cover" || Date.now() - lastTouchEndAt < 600) return;
      showControls();
    });
    dom.stage.addEventListener("mouseenter", () => {
      const slide = currentSlide();
      if (!slide || slide.type === "cover" || Date.now() - lastTouchEndAt < 600) return;
      showControls();
    });
    dom.stage.addEventListener("mouseleave", () => {
      pointerOverButton = false;
      if (dom.stage.classList.contains("controls-visible")) {
        showControls(450);
      }
    });
    dom.stage.addEventListener("click", (e) => {
      const slide = currentSlide();
      if (!slide || slide.type === "cover") return;
      if (!e.target.closest("button")) {
        showControls();
        if (slide.type === "intermission") {
          pauseCountdown();
        } else if (slide.type === "story") {
          tryResumeVoiceOnGesture();
        }
      }
    });

    voiceAudio.addEventListener("playing", () => {
      const slide = currentSlide();
      if (!slide || slide.type !== "story" || !isPlaying) {
        voiceAudio.pause();
        return;
      }
      usingAudioClock = true;
      clearSilentTimer();
      syncSubtitlesAndCues();
    });
    voiceAudio.addEventListener("timeupdate", syncSubtitlesAndCues);
    voiceAudio.addEventListener("ended", () => {
      const slide = currentSlide();
      if (
        !isPlaying ||
        !slide ||
        slide.type !== "story" ||
        !slide.audio ||
        voiceAudio.getAttribute("src") !== slide.audio
      ) {
        return;
      }
      goNext({ auto: true });
    });

    document.addEventListener("keydown", (e) => {
      const slide = currentSlide();
      if (!slide) return;
      if (slide.type === "cover") {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          jumpToPart(partIds[0] || 1);
        }
        return;
      }
      if (slide.type === "intermission") {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          jumpToPart(slide.next_part_id || (partIds[0] || 1));
        } else if (e.key === "Escape") {
          e.preventDefault();
          pauseCountdown();
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          goPrev();
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          goNext();
        }
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === " ") {
        if (e.target && e.target.closest("button")) return;
        e.preventDefault();
        togglePlayPause();
      }
    });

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
        const slide = currentSlide();
        if (!slide || slide.type === "cover" || touchStartX === null || !e.changedTouches.length) return;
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
      buildDeck(story);
      applyLanguageUI();
      (story.scenes || []).forEach((sc) => scenesById.set(sc.id, sc));
      if (fx && Array.isArray(story.music_tracks)) {
        fx.setMusicCatalog(story.music_tracks);
      }

      // Mount Cover slide (deck[0]) into #slot-0 with live handlers
      activeSlotIdx = 0;
      currentIdx = 0;
      dom.slots[0].hidden = false;
      dom.slots[1].hidden = true;
      dom.prevBtn.disabled = true;
      dom.nextBtn.disabled = deck.length <= 1;
      await SLIDE_HANDLERS.cover.mount(dom.slots[0], deck[0]);

      bindEvents();

      // Preload opening slide images for all parts + first slide voice
      partStartIndex.forEach((idx) => {
        const entry = deck[idx];
        if (entry && entry.type === "story" && entry.image) {
          decodeImageUrl(entry.image);
        }
      });
      preloadNeighbors(0);
      const firstStoryIdx = partStartIndex.get(partIds[0] || 1);
      const firstStory = firstStoryIdx !== undefined ? deck[firstStoryIdx] : null;
      if (story.audio_ready && firstStory && firstStory.audio) {
        voiceAudio.src = firstStory.audio;
        voiceAudio.load();
      }
    } catch (err) {
      console.error("Failed to load story.json:", err);
    }
  }

  init();
})();
