/**
 * Audio FX + Dual-Deck Multi-Scene Score Crossfader for "The Alignment — Part I"
 * - Soft paper page-turn rustle SFX
 * - Dual HTML5 Audio decks for smooth scene-to-scene Lyria MP3 crossfades
 * - Strategic dead silence support (null music_cue) and Slide 21 closing sting
 * (Zero synthetic oscillator drones.)
 */
(function (global) {
  "use strict";

  class StoryAudioFX {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.noiseBuffer = null;
      this.volume = 0.62;
      this.muted = false;

      // Dual HTML5 Audio decks for smooth scene underscore crossfading
      this.deckA = new Audio();
      this.deckB = new Audio();
      this.deckA.preload = "auto";
      this.deckB.preload = "auto";
      this.activeDeck = null;

      this.catalog = new Map();
      this.currentCueId = null;
      this.pendingCue = null;
      this.musicVolume = 0.62;
      this.transitionToken = 0;
    }

    ensureContext() {
      if (this.ctx) {
        if (this.ctx.state === "suspended") {
          this.ctx.resume().catch(() => {});
        }
        return this.ctx;
      }

      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return null;

      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.masterGain.connect(this.ctx.destination);

      // Shared soft-filtered noise buffer for subtle paper page turns
      const len = this.ctx.sampleRate * 2;
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      let lastOut = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        data[i] = (lastOut + 0.06 * white) / 1.06;
        lastOut = data[i];
      }

      return this.ctx;
    }

    _otherDeck() {
      return this.activeDeck === this.deckA ? this.deckB : this.deckA;
    }

    _cancelFade(deck) {
      if (deck && typeof deck._cancelFade === "function") {
        deck._cancelFade();
        deck._cancelFade = null;
      }
    }

    _rampDeck(deck, fromVol, toVol, durationSec, onDone) {
      if (!deck) return;
      this._cancelFade(deck);

      const clampedFrom = Math.max(0, Math.min(1, fromVol));
      const clampedTo = Math.max(0, Math.min(1, toVol));
      const durMs = Math.max(0, durationSec * 1000);

      if (durMs <= 16) {
        deck.volume = clampedTo;
        if (typeof onDone === "function") onDone();
        return;
      }

      let cancelled = false;
      const startTs = performance.now();
      deck.volume = clampedFrom;

      const timerId = setInterval(() => {
        if (cancelled) return;
        const t = Math.min(1, (performance.now() - startTs) / durMs);
        deck.volume = clampedFrom + (clampedTo - clampedFrom) * t;
        if (t >= 1) {
          clearInterval(timerId);
          deck._cancelFade = null;
          if (typeof onDone === "function") onDone();
        }
      }, 25);

      deck._cancelFade = () => {
        cancelled = true;
        clearInterval(timerId);
      };
    }

    _computeTargetVolume(track) {
      if (!track || this.muted) return 0;
      if (track.is_sting) {
        return Math.max(0, Math.min(1, Number(track.gain ?? 0.85)));
      }
      const trackGain = Number(track.gain ?? 0.55);
      return Math.max(0, Math.min(1, trackGain * this.musicVolume));
    }

    setMusicCatalog(tracksArray) {
      this.catalog.clear();
      if (!Array.isArray(tracksArray)) return;
      tracksArray.forEach((tr) => {
        if (tr && tr.id && tr.file) {
          this.catalog.set(tr.id, {
            id: tr.id,
            file: tr.file,
            gain: Number(tr.gain ?? 0.55),
            loop: tr.loop !== false,
            is_sting: Boolean(tr.is_sting),
          });
        }
      });
    }

    setMusicCue(cueId, opts = {}) {
      const fadeOutSec = Number(opts.fadeOutSec ?? 1.4);
      const fadeInSec = Number(opts.fadeInSec ?? 1.4);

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
        this.activeDeck.muted = this.muted;
        if (!this.activeDeck._playPending) {
          const targetVol = this._computeTargetVolume(track);
          this._rampDeck(this.activeDeck, this.activeDeck.volume, targetVol, 0.25);
        }
        this.pendingCue = null;
        return;
      }

      const token = ++this.transitionToken;
      const outgoing = this.activeDeck;
      const incoming = this._otherDeck();

      if (outgoing && outgoing !== incoming) {
        if (!outgoing.paused) {
          this._rampDeck(outgoing, outgoing.volume, 0, fadeOutSec, () => {
            if (outgoing !== this.activeDeck || token !== this.transitionToken) {
              outgoing.pause();
            }
          });
        } else {
          this._cancelFade(outgoing);
          outgoing.pause();
        }
      }

      this._cancelFade(incoming);
      incoming._playPending = false;
      incoming.pause();
      incoming.src = track.file;
      incoming.loop = track.loop !== false;
      incoming.currentTime = 0;
      incoming.muted = this.muted;
      incoming.volume = 0;

      this.activeDeck = incoming;
      this.currentCueId = cueId;
      this.pendingCue = null;

      incoming._playPending = true;
      const p = incoming.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          incoming._playPending = false;
          if (token !== this.transitionToken) return;
          this.pendingCue = null;
          const targetVol = this._computeTargetVolume(track);
          this._rampDeck(incoming, 0, targetVol, fadeInSec);
        }).catch(() => {
          incoming._playPending = false;
          if (token !== this.transitionToken) return;
          this.pendingCue = cueId;
        });
      } else {
        incoming._playPending = false;
        const targetVol = this._computeTargetVolume(track);
        this._rampDeck(incoming, 0, targetVol, fadeInSec);
      }
    }

    resumePendingMusic() {
      if (this.muted) return;
      if (this.pendingCue) {
        const cue = this.pendingCue;
        this.pendingCue = null;
        this.setMusicCue(cue, { fadeOutSec: 0.2, fadeInSec: 1.0 });
        return;
      }
      if (this.currentCueId && this.activeDeck && this.activeDeck.paused && !this.activeDeck._playPending) {
        const track = this.catalog.get(this.currentCueId);
        if (!track || (track.is_sting && this.activeDeck.ended)) return;
        const deck = this.activeDeck;
        const token = this.transitionToken;
        deck.muted = false;
        deck._playPending = true;
        const p = deck.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            deck._playPending = false;
            if (token !== this.transitionToken) return;
            this._rampDeck(deck, deck.volume, this._computeTargetVolume(track), 0.8);
          }).catch(() => {
            deck._playPending = false;
          });
        } else {
          deck._playPending = false;
        }
      }
    }

    fadeOutMusic(sec = 1.2) {
      this.transitionToken++;
      this.pendingCue = null;
      this.currentCueId = null;
      this.activeDeck = null;
      [this.deckA, this.deckB].forEach((deck) => {
        deck._playPending = false;
        if (!deck.paused && deck.volume > 0.001) {
          this._rampDeck(deck, deck.volume, 0, sec, () => {
            deck.pause();
          });
        } else {
          this._cancelFade(deck);
          deck.volume = 0;
          deck.pause();
        }
      });
    }

    playComposedEndSting(cueId = "08_end_sting") {
      const track = this.catalog.get(cueId);
      if (!track) {
        this.fadeOutMusic(0.15);
        this.playEndSting();
        return;
      }

      const token = ++this.transitionToken;
      this.pendingCue = null;
      const outgoing = this.activeDeck;
      const incoming = this._otherDeck();

      if (outgoing && outgoing !== incoming && !outgoing.paused) {
        this._rampDeck(outgoing, outgoing.volume, 0, 0.08, () => {
          if (outgoing !== this.activeDeck) {
            outgoing.pause();
          }
        });
      }

      this._cancelFade(incoming);
      incoming._playPending = false;
      incoming.pause();
      incoming.src = track.file;
      incoming.loop = false;
      incoming.currentTime = 0;
      incoming.muted = this.muted;
      const stingVol = this.muted ? 0 : 0.90;
      incoming.volume = stingVol;

      this.activeDeck = incoming;
      this.currentCueId = cueId;

      const p = incoming.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          if (token === this.transitionToken && !this.muted && this.ctx) {
            this.playEndSting();
          }
        });
      }
    }

    setVolume(val) {
      this.volume = Math.max(0, Math.min(1, Number(val)));
      this.musicVolume = this.volume;
      if (this.ctx && this.masterGain) {
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.08);
      }
      if (this.activeDeck && this.currentCueId && !this.muted) {
        const tr = this.catalog.get(this.currentCueId);
        if (tr) {
          this._rampDeck(this.activeDeck, this.activeDeck.volume, this._computeTargetVolume(tr), 0.15);
        }
      }
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      if (this.ctx && this.masterGain) {
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.08);
      }
      if (this.activeDeck && this.currentCueId) {
        const deck = this.activeDeck;
        const tr = this.catalog.get(this.currentCueId);
        if (this.muted) {
          this._rampDeck(deck, deck.volume, 0, 0.12, () => {
            if (this.muted) deck.muted = true;
          });
        } else {
          deck.muted = false;
          const target = this._computeTargetVolume(tr);
          if (deck.paused && (!tr || !tr.is_sting || !deck.ended)) {
            this.resumePendingMusic();
          } else {
            this._rampDeck(deck, deck.volume, target, 0.25);
          }
        }
      } else if (!this.muted && this.pendingCue) {
        this.resumePendingMusic();
      }
    }

    startSceneAmbience() {
      // Deprecated no-op; multi-scene score runs via setMusicCue()
    }

    fadeOutAmbience(sec = 1.2) {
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
