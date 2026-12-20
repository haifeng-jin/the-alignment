/**
 * Audio FX + Dual-Deck Web Audio Equal-Power Score Crossfader for "The Alignment — Part I"
 * - Routes both HTML5 score decks through Web Audio GainNodes for hardware-smooth,
 *   equal-power crossfades across desktop & iOS/macOS Safari (with curved fallback).
 * - Preloads upcoming Lyria cues and keeps Slide 19-20 dead silence + Slide 21 sting crisp.
 * (Zero synthetic oscillator drones.)
 */
(function (global) {
  "use strict";

  class StoryAudioFX {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.musicMasterGain = null;
      this.noiseBuffer = null;
      this.volume = 0.62;
      this.muted = false;
      this.paused = false;
      this.useWebAudioDecks = false;

      // Dual HTML5 Audio decks for smooth scene-to-scene Lyria MP3 crossfades
      this.deckA = new Audio();
      this.deckB = new Audio();
      this.deckA.preload = "auto";
      this.deckB.preload = "auto";
      this._initDeckState(this.deckA);
      this._initDeckState(this.deckB);
      this.activeDeck = null;

      this.catalog = new Map();
      this._preloaded = new Map();
      this.currentCueId = null;
      this.pendingCue = null;
      this.musicVolume = 0.62;
      this.transitionToken = 0;
      this._pendingOutgoingTimer = null;
    }

    _initDeckState(deck) {
      deck.volume = 0;
      deck._gainNode = null;
      deck._mediaSource = null;
      deck._gainValue = 0;
      deck._fadeStartTs = 0;
      deck._fadeDurMs = 0;
      deck._fadeFrom = 0;
      deck._fadeTo = 0;
      deck._fadeKind = "smooth";
      deck._fadeTarget = 0;
      deck._fadeStartAudioTime = 0;
      deck._fadeDurAudioSec = 0;
      deck._cancelFade = null;
      deck._playPending = false;
    }

    ensureContext() {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!this.ctx) {
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : this.volume;
        this.masterGain.connect(this.ctx.destination);

        this.musicMasterGain = this.ctx.createGain();
        this.musicMasterGain.gain.value = this.muted ? 0 : 1.0;
        this.musicMasterGain.connect(this.ctx.destination);

        // Shared soft-filtered noise buffer for optional SFX
        const len = this.ctx.sampleRate * 2;
        this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = this.noiseBuffer.getChannelData(0);
        let lastOut = 0;
        for (let i = 0; i < len; i++) {
          const white = Math.random() * 2 - 1;
          data[i] = (lastOut + 0.06 * white) / 1.06;
          lastOut = data[i];
        }
      } else if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }

      if (!this.musicMasterGain && this.ctx) {
        this.musicMasterGain = this.ctx.createGain();
        this.musicMasterGain.gain.value = this.muted ? 0 : 1.0;
        this.musicMasterGain.connect(this.ctx.destination);
      }

      if (this.ctx && typeof this.ctx.createMediaElementSource === "function" && this.musicMasterGain) {
        try {
          [this.deckA, this.deckB].forEach((deck) => {
            if (!deck._mediaSource) {
              const src = this.ctx.createMediaElementSource(deck);
              const gain = this.ctx.createGain();
              const curGain = Math.max(0, Math.min(1, Number(deck._gainValue ?? deck.volume ?? 0)));
              gain.gain.value = curGain;
              src.connect(gain);
              gain.connect(this.musicMasterGain);
              deck._mediaSource = src;
              deck._gainNode = gain;
              deck._gainValue = curGain;
              deck.volume = 1;
            }
          });
          this.useWebAudioDecks = Boolean(this.deckA._gainNode && this.deckB._gainNode);
        } catch {
          this.useWebAudioDecks = false;
        }
      }

      return this.ctx;
    }

    _otherDeck() {
      return this.activeDeck === this.deckA ? this.deckB : this.deckA;
    }

    _evalCurve(fromVol, toVol, t, kind) {
      const clampedT = Math.max(0, Math.min(1, t));
      if (kind === "in") {
        return fromVol + (toVol - fromVol) * Math.pow(Math.sin(clampedT * Math.PI * 0.5), 1.6);
      }
      if (kind === "out") {
        return toVol + (fromVol - toVol) * Math.pow(Math.cos(clampedT * Math.PI * 0.5), 1.4);
      }
      return fromVol + (toVol - fromVol) * (0.5 - 0.5 * Math.cos(Math.PI * clampedT));
    }

    _getLiveGain(deck) {
      if (!deck) return 0;
      if (deck._cancelFade && deck._fadeDurMs > 0) {
        const elapsedMs =
          this.useWebAudioDecks && this.ctx && deck._fadeStartAudioTime > 0
            ? Math.max(0, (this.ctx.currentTime - deck._fadeStartAudioTime) * 1000)
            : Math.max(0, performance.now() - deck._fadeStartTs);
        const t = Math.min(1, elapsedMs / deck._fadeDurMs);
        return Math.max(0, Math.min(1, this._evalCurve(deck._fadeFrom, deck._fadeTo, t, deck._fadeKind)));
      }
      return Math.max(0, Math.min(1, Number(deck._gainValue ?? 0)));
    }

    _cancelFade(deck) {
      if (deck && typeof deck._cancelFade === "function") {
        deck._cancelFade();
        deck._cancelFade = null;
      }
    }

    _clearPendingOutgoingTimer() {
      if (this._pendingOutgoingTimer) {
        clearTimeout(this._pendingOutgoingTimer);
        this._pendingOutgoingTimer = null;
      }
    }

    _rampDeck(deck, toVol, durationSec, opts = {}) {
      if (!deck) return;
      const curve = opts.curve || "smooth";
      const onDone = opts.onDone;
      const fromVol = this._getLiveGain(deck);
      this._cancelFade(deck);

      const clampedTo = Math.max(0, Math.min(1, Number(toVol) || 0));
      const durMs = Math.max(0, Number(durationSec || 0) * 1000);

      deck._fadeFrom = fromVol;
      deck._fadeTo = clampedTo;
      deck._fadeTarget = clampedTo;
      deck._fadeKind = curve;
      deck._fadeDurMs = durMs;

      if (durMs <= 16) {
        if (this.useWebAudioDecks && deck._gainNode && this.ctx) {
          const now = this.ctx.currentTime;
          const param = deck._gainNode.gain;
          try {
            param.cancelScheduledValues(now);
            param.setValueAtTime(clampedTo, now);
          } catch {
            param.value = clampedTo;
          }
        } else {
          deck.volume = clampedTo;
        }
        deck._gainValue = clampedTo;
        deck._fadeDurMs = 0;
        if (typeof onDone === "function") onDone();
        return;
      }

      if (this.useWebAudioDecks && deck._gainNode && this.ctx) {
        const param = deck._gainNode.gain;
        const now = this.ctx.currentTime;
        const durSec = durMs / 1000;
        const startAt = now + 0.004;
        deck._fadeStartAudioTime = startAt;
        deck._fadeDurAudioSec = durSec;
        deck._fadeStartTs = performance.now();

        const points = 64;
        const curveArr = new Float32Array(points);
        for (let i = 0; i < points; i++) {
          const t = i / (points - 1);
          curveArr[i] = Math.max(0, Math.min(1, this._evalCurve(fromVol, clampedTo, t, curve)));
        }

        param.cancelScheduledValues(now);
        param.setValueAtTime(fromVol, now);
        param.setValueCurveAtTime(curveArr, startAt, durSec);

        let cancelled = false;
        const tid = setTimeout(() => {
          if (cancelled) return;
          deck._gainValue = clampedTo;
          deck._fadeDurMs = 0;
          deck._cancelFade = null;
          if (typeof onDone === "function") onDone();
        }, durMs + 24);

        deck._cancelFade = () => {
          if (cancelled) return;
          cancelled = true;
          clearTimeout(tid);
          const cur = Math.max(0, Math.min(1, this._evalCurve(
            fromVol,
            clampedTo,
            Math.min(1, Math.max(0, (this.ctx.currentTime - startAt) / Math.max(0.001, durSec))),
            curve
          )));
          deck._gainValue = cur;
          deck._fadeDurMs = 0;
          try {
            const tNow = this.ctx.currentTime;
            param.cancelScheduledValues(tNow);
            param.setValueAtTime(cur, tNow);
          } catch {}
        };
        return;
      }

      // Fallback: curved HTMLMediaElement.volume ramp (~60Hz)
      let cancelled = false;
      deck._fadeStartAudioTime = 0;
      deck._fadeStartTs = performance.now();
      deck.volume = fromVol;
      deck._gainValue = fromVol;

      const timerId = setInterval(() => {
        if (cancelled) return;
        const t = Math.min(1, (performance.now() - deck._fadeStartTs) / durMs);
        const val = Math.max(0, Math.min(1, this._evalCurve(fromVol, clampedTo, t, curve)));
        deck.volume = val;
        deck._gainValue = val;
        if (t >= 1) {
          clearInterval(timerId);
          deck._fadeDurMs = 0;
          deck._cancelFade = null;
          if (typeof onDone === "function") onDone();
        }
      }, 16);

      deck._cancelFade = () => {
        if (cancelled) return;
        cancelled = true;
        clearInterval(timerId);
        deck._gainValue = deck.volume;
        deck._fadeDurMs = 0;
      };
    }

    _computeTargetVolume(track) {
      if (!track || (!this.useWebAudioDecks && this.muted)) return 0;
      if (track.is_sting) {
        return Math.max(0, Math.min(1, Number(track.gain ?? 0.90)));
      }
      const trackGain = Number(track.gain ?? 0.95);
      return Math.max(0, Math.min(1, trackGain * this.musicVolume));
    }

    setMusicCatalog(tracksArray) {
      this.catalog.clear();
      this._preloaded.clear();
      if (!Array.isArray(tracksArray)) return;
      tracksArray.forEach((tr) => {
        if (tr && tr.id && tr.file) {
          this.catalog.set(tr.id, {
            id: tr.id,
            file: tr.file,
            gain: Number(tr.gain ?? 0.95),
            loop: tr.loop !== false,
            is_sting: Boolean(tr.is_sting),
          });
        }
      });
    }

    preloadMusicCue(cueId) {
      if (!cueId || this._preloaded.has(cueId)) return;
      const track = this.catalog.get(cueId);
      if (!track || !track.file) return;
      try {
        const pre = new Audio();
        pre.preload = "auto";
        pre.src = track.file;
        if (typeof pre.load === "function") pre.load();
        this._preloaded.set(cueId, pre);
      } catch {}
    }

    setMusicCue(cueId, opts = {}) {
      this.paused = false;
      const fadeOutSec = Number(opts.fadeOutSec ?? 2.8);
      const fadeInSec = Number(opts.fadeInSec ?? 2.6);

      if (!this.ctx) {
        this.ensureContext();
      }

      if (!cueId) {
        this.fadeOutMusic(fadeOutSec);
        return;
      }

      const track = this.catalog.get(cueId);
      if (!track) {
        this.fadeOutMusic(fadeOutSec);
        return;
      }

      // Continuous playback if same cue is already running or play() is in-flight
      if (
        cueId === this.currentCueId &&
        this.activeDeck &&
        (!this.activeDeck.paused || this.activeDeck._playPending)
      ) {
        if (!this.useWebAudioDecks) {
          this.activeDeck.muted = this.muted;
        }
        const targetVol = this._computeTargetVolume(track);
        if (!this.activeDeck._playPending && Math.abs((this.activeDeck._fadeTarget ?? 0) - targetVol) > 0.01) {
          this._rampDeck(this.activeDeck, targetVol, 0.6, { curve: "smooth" });
        }
        this.pendingCue = null;
        return;
      }

      this._clearPendingOutgoingTimer();
      const token = ++this.transitionToken;
      const outgoing = this.activeDeck;
      const incoming = this._otherDeck();

      this._cancelFade(incoming);
      incoming._playPending = false;
      incoming.pause();
      incoming.src = track.file;
      incoming.loop = track.loop !== false;
      incoming.currentTime = 0;
      incoming.muted = !this.useWebAudioDecks && this.muted;
      if (this.useWebAudioDecks) {
        incoming.volume = 1;
      }
      this._rampDeck(incoming, 0, 0);

      this.activeDeck = incoming;
      this.currentCueId = cueId;
      this.pendingCue = null;

      let outgoingStarted = false;
      const startOutgoingFade = () => {
        if (outgoingStarted || token !== this.transitionToken) return;
        outgoingStarted = true;
        this._clearPendingOutgoingTimer();
        if (!outgoing || outgoing === incoming) return;
        if (!outgoing.paused) {
          this._rampDeck(outgoing, 0, fadeOutSec, {
            curve: "out",
            onDone: () => {
              if (outgoing !== this.activeDeck) {
                outgoing.pause();
              }
            },
          });
        } else {
          this._rampDeck(outgoing, 0, 0);
          outgoing.pause();
        }
      };

      if (outgoing && outgoing !== incoming && !outgoing.paused) {
        this._pendingOutgoingTimer = setTimeout(startOutgoingFade, 350);
      }

      incoming._playPending = true;
      const p = incoming.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          incoming._playPending = false;
          if (token !== this.transitionToken) return;
          this.pendingCue = null;
          startOutgoingFade();
          const targetVol = this._computeTargetVolume(track);
          this._rampDeck(incoming, targetVol, fadeInSec, { curve: "in" });
        }).catch(() => {
          incoming._playPending = false;
          if (token !== this.transitionToken) return;
          startOutgoingFade();
          this.pendingCue = cueId;
        });
      } else {
        incoming._playPending = false;
        startOutgoingFade();
        const targetVol = this._computeTargetVolume(track);
        this._rampDeck(incoming, targetVol, fadeInSec, { curve: "in" });
      }
    }

    resumePendingMusic() {
      if (this.muted || this.paused) return;
      if (!this.ctx) {
        this.ensureContext();
      }
      if (this.pendingCue) {
        const cue = this.pendingCue;
        this.pendingCue = null;
        this.setMusicCue(cue, { fadeOutSec: 0.4, fadeInSec: 1.2 });
        return;
      }
      if (this.currentCueId && this.activeDeck && this.activeDeck.paused && !this.activeDeck._playPending) {
        const track = this.catalog.get(this.currentCueId);
        if (!track || (track.is_sting && this.activeDeck.ended)) return;
        const deck = this.activeDeck;
        const token = this.transitionToken;
        deck.muted = false;
        if (this.useWebAudioDecks) deck.volume = 1;
        deck._playPending = true;
        const p = deck.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            deck._playPending = false;
            if (token !== this.transitionToken) return;
            this._rampDeck(deck, this._computeTargetVolume(track), 0.9, { curve: "in" });
          }).catch(() => {
            deck._playPending = false;
          });
        } else {
          deck._playPending = false;
          this._rampDeck(deck, this._computeTargetVolume(track), 0.9, { curve: "in" });
        }
      }
    }

    fadeOutMusic(sec = 1.4) {
      this.paused = false;
      this._clearPendingOutgoingTimer();
      this.transitionToken++;
      this.pendingCue = null;
      this.currentCueId = null;
      this.activeDeck = null;
      [this.deckA, this.deckB].forEach((deck) => {
        deck._playPending = false;
        if (!deck.paused && this._getLiveGain(deck) > 0.001) {
          this._rampDeck(deck, 0, sec, {
            curve: "out",
            onDone: () => {
              if (deck !== this.activeDeck) {
                deck.pause();
              }
            },
          });
        } else {
          this._rampDeck(deck, 0, 0);
          deck.pause();
        }
      });
    }

    pauseMusic() {
      this.paused = true;
      this._clearPendingOutgoingTimer();
      this.transitionToken++;
      [this.deckA, this.deckB].forEach((deck) => {
        deck._playPending = false;
        if (deck !== this.activeDeck) {
          this._cancelFade(deck);
          deck.pause();
        } else if (!deck.paused && !this.muted && this._getLiveGain(deck) > 0.001) {
          this._rampDeck(deck, 0, 0.12, {
            curve: "out",
            onDone: () => {
              if (this.paused) {
                deck.pause();
              }
            },
          });
        } else {
          this._cancelFade(deck);
          deck.pause();
        }
      });
    }

    resumeMusic() {
      this.paused = false;
      if (this.muted) return;
      if (!this.ctx) {
        this.ensureContext();
      }
      if (this.pendingCue) {
        this.resumePendingMusic();
        return;
      }
      if (this.activeDeck && this.currentCueId) {
        const track = this.catalog.get(this.currentCueId);
        if (!track || (track.is_sting && this.activeDeck.ended)) return;
        const deck = this.activeDeck;
        const token = ++this.transitionToken;
        deck.muted = false;
        if (this.useWebAudioDecks) deck.volume = 1;
        deck._playPending = true;
        const p = deck.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            deck._playPending = false;
            if (token !== this.transitionToken || this.paused || this.muted) return;
            this._rampDeck(deck, this._computeTargetVolume(track), 0.25, { curve: "in" });
          }).catch(() => {
            deck._playPending = false;
          });
        } else {
          deck._playPending = false;
          if (token === this.transitionToken && !this.paused && !this.muted) {
            this._rampDeck(deck, this._computeTargetVolume(track), 0.25, { curve: "in" });
          }
        }
      }
    }

    playComposedEndSting(cueId = "08_end_sting") {
      this.paused = false;
      if (!this.ctx) {
        this.ensureContext();
      }
      const track = this.catalog.get(cueId);
      if (!track) {
        this.fadeOutMusic(0.18);
        this.playEndSting();
        return;
      }

      this._clearPendingOutgoingTimer();
      const token = ++this.transitionToken;
      this.pendingCue = null;
      const outgoing = this.activeDeck;
      const incoming = this._otherDeck();

      if (outgoing && outgoing !== incoming && !outgoing.paused) {
        this._rampDeck(outgoing, 0, 0.18, {
          curve: "out",
          onDone: () => {
            if (outgoing !== this.activeDeck) {
              outgoing.pause();
            }
          },
        });
      }

      this._cancelFade(incoming);
      incoming._playPending = false;
      incoming.pause();
      incoming.src = track.file;
      incoming.loop = false;
      incoming.currentTime = 0;
      incoming.muted = !this.useWebAudioDecks && this.muted;
      if (this.useWebAudioDecks) {
        incoming.volume = 1;
      }
      this._rampDeck(incoming, 0.0001, 0);

      this.activeDeck = incoming;
      this.currentCueId = cueId;

      const stingTarget = !this.useWebAudioDecks && this.muted ? 0 : 0.90;
      const p = incoming.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          if (token === this.transitionToken) {
            this._rampDeck(incoming, stingTarget, 0.025, { curve: "in" });
          }
        }).catch(() => {
          if (token === this.transitionToken && !this.muted && this.ctx) {
            this.playEndSting();
          }
        });
      } else {
        this._rampDeck(incoming, stingTarget, 0.025, { curve: "in" });
      }
    }

    setVolume(val) {
      this.volume = Math.max(0, Math.min(1, Number(val)));
      this.musicVolume = this.volume;
      if (this.ctx && this.masterGain) {
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.08);
      }
      if (this.activeDeck && this.currentCueId && (!this.muted || this.useWebAudioDecks)) {
        const tr = this.catalog.get(this.currentCueId);
        if (tr) {
          this._rampDeck(this.activeDeck, this._computeTargetVolume(tr), 0.25, { curve: "smooth" });
        }
      }
    }

    setMuted(muted) {
      const nextMuted = Boolean(muted);
      if (nextMuted === this.muted) return;
      this.muted = nextMuted;

      if (this.ctx && this.masterGain) {
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.08);
      }

      if (this.useWebAudioDecks && this.ctx && this.musicMasterGain) {
        const now = this.ctx.currentTime;
        const param = this.musicMasterGain.gain;
        const target = this.muted ? 0 : 1.0;
        const dur = this.muted ? 0.18 : 0.35;
        param.cancelScheduledValues(now);
        param.setValueAtTime(param.value, now);
        param.linearRampToValueAtTime(target, now + dur);
        if (!this.muted && !this.paused) {
          this.resumePendingMusic();
        }
        return;
      }

      if (this.activeDeck && this.currentCueId) {
        const deck = this.activeDeck;
        const tr = this.catalog.get(this.currentCueId);
        if (this.muted) {
          this._rampDeck(deck, 0, 0.18, {
            curve: "out",
            onDone: () => {
              if (this.muted) deck.muted = true;
            },
          });
        } else {
          deck.muted = false;
          if (!this.paused) {
            const target = this._computeTargetVolume(tr);
            if (deck.paused && (!tr || !tr.is_sting || !deck.ended)) {
              this.resumePendingMusic();
            } else {
              this._rampDeck(deck, target, 0.35, { curve: "in" });
            }
          }
        }
      } else if (!this.muted && !this.paused && this.pendingCue) {
        this.resumePendingMusic();
      }
    }

    startSceneAmbience() {
      // Deprecated no-op; multi-scene score runs via setMusicCue()
    }

    fadeOutAmbience(sec = 1.4) {
      this.fadeOutMusic(sec);
    }

    playPageTurn(direction = 1) {
      const ctx = this.ensureContext();
      if (!ctx || !this.noiseBuffer || this.muted || this.volume <= 0.01) return;

      const now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      const startFreq = direction >= 0 ? 1100 : 1650;
      const endFreq = direction >= 0 ? 2200 : 950;
      bp.frequency.setValueAtTime(startFreq, now);
      bp.frequency.exponentialRampToValueAtTime(endFreq, now + 0.18);
      bp.Q.value = 1.6;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.14, now + 0.045);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

      src.connect(bp);
      bp.connect(gain);
      gain.connect(this.masterGain);

      src.start(now, Math.random() * 0.5, 0.25);
    }

    playEndSting() {
      const ctx = this.ensureContext();
      if (!ctx || this.muted || this.volume <= 0.01) return;

      const now = ctx.currentTime;
      const stingGain = ctx.createGain();
      stingGain.gain.setValueAtTime(0.0001, now);
      stingGain.gain.linearRampToValueAtTime(0.32, now + 0.06);
      stingGain.gain.exponentialRampToValueAtTime(0.0001, now + 4.1);
      stingGain.connect(this.masterGain);

      [55.0, 110.0, 164.81, 311.13].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        osc.type = idx < 2 ? "triangle" : "sine";
        osc.frequency.setValueAtTime(freq, now);
        const g = ctx.createGain();
        g.gain.value = idx === 0 ? 0.55 : idx === 1 ? 0.35 : idx === 2 ? 0.16 : 0.09;
        osc.connect(g);
        g.connect(stingGain);
        osc.start(now);
        osc.stop(now + 4.25);
      });
    }
  }

  global.StoryAudioFX = StoryAudioFX;
})(window);
