const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);

// WEBSOCKET ONLY — no polling. Polling uses separate HTTP requests which
// Render's load balancer can route to different instances, causing "room not found".
// Websocket is a single persistent connection, always hits the same instance.
const io = new Server(server, {
  transports: ['websocket'],
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  pingTimeout: 60000,
  pingInterval: 25000,
});

app.use(express.static(path.join(__dirname, 'public')));

// Health check endpoint — keeps Render free instance alive
app.get('/ping', (req, res) => res.send('pong'));

// Self-ping every 14 minutes to prevent Render free tier spindown
const RENDER_URL = process.env.RENDER_EXTERNAL_URL;
if (RENDER_URL) {
  setInterval(() => {
    const https = require('https');
    https.get(`${RENDER_URL}/ping`, () => {}).on('error', () => {});
  }, 14 * 60 * 1000);
}

// rooms[roomId] = { players, gameState, ... }
const rooms = {};

function generateRoomId() {
  return crypto.randomBytes(3).toString('hex').toUpperCase(); // e.g. "A3F9C1"
}

// ─── Deck helpers ────────────────────────────────────────────────────────────

const SUITS = ['♠', '♥', '♦', '♣'];
const VALUES = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const VALUE_MAP = { '2':2,'3':3,'4':4,'5':5,'6':6,'7':7,'8':8,'9':9,'10':10,'J':11,'Q':12,'K':13,'A':14 };

function createDeck(mode) {
  const d = [];
  for (const suit of SUITS) {
    for (const val of VALUES) {
      d.push({ suit, value: val, rank: VALUE_MAP[val], isJoker: false });
    }
  }
  if (mode === '3player') {
    d.push({ suit: '🃏', value: 'JKR', rank: 100, isJoker: true });
    d.push({ suit: '🃏', value: 'JKR', rank: 100, isJoker: true });
  }
  return d;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function dealCards(mode, players) {
  const deck = shuffle(createDeck(mode));
  const hands = {};
  if (mode === '4player') {
    // 52 cards / 4 = 13 each
    players.forEach((p, i) => {
      hands[p.id] = deck.slice(i * 13, (i + 1) * 13);
    });
  } else {
    // 54 cards / 3 = 18 each
    players.forEach((p, i) => {
      hands[p.id] = deck.slice(i * 18, (i + 1) * 18);
    });
  }
  return hands;
}

// Sort a hand: group by suit, jokers last, within suit high→low
function sortHand(hand) {
  return hand.slice().sort((a, b) => {
    if (a.isJoker && b.isJoker) return 0;
    if (a.isJoker) return 1;
    if (b.isJoker) return -1;
    if (a.suit === b.suit) return b.rank - a.rank;
    return SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit);
  });
}

// ─── Game logic ──────────────────────────────────────────────────────────────

/**
 * Determine if a card play is legal given current trick state.
 *
 * Rules (4-player): must follow leadSuit; if can't, must play spade; else anything.
 * Rules (3-player):
 *   - Joker can be played when the player has no cards of the leadSuit AND no spades,
 *     OR when their entire hand has no non-joker cards of the leadSuit.
 *     Actually: a joker can be played any time the player cannot follow suit.
 *   - If a joker was played as the FIRST card of the trick, any card is legal.
 *   - After a joker, the next non-joker card becomes the effective leadSuit.
 *   - If ALL played cards so far are jokers, any card is legal.
 */
