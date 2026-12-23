// ==================== SOCKET SETUP ====================
// WEBSOCKET ONLY — must match server. Polling does separate HTTP requests
// which Render routes to random instances, causing "room not found".
const socket = io({
  transports: ['websocket']
});

// Keep-alive ping every 25 seconds so Render free tier doesn't spin down mid-game
setInterval(() => {
  fetch('/ping').catch(() => {});
}, 25000);

// ==================== STATE ====================
let myId = null;
let myName = '';
let currentRoomId = null;
let selectedMode = '4player';
let gameState = null;

// ==================== SCREEN MANAGEMENT ====================

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

// ==================== HOME MENU ====================

function showHomeMenu() {
  document.getElementById('home-menu').classList.remove('hidden');
  document.getElementById('create-menu').classList.add('hidden');
  document.getElementById('join-menu').classList.add('hidden');
}

function showCreateMenu() {
  document.getElementById('home-menu').classList.add('hidden');
  document.getElementById('create-menu').classList.remove('hidden');
}

function showJoinMenu() {
  document.getElementById('home-menu').classList.add('hidden');
  document.getElementById('join-menu').classList.remove('hidden');
}

function showHowToPlay() {
  showScreen('screen-howto');
}

function selectMode(mode) {
  selectedMode = mode;
  document.getElementById('btn-4p').classList.toggle('active', mode === '4player');
  document.getElementById('btn-3p').classList.toggle('active', mode === '3player');
}

// Pre-fill join code from URL param
(function checkUrlCode() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('room');
  if (code) {
    document.getElementById('join-code').value = code.toUpperCase();
    showJoinMenu();
  }
})();

// ==================== ROOM CREATION / JOINING ====================

function createRoom() {
  const name = document.getElementById('create-name').value.trim() || 'Player';
  myName = name;
  socket.emit('createRoom', { mode: selectedMode, name });
}

function joinRoom() {
  const name = document.getElementById('join-name').value.trim() || 'Player';
  const code = document.getElementById('join-code').value.trim().toUpperCase();
  if (!code) return alert('Please enter a room code.');
  myName = name;
  socket.emit('joinRoom', { roomId: code, name });
}

function leaveGame() {
  if (confirm('Leave the game?')) {
    socket.disconnect();
    window.location.reload();
  }
}

function copyLink() {
  const link = document.getElementById('room-link-display').href;
  navigator.clipboard.writeText(link).then(() => {
    showToast('Link copied! Send it to your friends 🎉');
  }).catch(() => {
    prompt('Copy this link and send to your friends:', link);
  });
}

// ==================== SOCKET EVENTS ====================

socket.on('connect', () => {
  myId = socket.id;
});

socket.on('roomCreated', ({ roomId }) => {
  currentRoomId = roomId;
  document.getElementById('room-code-display').innerText = roomId;
  const link = `${window.location.origin}/?room=${roomId}`;
  const linkEl = document.getElementById('room-link-display');
  linkEl.innerText = link;
  linkEl.href = link;
  showScreen('screen-waiting');
});

socket.on('joinError', (msg) => {
  alert('Could not join: ' + msg);
});

socket.on('playerJoined', ({ name, playerCount, maxPlayers }) => {
  showToast(`${name} joined! (${playerCount}/${maxPlayers})`);
});

socket.on('playerLeft', ({ name }) => {
  showToast(`${name} left the game.`, 3000);
});

socket.on('trickResult', ({ trick, winnerId, winnerName }) => {
  showToast(`${winnerName} wins the trick! 🃏`, 2000);
});

socket.on('gameState', (state) => {
  gameState = state;
  myId = state.myId;

  if (state.phase === 'lobby') {
    renderWaitingRoom(state);
    if (document.getElementById('screen-game').classList.contains('active') ||
        document.getElementById('screen-bidding').classList.contains('active')) {
      // already in game, do nothing
    } else {
      showScreen('screen-waiting');
    }
    return;
  }

  // Show cards to player before bidding opens
  if (state.phase === 'dealing') {
    renderDealingScreen(state);
    showScreen('screen-bidding');
    return;
  }

  if (state.phase === 'bidding') {
    renderBiddingScreen(state);
    showScreen('screen-bidding');
    return;
  }

  if (state.phase === 'playing') {
    renderGameScreen(state);
    showScreen('screen-game');
    return;
  }

  if (state.phase === 'round_end') {
    renderRoundEnd(state);
    showScreen('screen-round-end');
    return;
  }

  if (state.phase === 'game_end') {
    renderGameEnd(state);
    showScreen('screen-game-end');
    return;
  }
});

