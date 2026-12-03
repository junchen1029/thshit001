/**
 * 教室音效與語音朗讀引擎 (Web Audio API + SpeechSynthesis)
 * 免外部音檔依賴，支援學校防火牆環境
 */
(function () {
  let audioCtx = null;
  let muted = false;
  let speechRate = 1.06;

  function ensureAudioContext() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(freq, durationSec, type = 'sine', gainVal = 0.16, startOffset = 0) {
    if (muted) return;
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainVal, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  function playTick(secondsLeft) {
    const urgent = secondsLeft <= 2;
    playTone(urgent ? 880 : 620, 0.09, 'triangle', urgent ? 0.22 : 0.14);
  }

  function playCountdownStart() {
    playTone(523.25, 0.1, 'triangle', 0.18, 0);
    playTone(783.99, 0.16, 'triangle', 0.2, 0.1);
  }

  function playReveal() {
    playTone(440, 0.12, 'sine', 0.18, 0);
    playTone(554.37, 0.14, 'sine', 0.18, 0.1);
    playTone(659.25, 0.28, 'triangle', 0.22, 0.2);
  }

  function playWipeout() {
    playTone(330, 0.18, 'sawtooth', 0.14, 0);
    playTone(277.18, 0.2, 'sawtooth', 0.14, 0.16);
    playTone(220, 0.36, 'sawtooth', 0.16, 0.34);
  }

  function playWinnersFanfare() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      playTone(n, 0.22, 'triangle', 0.2, idx * 0.11);
    });
    // Coin sparkle
    playTone(1318.5, 0.35, 'sine', 0.18, 0.48);
    playTone(1567.98, 0.45, 'sine', 0.2, 0.58);
  }

  function playRevive() {
    const notes = [392.0, 493.88, 587.33, 783.99];
    notes.forEach((n, idx) => {
      playTone(n, 0.14, 'sine', 0.16, idx * 0.08);
    });
  }

  function playClickChoice(isTrueSide) {
    playTone(isTrueSide ? 660 : 480, 0.07, 'sine', 0.12, 0);
  }

  function pickChineseVoice() {
    if (!('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    return (
      voices.find((v) => v.lang === 'zh-TW' && v.localService) ||
      voices.find((v) => v.lang === 'zh-TW') ||
      voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('zh-tw')) ||
      voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('zh-hk')) ||
      voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('zh')) ||
      null
    );
  }

  if ('speechSynthesis' in window) {
    window.speechSynthesis.onvoiceschanged = () => {
      pickChineseVoice();
    };
  }

  function stopSpeaking() {
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (_e) {}
    }
    window.__activeUtterance = null;
  }

  /**
   * 朗讀題目並在唸完時觸發 onDone()
   */
  function speakQuestion(text, onDone) {
    stopSpeaking();
    let finished = false;
    const finishOnce = () => {
      if (finished) return;
      finished = true;
      window.__activeUtterance = null;
      if (typeof onDone === 'function') onDone();
    };

    if (muted || !('speechSynthesis' in window)) {
      const fallbackMs = Math.max(2200, Math.min(6500, text.length * 140));
      setTimeout(finishOnce, fallbackMs);
      return;
    }

    try {
      const cleanText = text.replace(/「|」/g, ' ');
      const utter = new SpeechSynthesisUtterance(`請問：${cleanText}`);
      utter.lang = 'zh-TW';
      utter.rate = speechRate;
      utter.pitch = 1.02;
      const voice = pickChineseVoice();
      if (voice) utter.voice = voice;

      window.__activeUtterance = utter;

      const safetyMs = Math.max(3800, Math.min(12500, text.length * 240 + 1800));
      const safetyTimer = setTimeout(() => {
        finishOnce();
      }, safetyMs);

      utter.onend = () => {
        clearTimeout(safetyTimer);
        setTimeout(finishOnce, 180);
      };
      utter.onerror = () => {
        clearTimeout(safetyTimer);
        setTimeout(finishOnce, 1200);
      };

      window.speechSynthesis.speak(utter);
    } catch (_err) {
      setTimeout(finishOnce, 2500);
    }
  }

  window.GameAudio = {
    unlock: ensureAudioContext,
    setMuted(val) {
      muted = Boolean(val);
      if (muted) stopSpeaking();
    },
    isMuted() {
      return muted;
    },
    setSpeechRate(val) {
      speechRate = Math.max(0.8, Math.min(1.5, Number(val) || 1.06));
    },
    getSpeechRate() {
      return speechRate;
    },
    stopSpeaking,
    speakQuestion,
    playTick,
    playCountdownStart,
    playReveal,
    playWipeout,
    playWinnersFanfare,
    playRevive,
    playClickChoice
  };
})();