function isLegalPlay(card, hand, trick, mode, suitsBroken, firstTrickOfRound) {
  const effectiveLead = getEffectiveLead(trick, mode);
  const isLeading = trick.length === 0;

  // ── First-card-of-round restriction ──────────────────────────────────────
  // The very first lead of a round cannot be spade or joker,
  // UNLESS the player's entire hand is spades/jokers (forced).
  if (isLeading && firstTrickOfRound) {
    const hasSomethingElse = hand.some(c => !c.isJoker && c.suit !== '♠');
    if (hasSomethingElse) {
      if (card.suit === '♠' || card.isJoker) return false;
    }
    // If hand is all spades/jokers, anything is legal (forced)
    return true;
  }

  // ── Joker rules (3-player only) ───────────────────────────────────────────
  if (card.isJoker) {
    if (mode === '3player') {
      if (!effectiveLead) return true; // leading with joker is fine after first trick
      const hasLead = hand.some(c => !c.isJoker && c.suit === effectiveLead);
      return !hasLead;
    }
    return false; // no jokers in 4-player
  }

  // ── Normal lead ───────────────────────────────────────────────────────────
  if (!effectiveLead) {
    // Leading a spade: only allowed if spades have been broken
    if (card.suit === '♠') {
      const hasSomethingElse = hand.some(c => !c.isJoker && c.suit !== '♠');
      return !hasSomethingElse || suitsBroken['♠'];
    }
    return true;
  }

  // ── Following suit ────────────────────────────────────────────────────────
  const hasLead = hand.some(c => !c.isJoker && c.suit === effectiveLead);
  if (hasLead) return card.suit === effectiveLead;

  if (mode === '4player') {
    const hasSpade = hand.some(c => c.suit === '♠');
    if (hasSpade) return card.suit === '♠';
    return true;
  }

  // 3-player: no lead suit → anything is legal (joker handled above)
  return true;
}

/**
 * Find the effective leading suit of a trick.
 * In 3-player, jokers don't count as a suit — the effective lead is
 * the suit of the FIRST non-joker card played.
 */
function getEffectiveLead(trick, mode) {
  if (trick.length === 0) return null;
  if (mode === '4player') return trick[0].card.suit;
  for (const entry of trick) {
    if (!entry.card.isJoker) return entry.card.suit;
  }
  return null; // all jokers so far
}

/**
 * Determine the winner of a completed trick.
 *
 * 4-player: standard — highest trump (♠) wins; if no trump, highest of lead suit.
 *
 * 3-player joker rules:
 *   - If ALL cards are jokers → first joker player wins (the one who led).
 *     Actually per spec: if 1st and 2nd played jokers and 3rd played any card → 3rd player wins.
 *     More precisely: the LAST non-joker card in a trick containing jokers wins.
 *     But if ALL are jokers, the trick goes to... let's use: whoever played last joker gets it
 *     (the leader). Actually re-reading:
 *       "if 1st & 2nd played jokers and 3rd played any card → 3rd gets the set"
 *       So: the LAST player who played a non-joker (or the last joker player if all jokers) wins.
 *     Cleaner rule I'll implement:
 *       1. Find all non-joker plays in the trick.
 *       2. If there are any non-jokers, the effective lead is the suit of the FIRST non-joker.
 *          Winner = highest trump (♠) if any spade non-joker; else highest of effective lead suit.
 *          But jokers beat everything. Wait — let's re-read the spec again.
 *
 *     From spec:
 *       "joker played → next player can play joker OR any card as they want"
 *       "that card will be the leading card"
 *       "if 1st two played jokers and 3rd played any card → 3rd player gets the set"
 *     So: Jokers do NOT win tricks. When a joker is played it passes initiative.
 *     The first non-joker card in the trick becomes the lead. The trick winner is
 *     determined by normal call bridge rules applied to the non-joker cards.
 *     If ALL played jokers → still need a winner; we'll give it to the last player
 *     (the one with no non-joker to play — or by rule: the trick is void and replayed,
 *     but to keep it simple: last joker player wins if all jokers).
 */
function determineTrickWinner(trick, mode) {
  if (mode === '4player') {
    const lead = trick[0].card.suit;
    const trumpSuit = '♠';
    let winner = trick[0];
    for (let i = 1; i < trick.length; i++) {
      const challenger = trick[i].card;
      const current = winner.card;
      if (challenger.suit === trumpSuit && current.suit !== trumpSuit) {
        winner = trick[i];
      } else if (challenger.suit === trumpSuit && current.suit === trumpSuit) {
        if (challenger.rank > current.rank) winner = trick[i];
      } else if (challenger.suit === lead && current.suit !== trumpSuit) {
        if (challenger.rank > current.rank) winner = trick[i];
      }
    }
    return winner.playerId;
  }

  // 3-player
  const nonJokerPlays = trick.filter(e => !e.card.isJoker);
  if (nonJokerPlays.length === 0) {
    // All jokers — last player in trick order wins
    return trick[trick.length - 1].playerId;
  }

  const effectiveLead = nonJokerPlays[0].card.suit;
  const trumpSuit = '♠';

  let winner = nonJokerPlays[0];
  for (let i = 1; i < nonJokerPlays.length; i++) {
    const challenger = nonJokerPlays[i].card;
    const current = winner.card;
    if (challenger.suit === trumpSuit && current.suit !== trumpSuit) {
      winner = nonJokerPlays[i];
    } else if (challenger.suit === trumpSuit && current.suit === trumpSuit) {
      if (challenger.rank > current.rank) winner = nonJokerPlays[i];
    } else if (challenger.suit === effectiveLead && current.suit !== trumpSuit) {
      if (challenger.rank > current.rank) winner = nonJokerPlays[i];
    }
  }
  return winner.playerId;
}