// ==================== WAITING ROOM RENDER ====================

function renderWaitingRoom(state) {
  const list = document.getElementById('waiting-players');
  list.innerHTML = '';

  const max = state.mode === '4player' ? 4 : 3;
  for (let i = 0; i < max; i++) {
    const p = state.players[i];
    const div = document.createElement('div');
    div.className = 'player-entry' + (p ? '' : ' empty');
    div.innerHTML = `
      <div class="seat-num">${i + 1}</div>
      <span>${p ? p.name + (p.id === myId ? ' (You)' : '') : '— waiting —'}</span>
    `;
    list.appendChild(div);
  }

  document.getElementById('waiting-hint').innerText =
    `Game starts when all ${max} players have joined.`;

  // Also keep room code updated (for people coming from the join flow)
  if (state.roomId) {
    currentRoomId = state.roomId;
    document.getElementById('room-code-display').innerText = state.roomId;
    const link = `${window.location.origin}/?room=${state.roomId}`;
    const linkEl = document.getElementById('room-link-display');
    linkEl.innerText = link;
    linkEl.href = link;
    document.getElementById('hdr-room').innerText = state.roomId;
  }
}

// ==================== DEALING SCREEN (see cards before bidding) ====================

function renderDealingScreen(state) {
  document.getElementById('bid-title').innerText = '🃏 Your Cards';
  document.getElementById('bid-subtitle').innerText = 'Bidding opens in 3 seconds — study your hand!';

  const container = document.getElementById('bid-buttons');
  container.innerHTML = '';

  // Show the player their hand as actual cards
  const handDiv = document.createElement('div');
  handDiv.style.cssText = 'display:flex; flex-wrap:wrap; justify-content:center; gap:4px; margin-top:12px;';
  state.myHand.forEach(card => {
    handDiv.innerHTML += buildCardHTML(card, true); // disabled (not clickable yet)
  });
  container.appendChild(handDiv);

  document.getElementById('bid-waiting-msg').style.display = 'none';
}

// ==================== BIDDING SCREEN RENDER ====================

function renderBiddingScreen(state) {
  const alreadyBid = state.calls[myId] !== undefined;
  const totalPlayers = state.players.length;
  const bidsIn = state.players.filter(p => state.calls[p.id] !== undefined).length;

  if (alreadyBid) {
    // Waiting for others
    document.getElementById('bid-title').innerText = 'Waiting for others…';
    document.getElementById('bid-subtitle').innerText = `${bidsIn} / ${totalPlayers} players have bid`;
    const container = document.getElementById('bid-buttons');
    container.innerHTML = `<p style="color:#52b788; grid-column:1/-1; font-size:1.1rem;">You called: <strong>${state.calls[myId]}</strong></p>`;

    // Show who has bid (without revealing their number)
    state.players.forEach(p => {
      if (p.id !== myId && state.calls[p.id] !== undefined) {
        const info = document.createElement('div');
        info.style.cssText = 'color:#74c69d; margin:4px 0; font-size:0.9rem; grid-column:1/-1;';
        info.innerText = `✅ ${p.name} has placed their bid`;
        container.appendChild(info);
      }
    });

    document.getElementById('bid-waiting-msg').style.display = 'none';
    return;
  }

  // My turn to bid — show cards + bid buttons together
  document.getElementById('bid-title').innerText = 'Place Your Call';
  document.getElementById('bid-subtitle').innerText = `See your cards and pick how many tricks you'll win (0–${state.maxCall})`;
  document.getElementById('bid-waiting-msg').style.display = 'none';

  const container = document.getElementById('bid-buttons');
  container.innerHTML = '';

  // Show hand above bid buttons
  const handDiv = document.createElement('div');
  handDiv.style.cssText = 'display:flex; flex-wrap:wrap; justify-content:center; gap:4px; margin-bottom:14px; grid-column:1/-1;';
  state.myHand.forEach(card => {
    handDiv.innerHTML += buildCardHTML(card, true);
  });
  container.appendChild(handDiv);

  // Bid number buttons
  for (let i = 0; i <= state.maxCall; i++) {
    const btn = document.createElement('button');
    btn.className = 'bid-btn';
    btn.innerText = i;
    btn.onclick = () => placeBid(i);
    container.appendChild(btn);
  }
}

function placeBid(value) {
  socket.emit('placeBid', { roomId: currentRoomId, bid: value });
}

// ==================== GAME SCREEN RENDER ====================

