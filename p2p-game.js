(function () {
  const $ = (id) => document.getElementById(id);
  const QUESTIONS = window.TRIVIA_QUESTIONS || [];
  const COLORS = ['#0d9488','#e11d48','#d97706','#2563eb','#059669','#dc2626','#ca8a04','#0284c7','#ea580c','#4f46e5'];
  const BOT_NAMES = ['陳冠宇','林子軒','張語彤','李品妍','王宥廷','吳承恩','劉芷晴','蔡宇翔','楊詠晴','許哲維','鄭羽希','謝秉諺','郭采潔','洪宇辰','邱品睿','曾筠庭','廖柏翰','賴思妤','徐子晴','周宥辰','葉品希','蘇柏宇','莊語恩','呂承翰','江芷妤'];

  function esc(str) {
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }
  function shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // Detect URL query params (?room=4829 -> Student mode, ?mode=host -> Host mode)
  const params = new URLSearchParams(window.location.search);
  const urlRoom = (params.get('room') || '').trim();
  const urlMode = (params.get('mode') || '').trim();

  function showRole(role) {
    $('role-view').hidden = role !== 'role';
    $('host-view').hidden = role !== 'host';
    $('student-view').hidden = role !== 'student';
  }

  $('btn-enter-host').addEventListener('click', () => {
    window.GameAudio.unlock();
    initHost();
  });
  $('btn-enter-student').addEventListener('click', () => {
    window.GameAudio.unlock();
    showRole('student');
  });
  $('s-btn-back-role').addEventListener('click', () => showRole('role'));

  if (urlRoom) {
    $('s-inp-room').value = urlRoom;
    showRole('student');
  } else if (urlMode === 'host') {
    initHost();
  } else {
    showRole('role');
  }

  // ==================== HOST ENGINE (Authoritative PeerJS Room) ====================
  let hostInitialized = false;
  function initHost() {
    showRole('host');
    if (hostInitialized) return;
    hostInitialized = true;

    const roomCode = String(Math.floor(1000 + Math.random() * 9000));
    const peerId = `trivia100-room-${roomCode}`;
    const joinUrl = `${window.location.origin}${window.location.pathname}?room=${roomCode}`;

    $('h-room-pill').innerHTML = `房號 <strong class="mono-num">${roomCode}</strong>`;
    $('h-room-code-text').textContent = roomCode;
    $('h-modal-room-code').textContent = roomCode;
    $('h-join-url').textContent = joinUrl;
    $('h-modal-join-url').textContent = joinUrl;

    // Render QR Codes
    if (window.QRCode) {
      $('h-qr-box').innerHTML = '';
      new QRCode($('h-qr-box'), { text: joinUrl, width: 120, height: 120, colorDark: '#14212b', colorLight: '#ffffff' });
      $('h-modal-qr-box').innerHTML = '';
      new QRCode($('h-modal-qr-box'), { text: joinUrl, width: 216, height: 216, colorDark: '#14212b', colorLight: '#ffffff' });
    }

    const conns = new Map(); // peerConn -> token
    const players = new Map(); // token -> player
    const tokenEls = new Map();

    const BANKS = window.QUESTION_BANKS || {
      trivia: { id: 'trivia', name: '🌍 決戰 100 題冷知識', shortName: '冷知識 100 題', questions: QUESTIONS }
    };
    let selectedBankId = 'trivia';
    let countdownSeconds = 10;

    function getCurrentBank() {
      return BANKS[selectedBankId] || BANKS.trivia;
    }

    let deck = shuffle(getCurrentBank().questions);
    let deckIdx = 0;
    let phase = 'lobby';
    let paused = false;
    let fogMode = false;
    let roundNumber = 0;
    let roundQCount = 0;
    let roundInitialAlive = 0;
    let currentQ = null;
    let phaseEndsAt = 0;
    let phaseDurMs = 0;
    let mainTimer = null;
    let botTimers = [];
    let lastTickSec = null;
    let lastElimCount = 0;
    let prevAliveTokens = [];
    let roundWinners = [];
    let endReason = null;

    function clearTimers() {
      if (mainTimer) { clearTimeout(mainTimer); mainTimer = null; }
      botTimers.forEach(clearTimeout);
      botTimers = [];
    }

    function effectiveThreshold() {
      if (roundInitialAlive > 5) return 5;
      if (roundInitialAlive <= 1) return 0;
      return 1;
    }

    function buildState() {
      const isRevealed = phase === 'reveal' || phase === 'round_summary' || phase === 'game_over';
      const list = Array.from(players.values()).sort((a, b) => (parseInt(a.seatNo, 10) || 0) - (parseInt(b.seatNo, 10) || 0));
      const alive = list.filter(p => p.alive);
      const bank = getCurrentBank();
      return {
        serverNow: Date.now(),
        phase,
        paused,
        fogMode,
        bankId: bank.id,
        bankName: bank.name,
        countdownSeconds,
        roundNumber,
        roundQCount,
        roundInitialAlive,
        effectiveThreshold: effectiveThreshold(),
        askedCount: deckIdx,
        totalQuestions: deck.length,
        phaseEndsAt,
        phaseDurMs,
        lastElimCount,
        endReason,
        roundWinners,
        currentQ: currentQ ? {
          id: currentQ.id,
          category: currentQ.category,
          question: currentQ.question,
          answer: isRevealed ? currentQ.answer : null,
          explanation: isRevealed ? currentQ.explanation : null
        } : null,
        counts: {
          total: list.length,
          alive: alive.length,
          left: (isRevealed || !fogMode) ? alive.filter(p => p.choice === true).length : null,
          right: (isRevealed || !fogMode) ? alive.filter(p => p.choice === false).length : null,
          center: alive.filter(p => p.choice === null).length
        },
        players: list.map(p => ({
          token: p.token,
          className: p.className,
          seatNo: p.seatNo,
          name: p.name,
          color: p.color,
          alive: p.alive,
          isBot: !!p.isBot,
          chips: p.chips,
          correct: p.correct,
          choice: (isRevealed || !fogMode) ? p.choice : null,
          hasChosen: p.choice !== null
        }))
      };
    }

    function broadcast() {
      const state = buildState();
      renderHost(state);
      for (const conn of conns.keys()) {
        if (conn.open) {
          try { conn.send({ type: 'state', state }); } catch (_) {}
        }
      }
    }

    // PeerJS Host Setup
    if (typeof Peer === 'undefined') {
      $('h-room-pill').innerHTML = `離線模式（可先用模擬學生測試）`;
    } else {
      try {
        const peer = new Peer(peerId);
        peer.on('open', () => {
          $('h-room-pill').innerHTML = `🟢 連線就緒・房號 <strong class="mono-num">${roomCode}</strong>`;
        });
        peer.on('error', (err) => {
          console.error('PeerJS Host error:', err);
          $('h-room-pill').innerHTML = `房號 <strong class="mono-num">${roomCode}</strong>（連線重試中）`;
        });

        peer.on('connection', (conn) => {
          conn.on('open', () => {
            try { conn.send({ type: 'state', state: buildState() }); } catch (_) {}
          });
          conn.on('data', (msg) => {
            if (!msg || typeof msg !== 'object') return;
            if (msg.type === 'join') {
              const className = String(msg.className || '全班').trim().slice(0, 12) || '全班';
              const seatNo = String(msg.seatNo || '').trim().slice(0, 6);
              const name = String(msg.name || '').trim().slice(0, 14);
              if (!seatNo || !name) return;

              let token = msg.token || '';
              let p = token ? players.get(token) : null;
              if (!p) {
                for (const ex of players.values()) {
                  if (!ex.isBot && ex.className === className && ex.seatNo === seatNo && ex.name === name) {
                    p = ex; token = ex.token; break;
                  }
                }
              }
              if (!token) token = 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
              if (!p) {
                const canAlive = phase === 'lobby' || (roundQCount <= 1 && (phase === 'reading' || phase === 'countdown'));
                p = {
                  token, className, seatNo, name,
                  color: COLORS[players.size % COLORS.length],
                  alive: canAlive, isBot: false, chips: 0, correct: 0, choice: null
                };
                players.set(token, p);
              } else {
                p.className = className; p.seatNo = seatNo; p.name = name;
              }
              conns.set(conn, token);
              try { conn.send({ type: 'joined', token }); } catch (_) {}
              broadcast();
            } else if (msg.type === 'choose') {
              const token = msg.token || conns.get(conn);
              const p = token ? players.get(token) : null;
              if (p && phase === 'countdown' && typeof msg.choice === 'boolean') {
                p.choice = msg.choice;
                broadcast();
              }
            }
          });
          conn.on('close', () => {
            conns.delete(conn);
          });
        });
      } catch (err) {
        console.error('Peer init failed:', err);
      }
    }

    function coordsFor(zone, idx, count) {
      if (zone === 'center') {
        const cols = count > 9 ? 2 : 1;
        const col = idx % cols, row = Math.floor(idx / cols), rows = Math.max(1, Math.ceil(count / cols));
        return { x: cols === 1 ? 50 : (col === 0 ? 44 : 56), y: rows === 1 ? 50 : 20 + (row / (rows - 1)) * 66 };
      }
      const cols = count <= 4 ? 1 : count <= 10 ? 2 : 3;
      const col = idx % cols, row = Math.floor(idx / cols), rows = Math.max(1, Math.ceil(count / cols));
      const minX = zone === 'left' ? 11 : 59, maxX = zone === 'left' ? 40 : 89;
      return {
        x: cols === 1 ? (minX + maxX) / 2 : minX + (col / (cols - 1)) * (maxX - minX),
        y: rows === 1 ? 52 : 20 + (row / (rows - 1)) * 66
      };
    }

    function renderHost(st) {
      const alive = st.players.filter(p => p.alive);
      const out = st.players.filter(p => !p.alive);
      const hasBots = st.players.some(p => p.isBot);

      $('h-round').innerHTML = `第 <strong>${Math.max(1, st.roundNumber)}</strong> 輪`;
      $('h-progress').innerHTML = `題目 <strong class="mono-num">${st.askedCount} / ${st.totalQuestions}</strong>`;
      $('h-alive').innerHTML = `存活 <strong class="mono-num">${alive.length}</strong> / ${st.counts.total} 人（目標 ≤ ${st.effectiveThreshold || 5}）`;
      $('h-btn-bots').textContent = hasBots ? '🧹 清除模擬學生' : '🤖 召喚模擬全班 (+25人)';
      $('h-player-count').textContent = `目前已入場：${st.counts.total} 位學生`;

      $('h-lobby').hidden = st.phase !== 'lobby';
      $('h-question-panel').hidden = st.phase === 'lobby';

      if (st.currentQ && st.phase !== 'lobby') {
        $('h-q-cat').textContent = `📌 ${st.currentQ.category}`;
        $('h-q-meta').textContent = `第 ${st.roundNumber} 輪・本輪第 ${st.roundQCount} 題（總進度 ${st.askedCount} / ${st.totalQuestions}）`;
        $('h-q-text').textContent = st.currentQ.question;

        if (st.phase === 'reading') {
          $('h-timer-orb').classList.remove('is-urgent');
          $('h-timer-label').textContent = window.GameAudio.isMuted() ? '👀 請看題目' : '🔊 語音唸題中';
          $('h-timer-digits').textContent = '聽題';
          $('h-reveal-strip').hidden = true;
          $('h-btn-pause').hidden = true;
          $('h-btn-step').hidden = false;
          $('h-btn-step').textContent = `⏭️ 略過朗讀直接倒數 ${st.countdownSeconds || 10} 秒`;
        } else if (st.phase === 'countdown') {
          $('h-reveal-strip').hidden = true;
          $('h-btn-pause').hidden = true;
          $('h-btn-step').hidden = false;
          $('h-btn-step').textContent = '⚡ 立即截止開獎';
        } else {
          $('h-timer-orb').classList.remove('is-urgent');
          $('h-timer-label').textContent = '本題正解';
          $('h-timer-digits').textContent = st.currentQ.answer ? '⭕ 對' : '❌ 錯';
          $('h-reveal-strip').hidden = false;
          $('h-reveal-pill').className = `reveal-answer-pill ${st.currentQ.answer ? 'is-true' : 'is-false'}`;
          $('h-reveal-pill').textContent = st.currentQ.answer ? '⭕ 正確答案：對（TRUE）' : '❌ 正確答案：錯（FALSE）';
          $('h-reveal-exp').textContent = `💡 ${st.currentQ.explanation || ''}`;
          $('h-reveal-sum').textContent = `淘汰 ${st.lastElimCount} 人・剩 ${alive.length} 人`;
          $('h-btn-pause').hidden = st.phase !== 'reveal';
          $('h-btn-pause').textContent = st.paused ? '▶️ 繼續下一題' : '⏸️ 暫停講解';
          $('h-btn-step').hidden = st.phase !== 'reveal';
          $('h-btn-step').textContent = '⏭️ 立即下一題';
        }
      }

      const isRevealed = st.phase === 'reveal' || st.phase === 'round_summary' || st.phase === 'game_over';
      $('h-court-left').classList.toggle('is-correct-side', isRevealed && st.currentQ?.answer === true);
      $('h-court-left').classList.toggle('is-wrong-side', isRevealed && st.currentQ?.answer === false);
      $('h-court-right').classList.toggle('is-correct-side', isRevealed && st.currentQ?.answer === false);
      $('h-court-right').classList.toggle('is-wrong-side', isRevealed && st.currentQ?.answer === true);

      $('h-count-left').textContent = st.counts.left === null ? '🙈 迷霧中' : `${st.counts.left} 人`;
      $('h-count-right').textContent = st.counts.right === null ? '🙈 迷霧中' : `${st.counts.right} 人`;
      $('h-center-tag').textContent = st.phase === 'lobby'
        ? `教室中線集合區（${alive.length} 人就位）`
        : (st.fogMode && st.phase === 'countdown')
        ? `迷霧模式：已選邊 ${alive.filter(p => p.hasChosen).length} / ${alive.length} 人`
        : `教室中線（${st.counts.center} 人未選）`;

      const leftG = [], rightG = [], centerG = [];
      alive.forEach(p => {
        if (p.choice === true) leftG.push(p);
        else if (p.choice === false) rightG.push(p);
        else centerG.push(p);
      });

      const aliveSet = new Set(alive.map(p => p.token));
      for (const [tk, el] of tokenEls.entries()) {
        if (!aliveSet.has(tk)) { el.remove(); tokenEls.delete(tk); }
      }
      const winSet = new Set((st.roundWinners || []).map(w => w.token));

      function place(group, zone) {
        group.forEach((p, i) => {
          let el = tokenEls.get(p.token);
          if (!el) {
            el = document.createElement('div');
            el.className = 'student-token';
            $('h-tokens-layer').appendChild(el);
            tokenEls.set(p.token, el);
          }
          const pt = coordsFor(zone, i, group.length);
          el.style.left = pt.x + '%';
          el.style.top = pt.y + '%';
          el.classList.toggle('is-winner-glow', winSet.has(p.token));
          const chip = p.chips > 0 ? `<span class="mini-chip">🪙${p.chips}</span>` : '';
          const html = `<span class="class-pill">${esc(p.className)}</span><span class="seat-dot" style="background:${esc(p.color)}">${esc(p.seatNo)}</span><span>${esc(p.name)}</span>${chip}`;
          if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; }
        });
      }
      place(leftG, 'left');
      place(rightG, 'right');
      place(centerG, 'center');

      $('h-bench-title').textContent = `👻 本輪淘汰觀戰區（${out.length} 人，等場上剩 ≤ 5 人即全體復活）：`;
      $('h-bench-list').innerHTML = out.length === 0
        ? '<span style="font-size:0.8rem; color:hsla(0,0%,100%,0.48);">目前全員在場上奮戰中！</span>'
        : out.map(p => `<span class="bench-chip">${esc(p.className)} ${esc(p.seatNo)}號 ${esc(p.name)}${p.chips ? ` 🪙${p.chips}` : ''}</span>`).join('');

      const showSum = st.phase === 'round_summary' || st.phase === 'game_over';
      $('h-summary-modal').hidden = !showSum;
      if (showSum) {
        if (st.phase === 'game_over') {
          $('h-sum-badge').textContent = '🏆 100 題冷知識全數挑戰完畢！';
          $('h-sum-title').textContent = '🎊 終極冷知識王總結算';
          $('h-sum-sub').textContent = '以下為全班累計籌碼前段班：';
          const top = [...st.players].sort((a,b) => b.chips - a.chips || b.correct - a.correct).slice(0, 6);
          $('h-sum-winners').innerHTML = top.map((w,i) => `<div class="winner-card"><strong>#${i+1}</strong><div><strong>${esc(w.className)} ${esc(w.seatNo)}號 ${esc(w.name)}</strong></div><span class="chip-badge">🪙 ${w.chips} 枚</span></div>`).join('');
          $('h-btn-revive').textContent = '🔄 重新洗牌 100 題再開新局';
          $('h-btn-retry-wipeout').hidden = true;
        } else if (st.endReason === 'wipeout') {
          $('h-sum-badge').textContent = `第 ${st.roundNumber} 輪突發狀況`;
          $('h-sum-title').textContent = '😱 全軍覆沒！本題無人答對！';
          $('h-sum-sub').textContent = '可直接「全體復活開下一輪」，或讓剛剛場上的人原地重戰一題！';
          $('h-sum-winners').innerHTML = '';
          $('h-btn-revive').textContent = `⚡ 全體復活！開始第 ${st.roundNumber + 1} 輪`;
          $('h-btn-retry-wipeout').hidden = prevAliveTokens.length === 0;
        } else {
          $('h-sum-badge').textContent = `第 ${st.roundNumber} 輪決戰完成（剩餘題庫 ${st.totalQuestions - st.askedCount} 題）`;
          $('h-sum-title').textContent = `🎉 恭喜留到最後的 ${st.roundWinners.length} 位生存贏家！`;
          $('h-sum-sub').textContent = '每人獲贈「獎勵籌碼 +1 枚 🪙」！準備全體復活再戰！';
          $('h-sum-winners').innerHTML = st.roundWinners.map(w => `<div class="winner-card"><span class="class-pill" style="background:var(--ink-900);color:#fde047;padding:0.12rem 0.45rem;border-radius:999px;font-size:0.75rem;font-weight:900;">${esc(w.className)}</span><span class="seat-dot" style="width:30px;height:30px;border-radius:50%;background:${esc(w.color)};color:#fff;display:inline-flex;align-items:center;justify-content:center;font-weight:900;">${esc(w.seatNo)}</span><strong>${esc(w.name)}</strong><span class="chip-badge">🪙 共 ${w.chips} 枚</span></div>`).join('');
          $('h-btn-revive').textContent = `⚡ 全體復活！開始第 ${st.roundNumber + 1} 輪`;
          $('h-btn-retry-wipeout').hidden = true;
        }
      }
    }

    function startRound(customTokens = null) {
      clearTimers();
      window.GameAudio.stopSpeaking();
      if (players.size === 0) {
        alert('目前還沒有學生連線！可先按「🤖 召喚模擬全班」測試，或讓學生掃描 QR Code 加入。');
        return;
      }
      if (deckIdx >= deck.length) {
        deck = shuffle(getCurrentBank().questions); deckIdx = 0; roundNumber = 0;
      }
      if (customTokens) {
        const s = new Set(customTokens);
        for (const p of players.values()) { p.alive = s.has(p.token); p.choice = null; }
      } else {
        roundNumber += 1; roundQCount = 0;
        for (const p of players.values()) { p.alive = true; p.choice = null; }
      }
      roundInitialAlive = Array.from(players.values()).filter(p => p.alive).length;
      roundWinners = []; endReason = null; paused = false;
      window.GameAudio.playRevive();
      nextQuestion();
    }

    function nextQuestion() {
      clearTimers();
      if (deckIdx >= deck.length) { phase = 'game_over'; broadcast(); return; }
      currentQ = deck[deckIdx++];
      roundQCount += 1; paused = false;
      for (const p of players.values()) p.choice = null;
      phase = 'reading'; phaseEndsAt = 0; phaseDurMs = 0;
      broadcast();
      window.GameAudio.speakQuestion(currentQ.question, () => {
        if (phase === 'reading') startCountdown();
      });
    }

    function startCountdown() {
      clearTimers();
      window.GameAudio.stopSpeaking();
      phase = 'countdown';
      const durMs = Math.max(3, countdownSeconds) * 1000;
      phaseDurMs = durMs;
      phaseEndsAt = Date.now() + durMs;
      lastTickSec = null;
      window.GameAudio.playCountdownStart();
      broadcast();

      for (const p of players.values()) {
        if (!p.isBot || !p.alive) continue;
        const ans = Math.random() < 0.62 ? currentQ.answer : !currentQ.answer;
        const t1 = setTimeout(() => {
          if (phase !== 'countdown') return;
          const hes = Math.random() < 0.18;
          p.choice = hes ? !ans : ans;
          broadcast();
          if (hes) {
            botTimers.push(setTimeout(() => {
              if (phase !== 'countdown') return;
              p.choice = ans; broadcast();
            }, 600 + Math.random() * Math.min(2000, durMs * 0.25)));
          }
        }, 550 + Math.random() * Math.min(6200, durMs * 0.65));
        botTimers.push(t1);
      }
      mainTimer = setTimeout(resolveQuestion, durMs);
    }

    function resolveQuestion() {
      clearTimers();
      const aliveBefore = Array.from(players.values()).filter(p => p.alive);
      prevAliveTokens = aliveBefore.map(p => p.token);
      let elim = 0;
      for (const p of aliveBefore) {
        if (p.choice === currentQ.answer) p.correct += 1;
        else { p.alive = false; elim += 1; }
      }
      lastElimCount = elim;
      const surv = Array.from(players.values()).filter(p => p.alive);
      const hitEnd = surv.length === 0 ||
        (roundInitialAlive === 1 && roundQCount >= 3) ||
        (roundInitialAlive > 1 && surv.length <= effectiveThreshold()) ||
        deckIdx >= deck.length;

      phase = 'reveal';
      phaseDurMs = hitEnd ? 3600 : 4600;
      phaseEndsAt = Date.now() + phaseDurMs;
      if (surv.length === 0) window.GameAudio.playWipeout();
      else window.GameAudio.playReveal();
      broadcast();

      mainTimer = setTimeout(() => {
        if (hitEnd) finishRound();
        else if (!paused) nextQuestion();
      }, phaseDurMs);
    }

    function finishRound() {
      clearTimers();
      const surv = Array.from(players.values()).filter(p => p.alive);
      if (surv.length > 0) {
        endReason = 'winners';
        surv.forEach(p => { p.chips += 1; });
        roundWinners = surv.map(p => ({ token: p.token, className: p.className, seatNo: p.seatNo, name: p.name, color: p.color, chips: p.chips }));
        window.GameAudio.playWinnersFanfare();
      } else {
        endReason = 'wipeout';
        roundWinners = [];
        window.GameAudio.playWipeout();
      }
      phase = deckIdx >= deck.length ? 'game_over' : 'round_summary';
      phaseEndsAt = 0;
      broadcast();
    }

    // Host RAF Timer
    function hostRaf() {
      if (phaseEndsAt > 0 && phaseDurMs > 0 && !paused) {
        const rem = Math.max(0, phaseEndsAt - Date.now());
        $('h-progress-fill').style.width = `${Math.min(100, (rem / phaseDurMs) * 100)}%`;
        if (phase === 'countdown') {
          $('h-timer-label').textContent = '⏱️ 快選邊站！';
          $('h-timer-digits').textContent = `${(rem / 1000).toFixed(1)}s`;
          $('h-timer-orb').classList.toggle('is-urgent', rem <= 2300);
          const sec = Math.ceil(rem / 1000);
          if (sec >= 1 && sec !== lastTickSec) { lastTickSec = sec; window.GameAudio.playTick(sec); }
        }
      } else {
        $('h-progress-fill').style.width = '0%';
      }
      requestAnimationFrame(hostRaf);
    }
    requestAnimationFrame(hostRaf);

    // Host Buttons
    $('h-btn-start').addEventListener('click', () => { window.GameAudio.unlock(); startRound(); });
    $('h-btn-revive').addEventListener('click', () => { window.GameAudio.unlock(); startRound(); });
    $('h-btn-retry-wipeout').addEventListener('click', () => { window.GameAudio.unlock(); startRound(prevAliveTokens); });
    $('h-btn-step').addEventListener('click', () => {
      window.GameAudio.unlock();
      if (phase === 'reading') startCountdown();
      else if (phase === 'countdown') resolveQuestion();
      else if (phase === 'reveal') {
        const surv = Array.from(players.values()).filter(p => p.alive);
        if (surv.length === 0 || surv.length <= effectiveThreshold() || deckIdx >= deck.length) finishRound();
        else nextQuestion();
      }
    });
    $('h-btn-pause').addEventListener('click', () => {
      if (phase !== 'reveal') return;
      paused = !paused;
      if (paused) { clearTimers(); phaseEndsAt = 0; broadcast(); }
      else nextQuestion();
    });
    $('h-btn-bots').addEventListener('click', () => {
      const hasBots = Array.from(players.values()).some(p => p.isBot);
      if (hasBots) {
        for (const [tk, p] of players.entries()) if (p.isBot) players.delete(tk);
      } else {
        BOT_NAMES.forEach((n, i) => {
          const tk = `bot_${i}_${Date.now()}`;
          players.set(tk, {
            token: tk, className: '801', seatNo: String(i + 1).padStart(2, '0'), name: n,
            color: COLORS[i % COLORS.length], alive: phase === 'lobby', isBot: true, chips: 0, correct: 0, choice: null
          });
        });
      }
      broadcast();
    });
    $('h-btn-fog').addEventListener('click', () => {
      fogMode = !fogMode;
      $('h-btn-fog').textContent = fogMode ? '🙈 防跟風迷霧' : '👀 即時看跑位';
      broadcast();
    });
    $('h-btn-mute').addEventListener('click', () => {
      const m = !window.GameAudio.isMuted();
      window.GameAudio.setMuted(m);
      $('h-btn-mute').textContent = m ? '🔇 靜音中' : '🔊 語音開啟';
    });
    $('h-bank-select').addEventListener('change', () => {
      selectedBankId = $('h-bank-select').value;
      const bank = getCurrentBank();
      deck = shuffle(bank.questions);
      deckIdx = 0;
      $('h-brand-title').textContent = `⚡ ${bank.name}`;
      broadcast();
    });
    $('h-countdown-select').addEventListener('change', () => {
      countdownSeconds = Number($('h-countdown-select').value) || 10;
      $('h-lobby-sec-text').textContent = String(countdownSeconds);
      broadcast();
    });
    $('h-btn-reset').addEventListener('click', () => {
      if (!confirm('確定要回到待機畫面（可重新選擇題庫並洗牌）嗎？')) return;
      clearTimers(); window.GameAudio.stopSpeaking();
      deck = shuffle(getCurrentBank().questions); deckIdx = 0; roundNumber = 0; roundQCount = 0;
      phase = 'lobby'; currentQ = null; phaseEndsAt = 0; roundWinners = [];
      for (const p of players.values()) { p.alive = true; p.chips = 0; p.correct = 0; p.choice = null; }
      broadcast();
    });
    $('h-btn-copy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(joinUrl); $('h-btn-copy').textContent = '已複製！'; setTimeout(() => $('h-btn-copy').textContent = '複製網址', 1500); } catch (_) {}
    });
    $('h-btn-qr').addEventListener('click', () => $('h-qr-modal').hidden = false);
    $('h-btn-close-qr').addEventListener('click', () => $('h-qr-modal').hidden = true);
    $('h-btn-lb').addEventListener('click', () => {
      const sorted = Array.from(players.values()).sort((a,b) => b.chips - a.chips || b.correct - a.correct);
      $('h-lb-tbody').innerHTML = sorted.map((p,i) => `<tr><td class="mono-num"><strong>#${i+1}</strong></td><td>${esc(p.className)}</td><td class="mono-num">${esc(p.seatNo)}</td><td><strong>${esc(p.name)}</strong></td><td><span class="chip-badge">🪙 ${p.chips}</span></td><td class="mono-num">${p.correct} 題</td></tr>`).join('') || '<tr><td colspan="6" style="text-align:center;">尚無資料</td></tr>';
      $('h-lb-modal').hidden = false;
    });
    $('h-btn-close-lb').addEventListener('click', () => $('h-lb-modal').hidden = true);
    $('h-btn-export-csv').addEventListener('click', () => {
      const sorted = Array.from(players.values()).sort((a,b) => b.chips - a.chips || b.correct - a.correct);
      const rows = [['名次','班級','座號','姓名','獎勵籌碼','累計答對'], ...sorted.map((p,i)=>[i+1,p.className,p.seatNo,p.name,p.chips,p.correct])];
      const csv = '\uFEFF' + rows.map(r => r.map(c => `"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
      a.download = '決戰100題冷知識_籌碼成績單.csv';
      a.click();
    });

    broadcast();
  }

  // ==================== STUDENT CLIENT (WebRTC PeerJS) ====================
  let stuPeer = null;
  let stuConn = null;
  let myToken = null;
  let myLocalChoice = null;
  let lastQKey = null;
  let stuState = null;
  let stuOffsetMs = 0;

  $('s-join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    window.GameAudio.unlock();
    const room = $('s-inp-room').value.trim();
    const className = $('s-inp-class').value.trim() || '全班';
    const seatNo = $('s-inp-seat').value.trim();
    const name = $('s-inp-name').value.trim();
    if (!room || !seatNo || !name) return;

    $('s-join-err').hidden = true;
    $('s-btn-join').disabled = true;
    $('s-btn-join').textContent = '連線教室中...';

    if (stuPeer) { try { stuPeer.destroy(); } catch (_) {} }
    stuPeer = new Peer();
    stuPeer.on('open', () => {
      stuConn = stuPeer.connect(`trivia100-room-${room}`, { reliable: true });
      const timeout = setTimeout(() => {
        if (!myToken) {
          $('s-join-err').hidden = false;
          $('s-join-err').textContent = '找不到此房號，請確認老師大螢幕上的 4 位數房號！';
          $('s-btn-join').disabled = false;
          $('s-btn-join').textContent = '🏃 進入教室選邊戰場';
        }
      }, 7000);

      stuConn.on('open', () => {
        stuConn.send({ type: 'join', className, seatNo, name, token: myToken || '' });
      });
      stuConn.on('data', (msg) => {
        if (msg.type === 'joined') {
          clearTimeout(timeout);
          myToken = msg.token;
          $('s-join-card').hidden = true;
          $('s-arena').hidden = false;
          if (stuState) renderStudent(stuState);
        } else if (msg.type === 'state') {
          stuOffsetMs = msg.state.serverNow - Date.now();
          stuState = msg.state;
          if (myToken) renderStudent(stuState);
        }
      });
      stuConn.on('error', () => {
        clearTimeout(timeout);
        $('s-join-err').hidden = false;
        $('s-join-err').textContent = '連線失敗，請檢查房號後重試！';
        $('s-btn-join').disabled = false;
        $('s-btn-join').textContent = '🏃 進入教室選邊戰場';
      });
    });
    stuPeer.on('error', () => {
      $('s-join-err').hidden = false;
      $('s-join-err').textContent = '找不到該房號或網路異常，請重新確認！';
      $('s-btn-join').disabled = false;
      $('s-btn-join').textContent = '🏃 進入教室選邊戰場';
    });
  });

  function setStuChoiceBtns(selected, enabled) {
    $('s-btn-true').disabled = !enabled;
    $('s-btn-false').disabled = !enabled;
    $('s-btn-true').classList.toggle('is-selected', selected === true);
    $('s-btn-false').classList.toggle('is-selected', selected === false);
    if (selected === true) {
      $('s-marker').style.left = '25%'; $('s-marker').textContent = '📍 你站在：⭕ 對';
      $('s-sub-true').textContent = '✅ 已站這邊'; $('s-sub-false').textContent = '點此換邊';
    } else if (selected === false) {
      $('s-marker').style.left = '75%'; $('s-marker').textContent = '📍 你站在：❌ 錯';
      $('s-sub-true').textContent = '點此換邊'; $('s-sub-false').textContent = '✅ 已站這邊';
    } else {
      $('s-marker').style.left = '50%'; $('s-marker').textContent = '📍 站在中線上';
      $('s-sub-true').textContent = '站左邊（覺得對）'; $('s-sub-false').textContent = '站右邊（覺得錯）';
    }
  }

  function sendStuChoice(val) {
    if (!stuConn || !stuConn.open || !stuState || stuState.phase !== 'countdown') return;
    window.GameAudio.unlock();
    window.GameAudio.playClickChoice(val);
    myLocalChoice = val;
    setStuChoiceBtns(val, true);
    stuConn.send({ type: 'choose', token: myToken, choice: val });
  }
  $('s-btn-true').addEventListener('click', () => sendStuChoice(true));
  $('s-btn-false').addEventListener('click', () => sendStuChoice(false));

  function renderStudent(st) {
    const me = st.players.find(p => p.token === myToken);
    if (!me) return;
    const qKey = st.currentQ ? `${st.askedCount}_${st.currentQ.id}` : 'none';
    if (qKey !== lastQKey || st.phase === 'reading' || st.phase === 'lobby') {
      lastQKey = qKey; myLocalChoice = null;
    }

    $('s-me-badge').textContent = `${me.className} ${me.seatNo}號 ${me.name}`;
    $('s-me-chips').textContent = `🪙 ${me.chips} 枚`;
    $('s-me-status').className = `status-tag ${me.alive ? 'alive' : 'out'}`;
    $('s-me-status').textContent = me.alive ? '🟢 場上存活' : '👻 觀戰中（等復活）';
    $('s-alive-counter').textContent = `場上存活：${st.counts.alive} / ${st.counts.total} 人`;

    const shown = me.choice !== null ? me.choice : myLocalChoice;
    if (st.phase === 'lobby') {
      $('s-q-meta').textContent = '教室集合中'; $('s-timer').textContent = '待機中';
      $('s-q-text').textContent = '你已站上教室中央分界線！請看前方投影幕，等老師按下開始...';
      $('s-feedback').hidden = true; setStuChoiceBtns(null, false); return;
    }
    if (st.currentQ) {
      $('s-q-meta').textContent = `第 ${st.roundNumber} 輪・題 ${st.askedCount}/${st.totalQuestions}｜${st.currentQ.category}`;
      $('s-q-text').textContent = st.currentQ.question;
    }
    if (st.phase === 'reading') {
      const sec = st.countdownSeconds || 10;
      $('s-timer').textContent = '🔊 聽題中'; $('s-feedback').hidden = false;
      $('s-feedback').innerHTML = me.alive ? `👂 <strong>仔細聽題！</strong>唸完立即倒數 <strong>${sec} 秒</strong>選邊！` : '👻 觀戰中，等場上剩 ≤ 5 人馬上全體復活！';
      setStuChoiceBtns(null, false);
    } else if (st.phase === 'countdown') {
      $('s-feedback').hidden = false;
      $('s-feedback').innerHTML = me.alive ? '🏃 <strong>快選邊站！</strong>留在中線未選也會淘汰喔！' : '👻 觀戰練功模式：也可以跟著選邊試答！';
      setStuChoiceBtns(shown, true);
    } else if (st.phase === 'reveal') {
      const ans = st.currentQ?.answer;
      $('s-timer').textContent = ans ? '正解：⭕ 對' : '正解：❌ 錯';
      setStuChoiceBtns(shown, false); $('s-feedback').hidden = false;
      const msg = shown === null ? '⏱️ 未選邊留在中線上！' : (shown === ans ? (me.alive ? '🎉 答對過關！繼續挑戰下一題！' : '👏 觀戰試答正確！') : '💥 選錯邊淘汰！等全體復活再戰！');
      $('s-feedback').innerHTML = `<strong>${msg}</strong><div style="margin-top:0.3rem;opacity:0.85;font-size:0.85rem;">💡 ${esc(st.currentQ?.explanation || '')}</div>`;
    } else {
      setStuChoiceBtns(shown, false); $('s-feedback').hidden = false;
      $('s-timer').textContent = '🎉 本輪結算';
      const won = (st.roundWinners || []).some(w => w.token === myToken);
      $('s-feedback').innerHTML = won
        ? '🏆 <strong style="color:#fde047;">太強啦！你留到最後贏得「獎勵籌碼 +1 枚 🪙」！</strong>'
        : '⚡ 本輪結算完成！準備全體滿血復活，下一輪再戰！';
    }
  }

  function stuRaf() {
    if (stuState && stuState.phase === 'countdown' && stuState.phaseEndsAt) {
      const rem = Math.max(0, stuState.phaseEndsAt - (Date.now() + stuOffsetMs));
      $('s-timer').textContent = `⏱️ ${(rem / 1000).toFixed(1)}s`;
    }
    requestAnimationFrame(stuRaf);
  }
  requestAnimationFrame(stuRaf);
})();