// Scoring rules:
// - Exact call: call × 10
// - 1 extra trick: call × 10 + 1
// - 2+ extra tricks: -(call × 10)
// - Short (fewer than called): -(call × 10)
function computeScore(call, tricks) {
  const extra = tricks - call;
  if (extra === 0) return call * 10;
  if (extra === 1) return call * 10 + 1;
  if (extra >= 2) return -(call * 10);
  // short
  return -(call * 10);
}

// ─── Room management ─────────────────────────────────────────────────────────

function createRoom(mode, hostId, hostName) {
  const roomId = generateRoomId();
  rooms[roomId] = {
    id: roomId,
    mode, // '3player' | '4player'
    hostId,
    phase: 'lobby', // lobby → dealing → bidding → playing → round_end → game_end
    players: [{ id: hostId, name: hostName, seat: 0 }],
    maxPlayers: mode === '4player' ? 4 : 3,
    hands: {},
    calls: {},
    tricks: {},
    trickCount: {},
    scores: {},
    currentTrick: [],
    round: 1,
    winScore: 500,        // game ends when any player reaches this
    currentPlayerIndex: 0,
    leadPlayerIndex: 0,
    suitsBroken: { '♠': false, '♥': false, '♦': false, '♣': false },
    spadesOpened: false,  // spades can't lead until opened
    firstTrickOfRound: true, // first lead of a round: no spade/joker
    biddingOrder: [],
    biddingIndex: 0,
  };
  return roomId;
}

function getRoomSafe(roomId) {
  return rooms[roomId] || null;
}

function getOrderedPlayers(room) {
  return room.players.slice().sort((a, b) => a.seat - b.seat);
}

function broadcastRoomState(roomId) {
  const room = getRoomSafe(roomId);
  if (!room) return;
  const ordered = getOrderedPlayers(room);

  // Send each player their own private state
  ordered.forEach(p => {
    const socket = io.sockets.sockets.get(p.id);
    if (!socket) return;

    const myHand = room.hands[p.id] ? sortHand(room.hands[p.id]) : [];
    const otherHands = {};
    ordered.forEach(op => {
      if (op.id !== p.id) otherHands[op.id] = room.hands[op.id] ? room.hands[op.id].length : 0;
    });

    socket.emit('gameState', {
      roomId: room.id,
      mode: room.mode,
      phase: room.phase,
      round: room.round,
      winScore: room.winScore,
      players: ordered,
      myId: p.id,
      myHand,
      otherHands,
      calls: room.calls,
      trickCount: room.trickCount,
      scores: room.scores,
      currentTrick: room.currentTrick,
      currentPlayerId: ordered[room.currentPlayerIndex]?.id,
      leadPlayerId: ordered[room.leadPlayerIndex]?.id,
      biddingPlayerId: room.phase === 'bidding' ? room.biddingOrder[room.biddingIndex] : null,
      maxCall: room.mode === '3player' ? 18 : 13,
      spadesOpened: room.spadesOpened,
      firstTrickOfRound: room.firstTrickOfRound,
    });
  });
}

function startRound(roomId) {
  const room = getRoomSafe(roomId);
  if (!room) return;
  const ordered = getOrderedPlayers(room);

  // Deal cards first, show them to players before bidding starts
  room.phase = 'dealing';
  room.hands = dealCards(room.mode, ordered);
  room.calls = {};
  room.trickCount = {};
  room.currentTrick = [];
  room.spadesOpened = false;
  room.firstTrickOfRound = true;
  ordered.forEach(p => { room.trickCount[p.id] = 0; });
  room.biddingOrder = ordered.map(p => p.id);
  room.biddingIndex = 0;
  room.bidsReceived = {};

  broadcastRoomState(roomId);

  // After 3 seconds of seeing cards, move to bidding phase
  setTimeout(() => {
    room.phase = 'bidding';
    broadcastRoomState(roomId);
  }, 3000);
}