function renderGameScreen(state) {
  const me = state.players.find(p => p.id === myId);
  const opponents = state.players.filter(p => p.id !== myId);
  const isMyTurn = state.currentPlayerId === myId;

  // Header
  document.getElementById('hdr-round').innerText = `${state.round}`;
  if (document.getElementById('hdr-winscore')) {
    document.getElementById('hdr-winscore').innerText = state.winScore || 500;
  }
  document.getElementById('hdr-room').innerText = state.roomId || currentRoomId || '—';

  const effectiveLead = getEffectiveLead(state.currentTrick, state.mode);
  document.getElementById('hdr-lead').innerText = effectiveLead || '—';

  const turnPlayer = state.players.find(p => p.id === state.currentPlayerId);
  document.getElementById('hdr-turn').innerText =
    state.currentPlayerId === myId ? 'Your Turn' : (turnPlayer?.name ?? '—');

  // My info
  const myTrickCount = state.trickCount[myId] ?? 0;
  const myCall = state.calls[myId] ?? '?';
  const myScore = state.scores[myId] ?? 0;
  document.getElementById('my-info').innerHTML = `
    <span class="my-name">${me?.name ?? 'You'}</span>
    <span class="my-stats"> — Call: ${myCall} | Tricks: ${myTrickCount} | Score: ${myScore}</span>
  `;

  // Opponents row
  const oppRow = document.getElementById('opponents-row');
  oppRow.innerHTML = '';
  opponents.forEach(op => {
    const isActive = op.id === state.currentPlayerId;
    const cardCount = state.otherHands[op.id] ?? 0;
    const div = document.createElement('div');
    div.className = 'opponent-box' + (isActive ? ' active-turn' : '');
    const backsHtml = Array.from({ length: Math.min(cardCount, 10) }, () =>
      `<div class="card-back"></div>`).join('');
    div.innerHTML = `
      <div class="opponent-name">${op.name}${isActive ? ' ⟵' : ''}</div>
      <div class="opponent-stats">Call: ${state.calls[op.id] ?? '?'} | Tricks: ${state.trickCount[op.id] ?? 0} | Score: ${state.scores[op.id] ?? 0}</div>
      <div class="card-back-row">${backsHtml}</div>
    `;
    oppRow.appendChild(div);
  });

  // Trick area
  renderTrickArea(state);

  // My hand
  renderMyHand(state, isMyTurn);

  // Overlay message
  if (!isMyTurn) {
    document.getElementById('message-overlay').innerText =
      `${turnPlayer?.name ?? '?'}'s turn…`;
  } else {
    document.getElementById('message-overlay').innerText = 'Your turn — play a card!';
  }
}

function renderTrickArea(state) {
  const area = document.getElementById('trick-cards');
  area.innerHTML = '';

  state.currentTrick.forEach(entry => {
    const player = state.players.find(p => p.id === entry.playerId);
    const wrapper = document.createElement('div');
    wrapper.className = 'played-card-wrapper';
    wrapper.innerHTML = `
      <div class="played-card-label">${player?.name ?? '?'}</div>
      ${buildCardHTML(entry.card, false)}
    `;
    area.appendChild(wrapper);
  });
}

function renderMyHand(state, isMyTurn) {
  const container = document.getElementById('hand-south');
  container.innerHTML = '';

  state.myHand.forEach((card) => {
    const legal = isMyTurn && isLegalOnClient(card, state.myHand, state.currentTrick, state.mode, state.suitsBroken, state.firstTrickOfRound);
    const el = document.createElement('div');
    el.innerHTML = buildCardHTML(card, !isMyTurn || !legal);
    const cardEl = el.firstChild;
    if (isMyTurn && legal) {
      cardEl.addEventListener('click', () => playCard(card));
    }
    container.appendChild(cardEl);
  });
}

function buildCardHTML(card, disabled) {
  if (card.isJoker) {
    return `<div class="card joker${disabled ? ' disabled' : ''}">
      <div>🃏</div>
      <div class="card-suit">JKR</div>
      <div class="card-bottom">🃏</div>
    </div>`;
  }
  const isRed = card.suit === '♥' || card.suit === '♦';
  return `<div class="card ${isRed ? 'red' : 'black'}${disabled ? ' disabled' : ''}">
    <div>${card.value}</div>
    <div class="card-suit">${card.suit}</div>
    <div class="card-bottom">${card.value}</div>
  </div>`;
}

// ==================== CLIENT-SIDE LEGALITY CHECK ====================
// Mirrors server logic for immediate UI feedback (highlight/grey)

