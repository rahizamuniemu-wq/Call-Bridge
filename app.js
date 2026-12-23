// --- Game & Navigation Variables ---
let selectedMode = ''; // 'bot' or 'friends'
let selectedDifficulty = ''; // 'easy', 'medium', 'hard'

const SUITS = ['♠', '♥', '♦', '♣'];
const VALUES = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const VALUE_MAP = {
  '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8,
  '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14
};

let deck = [];
let hands = { north: [], west: [], east: [], south: [] };
let calls = { north: 0, west: 0, east: 0, south: 0 };
let currentTrick = [];
let leadSuit = null;

// ==================== DASHBOARD NAVIGATION ====================

function showDifficultyScreen(mode) {
  selectedMode = mode;
  document.getElementById('main-menu').classList.add('hidden');
  document.getElementById('difficulty-menu').classList.remove('hidden');
  
  const title = document.getElementById('selected-mode-title');
  title.innerText = mode === 'friends' ? 'Play with Friends' : 'Play with Bot';
}

function showMainMenu() {
  document.getElementById('difficulty-menu').classList.add('hidden');
  document.getElementById('main-menu').classList.remove('hidden');
}

function openSettings() {
  alert("Settings: Sound, Card Theme, and Table background options can be configured here!");
}

function openMenuInfo() {
  alert("Call Bridge Rules:\n- 52 card deck, 13 cards per player.\n- Spades (♠) are permanent trumps.\n- Must follow suit or play Spade.\n- Maximum 1 extra trick allowed!");
}

function returnToDashboard() {
  if (confirm("Are you sure you want to quit to main menu?")) {
    document.getElementById('game-screen').classList.remove('active');
    document.getElementById('dashboard-screen').classList.add('active');
    showMainMenu();
  }
}

// ==================== GAME LAUNCH ====================

function startGame(difficulty) {
  selectedDifficulty = difficulty;
  
  // Update Labels
  const modeText = `${selectedMode === 'friends' ? 'Friends' : 'Bot'} (${difficulty.toUpperCase()})`;
  document.getElementById('game-mode-display').innerText = modeText;
  
  if (selectedMode === 'friends') {
    document.getElementById('name-north').innerText = 'Friend 1 (North)';
    document.getElementById('name-west').innerText = 'Friend 2 (West)';
    document.getElementById('name-east').innerText = 'Friend 3 (East)';
  } else {
    document.getElementById('name-north').innerText = `North (Bot - ${difficulty})`;
    document.getElementById('name-west').innerText = `West (Bot - ${difficulty})`;
    document.getElementById('name-east').innerText = `East (Bot - ${difficulty})`;
  }

  // Switch Screens
  document.getElementById('dashboard-screen').classList.remove('active');
  document.getElementById('game-screen').classList.add('active');

  // Initialize Game Table
  setupBiddingUI();
  dealCards();
  document.getElementById('bidding-modal').classList.remove('hidden');
}

// ==================== CARD & DECK LOGIC ====================

function createDeck() {
  deck = [];
  for (let suit of SUITS) {
    for (let val of VALUES) {
      deck.push({ suit: suit, value: val, rank: VALUE_MAP[val] });
    }
  }
}

function shuffleDeck() {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
}

function dealCards() {
  createDeck();
  shuffleDeck();
  
  hands.south = deck.slice(0, 13);
  hands.west  = deck.slice(13, 26);
  hands.north = deck.slice(26, 39);
  hands.east  = deck.slice(39, 52);

  hands.south.sort((a, b) => {
    if (a.suit === b.suit) return b.rank - a.rank;
    return SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit);
  });

  renderSouthHand();
}

function renderSouthHand() {
  const container = document.getElementById('hand-south');
  container.innerHTML = '';

  hands.south.forEach((card, index) => {
    const cardEl = document.createElement('div');
    const isRed = card.suit === '♥' || card.suit === '♦';
    cardEl.className = `card ${isRed ? 'red' : 'black'}`;
    
    cardEl.innerHTML = `
      <div>${card.value}</div>
      <div class="card-suit">${card.suit}</div>
      <div style="align-self: flex-end;">${card.value}</div>
    `;

    cardEl.addEventListener('click', () => handlePlayerCardClick(card, index));
    container.appendChild(cardEl);
  });
}

function setupBiddingUI() {
  const btnContainer = document.getElementById('bid-buttons');
  btnContainer.innerHTML = '';

  for (let i = 1; i <= 13; i++) {
    const btn = document.createElement('button');
    btn.className = 'bid-btn';
    btn.innerText = i;
    btn.onclick = () => selectBid(i);
    btnContainer.appendChild(btn);
  }
}

function selectBid(bidVal) {
  calls.south = bidVal;
  document.getElementById('call-south').innerText = bidVal;
  document.getElementById('bidding-modal').classList.add('hidden');

  ['north', 'west', 'east'].forEach(p => {
    calls[p] = Math.floor(Math.random() * 3) + 3;
    document.getElementById(`call-${p}`).innerText = calls[p];
  });

  document.getElementById('message-overlay').innerText = `Game Started (${selectedDifficulty.toUpperCase()})! South's turn.`;
}

function isLegalPlay(card, playerHand) {
  if (!leadSuit) return true;

  const hasLeadSuit = playerHand.some(c => c.suit === leadSuit);
  if (hasLeadSuit) {
    return card.suit === leadSuit;
  }

  const hasSpade = playerHand.some(c => c.suit === '♠');
  if (hasSpade) {
    return card.suit === '♠';
  }

  return true;
}

function handlePlayerCardClick(card, index) {
  if (!isLegalPlay(card, hands.south)) {
    alert("Illegal Play! You must follow suit or play a Spade if available.");
    return;
  }

  if (currentTrick.length === 0) {
    leadSuit = card.suit;
    document.getElementById('lead-suit').innerText = leadSuit;
  }

  hands.south.splice(index, 1);
  renderSouthHand();

  renderPlayedCard('south', card);
  currentTrick.push({ player: 'south', card: card });
}

function renderPlayedCard(player, card) {
  const slot = document.getElementById(`slot-${player}`);
  const isRed = card.suit === '♥' || card.suit === '♦';
  slot.innerHTML = `
    <div class="card ${isRed ? 'red' : 'black'}" style="margin:0;">
      <div>${card.value}</div>
      <div class="card-suit">${card.suit}</div>
      <div style="align-self: flex-end;">${card.value}</div>
    </div>
  `;
}