function advanceBidding(roomId) {
  const room = getRoomSafe(roomId);
  if (!room) return;

  const ordered = getOrderedPlayers(room);

  // Check if ALL players have bid
  const allBid = ordered.every(p => room.calls[p.id] !== undefined);
  if (!allBid) {
    // Still waiting for others — just broadcast updated state
    broadcastRoomState(roomId);
    return;
  }

  // All bids in — find who goes first
  // Player with highest bid goes first; ties broken randomly
  let maxBid = -1;
  ordered.forEach(p => {
    if ((room.calls[p.id] ?? 0) > maxBid) maxBid = room.calls[p.id];
  });

  const topBidders = ordered.filter(p => room.calls[p.id] === maxBid);
  const firstPlayer = topBidders[Math.floor(Math.random() * topBidders.length)];
  const firstIndex = ordered.findIndex(p => p.id === firstPlayer.id);

  room.phase = 'playing';
  room.currentPlayerIndex = firstIndex;
  room.leadPlayerIndex = firstIndex;
  room.currentTrick = [];
  room.firstTrickOfRound = true;
  room.suitsBroken = { '♠': false, '♥': false, '♦': false, '♣': false };

  broadcastRoomState(roomId);
}

function handleCardPlay(roomId, playerId, card) {
  const room = getRoomSafe(roomId);
  if (!room || room.phase !== 'playing') return { error: 'Not in playing phase' };

  const ordered = getOrderedPlayers(room);
  const currentPlayer = ordered[room.currentPlayerIndex];
  if (!currentPlayer || currentPlayer.id !== playerId) return { error: 'Not your turn' };

  const hand = room.hands[playerId];
  // Find card in hand
  const cardIndex = hand.findIndex(c =>
    c.isJoker === card.isJoker && c.suit === card.suit && c.value === card.value
  );
  if (cardIndex === -1) return { error: 'Card not in hand' };

  // Legality check
  if (!isLegalPlay(card, hand, room.currentTrick, room.mode, room.suitsBroken, room.firstTrickOfRound)) {
    return { error: 'Illegal play' };
  }

  // Remove from hand
  hand.splice(cardIndex, 1);

  // Track spades being broken (when someone plays spade not as lead suit)
  if (!card.isJoker && card.suit === '♠') {
    room.spadesOpened = true;
    room.suitsBroken['♠'] = true;
  } else if (!card.isJoker) {
    room.suitsBroken[card.suit] = true;
  }

  // First card played in a trick clears the firstTrickOfRound flag
  if (room.currentTrick.length === 0) {
    room.firstTrickOfRound = false;
  }

  // Add to trick
  room.currentTrick.push({ playerId, card });

  // Advance turn
  const nextIndex = (room.currentPlayerIndex + 1) % ordered.length;
  room.currentPlayerIndex = nextIndex;

  // Check if trick is complete
  if (room.currentTrick.length === ordered.length) {
    // Resolve trick after a short delay (broadcast happens immediately for animation)
    setTimeout(() => resolveTrick(roomId), 1500);
  }

  broadcastRoomState(roomId);
  return { ok: true };
}

function resolveTrick(roomId) {
  const room = getRoomSafe(roomId);
  if (!room) return;

  const ordered = getOrderedPlayers(room);
  const winnerId = determineTrickWinner(room.currentTrick, room.mode);
  room.trickCount[winnerId] = (room.trickCount[winnerId] || 0) + 1;

  // Broadcast trick result before clearing
  io.to(roomId).emit('trickResult', {
    trick: room.currentTrick,
    winnerId,
    winnerName: ordered.find(p => p.id === winnerId)?.name,
  });

  room.currentTrick = [];

  // Find winner's index to lead next trick
  const winnerIndex = ordered.findIndex(p => p.id === winnerId);
  room.currentPlayerIndex = winnerIndex;
  room.leadPlayerIndex = winnerIndex;

  // Check if round is over
  const totalCards = room.mode === '3player' ? 18 : 13;
  const totalTricksPlayed = Object.values(room.trickCount).reduce((s, v) => s + v, 0);

  if (totalTricksPlayed >= totalCards) {
    endRound(roomId);
  } else {
    setTimeout(() => broadcastRoomState(roomId), 500);
  }
}