function getEffectiveLead(trick, mode) {
  if (!trick || trick.length === 0) return null;
  if (mode === '4player') return trick[0].card.suit;
  for (const entry of trick) {
    if (!entry.card.isJoker) return entry.card.suit;
  }
  return null;
}

function isLegalOnClient(card, hand, trick, mode, suitsBroken, firstTrickOfRound) {
  const effectiveLead = getEffectiveLead(trick, mode);
  const isLeading = trick.length === 0;

  // First lead of a round: no spade or joker (unless hand forces it)
  if (isLeading && firstTrickOfRound) {
    const hasSomethingElse = hand.some(c => !c.isJoker && c.suit !== '♠');
    if (hasSomethingElse) {
      if (card.suit === '♠' || card.isJoker) return false;
    }
    return true;
  }

  if (card.isJoker) {
    if (mode !== '3player') return false;
    if (!effectiveLead) return true;
    const hasLead = hand.some(c => !c.isJoker && c.suit === effectiveLead);
    return !hasLead;
  }

  if (!effectiveLead) {
    // Leading spade only if spades broken
    if (card.suit === '♠') {
      const hasSomethingElse = hand.some(c => !c.isJoker && c.suit !== '♠');
      return !hasSomethingElse || (suitsBroken && suitsBroken['♠']);
    }
    return true;
  }

  const hasLead = hand.some(c => !c.isJoker && c.suit === effectiveLead);
  if (hasLead) return card.suit === effectiveLead;

  if (mode === '4player') {
    const hasSpade = hand.some(c => c.suit === '♠');
    if (hasSpade) return card.suit === '♠';
    return true;
  }

  return true;
}

// ==================== PLAY CARD ====================

function playCard(card) {
  socket.emit('playCard', { roomId: currentRoomId || gameState?.roomId, card });
}

// ==================== ROUND END RENDER ====================

function renderRoundEnd(state) {
  document.getElementById('round-end-title').innerText = `Round ${state.round} Complete`;

  const scores = document.getElementById('round-scores');
  scores.innerHTML = '';

  const table = document.createElement('table');
  table.className = 'score-table';
  table.innerHTML = `<tr><th>Player</th><th>Call</th><th>Tricks</th><th>Round Pts</th><th>Total</th><th>To 500</th></tr>`;

  state.players.forEach(p => {
    const call = state.calls[p.id] ?? 0;
    const tricks = state.trickCount[p.id] ?? 0;
    const roundPts = computeScoreClient(call, tricks);
    const total = state.scores[p.id] ?? 0;
    const remaining = Math.max(0, (state.winScore || 500) - total);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${p.name}${p.id === myId ? ' (You)' : ''}</td>
      <td>${call}</td>
      <td>${tricks}</td>
      <td style="color:${roundPts >= 0 ? '#52b788' : '#e76f51'}">${roundPts >= 0 ? '+' : ''}${roundPts}</td>
      <td><strong>${total}</strong></td>
      <td style="color:#b7e4c7">${remaining}</td>
    `;
    table.appendChild(tr);
  });

  scores.appendChild(table);
}

function computeScoreClient(call, tricks) {
  const extra = tricks - call;
  if (extra === 0) return call * 10;
  if (extra === 1) return call * 10 + 1;
  if (extra >= 2) return -(call * 10);
  return -(call * 10); // short
}

// ==================== GAME END RENDER ====================

function renderGameEnd(state) {
  const scores = document.getElementById('final-scores');
  scores.innerHTML = '';

  // Sort by score descending
  const sorted = state.players.slice().sort((a, b) =>
    (state.scores[b.id] ?? 0) - (state.scores[a.id] ?? 0)
  );

  const winner = sorted[0];
  document.getElementById('game-end-title').innerText =
    winner.id === myId ? '🏆 You Win!' : `🏆 ${winner.name} Wins!`;

  const table = document.createElement('table');
  table.className = 'score-table';
  table.innerHTML = `<tr><th>Rank</th><th>Player</th><th>Total Score</th></tr>`;

  sorted.forEach((p, i) => {
    const tr = document.createElement('tr');
    if (i === 0) tr.classList.add('winner-row');
    tr.innerHTML = `
      <td>${i + 1}</td>
      <td>${p.name}${p.id === myId ? ' (You)' : ''}</td>
      <td>${state.scores[p.id] ?? 0}</td>
    `;
    table.appendChild(tr);
  });

  scores.appendChild(table);
}

// ==================== TOAST ====================

function showToast(msg, duration = 2500) {
  const toast = document.getElementById('trick-toast');
  toast.innerText = msg;
  toast.classList.remove('hidden');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.add('hidden'), duration);
}