function endRound(roomId) {
  const room = getRoomSafe(roomId);
  if (!room) return;

  const ordered = getOrderedPlayers(room);
  if (!room.scores) room.scores = {};
  ordered.forEach(p => {
    const sc = computeScore(room.calls[p.id] || 0, room.trickCount[p.id] || 0);
    room.scores[p.id] = (room.scores[p.id] || 0) + sc;
  });

  room.phase = 'round_end';
  broadcastRoomState(roomId);

  // Check if any player has reached 500 — game over
  const gameOver = ordered.some(p => (room.scores[p.id] || 0) >= room.winScore);

  setTimeout(() => {
    if (gameOver) {
      room.phase = 'game_end';
      broadcastRoomState(roomId);
    } else {
      room.round++;
      startRound(roomId);
    }
  }, 5000);
}

// ─── Socket.IO events ─────────────────────────────────────────────────────────

io.on('connection', (socket) => {
  console.log('connected:', socket.id);

  socket.on('createRoom', ({ mode, name }) => {
    const roomId = createRoom(mode, socket.id, name || 'Player');
    console.log(`createRoom: roomId=${roomId}, mode=${mode}, name=${name}`);
    socket.join(roomId);
    socket.emit('roomCreated', { roomId });
    broadcastRoomState(roomId);
  });

  socket.on('joinRoom', ({ roomId, name }) => {
    console.log(`joinRoom attempt: roomId=${roomId}, name=${name}, existing rooms=${Object.keys(rooms).join(',')}`);
    const room = getRoomSafe(roomId);
    if (!room) return socket.emit('joinError', 'Room not found');
    if (room.players.length >= room.maxPlayers) return socket.emit('joinError', 'Room is full');
    if (room.phase !== 'lobby') return socket.emit('joinError', 'Game already started');

    const seat = room.players.length;
    room.players.push({ id: socket.id, name: name || 'Player', seat });
    socket.join(roomId);

    io.to(roomId).emit('playerJoined', { name: name || 'Player', playerCount: room.players.length, maxPlayers: room.maxPlayers });
    broadcastRoomState(roomId);

    // Auto-start when room is full
    if (room.players.length === room.maxPlayers) {
      setTimeout(() => startRound(roomId), 1500);
    }
  });

  socket.on('placeBid', ({ roomId, bid }) => {
    const room = getRoomSafe(roomId);
    if (!room || room.phase !== 'bidding') return;

    // Check this player is in the room and hasn't bid yet
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    if (room.calls[socket.id] !== undefined) return; // already bid

    const max = room.mode === '3player' ? 18 : 13;
    if (bid < 0 || bid > max) return;

    room.calls[socket.id] = bid;
    advanceBidding(roomId);
  });

  socket.on('playCard', ({ roomId, card }) => {
    const result = handleCardPlay(roomId, socket.id, card);
    if (result.error) socket.emit('playError', result.error);
  });

  socket.on('disconnect', () => {
    // Notify rooms this player was in
    for (const roomId of Object.keys(rooms)) {
      const room = rooms[roomId];
      const pIndex = room.players.findIndex(p => p.id === socket.id);
      if (pIndex !== -1) {
        const pName = room.players[pIndex].name;
        room.players.splice(pIndex, 1);
        io.to(roomId).emit('playerLeft', { name: pName });
        if (room.players.length === 0) delete rooms[roomId];
        break;
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
// WEB_CONCURRENCY must be 1 — multiple processes each have separate memory,
// so rooms created by one process are invisible to another.
if (process.env.WEB_CONCURRENCY && parseInt(process.env.WEB_CONCURRENCY) > 1) {
  console.warn('WARNING: WEB_CONCURRENCY > 1 will break room sharing. Set it to 1 in Render environment variables.');
}
server.listen(PORT, '0.0.0.0', () => {
  const { networkInterfaces } = require('os');
  const nets = networkInterfaces();
  let localIP = 'localhost';
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        localIP = net.address;
        break;
      }
    }
  }
  console.log(`\n✅ Call Bridge server running!`);
  console.log(`   Local:   http://localhost:${PORT}`);
  console.log(`   Network: http://${localIP}:${PORT}`);
  console.log(`\n👥 Share the Network link with friends on the same WiFi.`);
  console.log(`   For internet play, use: npx localtunnel --port ${PORT}\n`);
});
