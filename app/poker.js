'use strict';
const RANK_NAMES = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'];
function rankLabel(r) { return r === 14 ? 'A' : r === 13 ? 'K' : r === 12 ? 'Q' : r === 11 ? 'J' : String(r); }
// 具体牌型：一对9 / 一对K 一对9 / 三条Q / 顺子7到J / 顺子A到5 / 同花A高 / 葫芦：三条Q 一对9
function detailedHandName(category, tie) {
  const L = rankLabel;
  const straightLow = tie[0] === 5 ? 14 : tie[0] - 4;
  const straightRange = L(straightLow) + '到' + L(tie[0]);
  switch (category) {
    case 8: return tie[0] === 14 ? '皇家同花顺' : '同花顺' + straightRange;
    case 7: return '四条' + L(tie[0]);
    case 6: return '葫芦：三条' + L(tie[0]) + ' 一对' + L(tie[1]);
    case 5: return '同花' + L(tie[0]) + '高';
    case 4: return '顺子' + straightRange;
    case 3: return '三条' + L(tie[0]);
    case 2: return '一对' + L(tie[0]) + ' 一对' + L(tie[1]);
    case 1: return '一对' + L(tie[0]);
    default: return '高牌' + L(tie[0]);
  }
}
function straightHighFromRanks(uniqueDesc) {
  const set = new Set(uniqueDesc);
  for (let i = 0; i + 4 < uniqueDesc.length; i++) {
    if (uniqueDesc[i] - uniqueDesc[i + 4] === 4) return uniqueDesc[i];
  }
  if (set.has(14) && set.has(5) && set.has(4) && set.has(3) && set.has(2)) return 5;
  return 0;
}
function evaluate5(cards) {
  const ranks = cards.map((c) => (c % 13) + 2);
  const suits = cards.map((c) => Math.floor(c / 13));
  const counts = new Map();
  for (const r of ranks) counts.set(r, (counts.get(r) || 0) + 1);
  const suitCounts = new Map();
  for (const s of suits) suitCounts.set(s, (suitCounts.get(s) || 0) + 1);
  let flushSuit = -1;
  for (const [s, n] of suitCounts.entries()) if (n >= 5) flushSuit = s;
  const flushRanks = flushSuit >= 0 ? ranks.filter((_, i) => suits[i] === flushSuit).slice().sort((a, b) => b - a) : [];
  const uniqueDesc = [...new Set(ranks)].sort((a, b) => b - a);
  const straightHigh = straightHighFromRanks(uniqueDesc);
  const flushStraightHigh = flushSuit >= 0 ? straightHighFromRanks([...new Set(flushRanks)].sort((a, b) => b - a)) : 0;
  const groups = [...counts.entries()]
    .map(([rank, count]) => ({ rank, count }))
    .sort((a, b) => (b.count - a.count) || (b.rank - a.rank));
  let category = 0;
  let tie = [];
  if (flushStraightHigh > 0) {
    category = 8;
    tie = [flushStraightHigh];
  } else if (groups[0].count === 4) {
    category = 7;
    const quad = groups[0].rank;
    const kicker = Math.max(...ranks.filter((r) => r !== quad));
    tie = [quad, kicker];
  } else if (groups[0].count === 3 && (groups.length > 1 && (groups[1].count === 2 || groups[1].count === 3))) {
    category = 6;
    tie = [groups[0].rank, groups[1].rank];
  } else if (flushSuit >= 0) {
    category = 5;
    tie = flushRanks.slice(0, 5);
  } else if (straightHigh > 0) {
    category = 4;
    tie = [straightHigh];
  } else if (groups[0].count === 3) {
    category = 3;
    const trip = groups[0].rank;
    const kickers = ranks.filter((r) => r !== trip).sort((a, b) => b - a).slice(0, 2);
    tie = [trip, ...kickers];
  } else {
    const pairs = groups.filter((g) => g.count === 2).map((g) => g.rank).sort((a, b) => b - a);
    if (pairs.length >= 2) {
      category = 2;
      const top2 = pairs.slice(0, 2);
      const kicker = Math.max(...ranks.filter((r) => !top2.includes(r)));
      tie = [top2[0], top2[1], kicker];
    } else if (pairs.length === 1) {
      category = 1;
      const pair = pairs[0];
      const kickers = ranks.filter((r) => r !== pair).sort((a, b) => b - a).slice(0, 3);
      tie = [pair, ...kickers];
    } else {
      category = 0;
      tie = ranks.slice().sort((a, b) => b - a).slice(0, 5);
    }
  }
  while (tie.length < 5) tie.push(0);
  let score = category;
  for (let i = 0; i < 5; i++) score = score * 15 + tie[i];
  return { score, category, name: detailedHandName(category, tie) };
}
function evaluate(cards) {
  if (!Array.isArray(cards) || cards.length < 5 || cards.length > 7) {
    throw new Error('evaluate 需要 5-7 张牌');
  }
  if (cards.length === 5) {
    const r = evaluate5(cards);
    return { score: r.score, category: r.category, name: r.name, bestCards: cards.slice() };
  }
  let best = null;
  let bestCards = null;
  const n = cards.length;
  const idx = [0, 1, 2, 3, 4];
  while (true) {
    const combo = idx.map((i) => cards[i]);
    const r = evaluate5(combo);
    if (!best || r.score > best.score) {
      best = r;
      bestCards = combo.slice();
    }
    let i;
    for (i = 4; i >= 0; i--) {
      if (idx[i] < n - 5 + i) break;
    }
    if (i < 0) break;
    idx[i]++;
    for (let j = i + 1; j < 5; j++) idx[j] = idx[j - 1] + 1;
  }
  return { score: best.score, category: best.category, name: best.name, bestCards };
}
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffleDeck(seed) {
  const str = String(seed);
  let h1 = 0x811c9dc5;
  let h2 = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 = (Math.imul(h2 ^ ch, 31) + i + 1) | 0;
  }
  const seedNum = (h1 ^ Math.imul(h2, 2654435761)) >>> 0;
  const rand = mulberry32(seedNum);
  const deck = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 51; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
  }
  return deck;
}
function shuffledRandom() {
  const deck = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 51; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
  }
  return deck;
}
function sbIndexOf(state) {
  const n = state.players.length;
  return n === 2 ? state.dealerIndex : (state.dealerIndex + 1) % n;
}
function postflopFirstIndexOf(state) {
  const n = state.players.length;
  return (state.dealerIndex + 1) % n;
}
function updatePot(state) {
  state.pot = state.players.reduce((s, p) => s + p.totalBet, 0);
}
function dealNext(state) {
  if (state.phase === 'preflop') {
    state.board.push(state._deck[state._pos++], state._deck[state._pos++], state._deck[state._pos++]);
    state.phase = 'flop';
  } else if (state.phase === 'flop') {
    state.board.push(state._deck[state._pos++]);
    state.phase = 'turn';
  } else if (state.phase === 'turn') {
    state.board.push(state._deck[state._pos++]);
    state.phase = 'river';
  }
}
function advanceStreet(state) {
  for (const p of state.players) p.bet = 0;
  state.currentBet = 0;
  state._minInc = state.bigBlind;
  state._acted = state.players.map(() => false);
  state._raiseAllowed = state.players.map((p) => !p.folded && !p.allIn);
  dealNext(state);
  updatePot(state);
}
function settle(state, showdown) {
  const n = state.players.length;
  const payouts = {};
  const refunds = {};
  const pots = [];
  const hands = {};
  const addTo = (obj, id, amt) => { obj[id] = (obj[id] || 0) + amt; };
  const nonFolded = state.players.filter((p) => !p.folded);
  if (showdown) {
    for (const p of nonFolded) {
      hands[p.id] = evaluate([...p.holeCards, ...state.board]);
    }
  }
  const levels = [...new Set(state.players.map((p) => p.totalBet).filter((v) => v > 0).sort((a, b) => a - b))];
  const maxLevel = levels.length ? levels[levels.length - 1] : 0;
  let prev = 0;
  const winnerOrderFromDealer = (winnerIdxs) => {
    return winnerIdxs.slice().sort((a, b) => {
      const da = ((a - state.dealerIndex - 1) % n + n) % n;
      const db = ((b - state.dealerIndex - 1) % n + n) % n;
      return da - db;
    });
  };
  for (const level of levels) {
    const contributorsIdx = state.players.map((p, i) => i).filter((i) => state.players[i].totalBet >= level);
    const amount = (level - prev) * contributorsIdx.length;
    prev = level;
    if (amount <= 0) continue;
    const isSoleTop = contributorsIdx.length === 1 && level === maxLevel;
    if (isSoleTop) {
      const sole = state.players[contributorsIdx[0]];
      if (!sole.folded) {
        addTo(refunds, sole.id, amount);
        continue;
      }
    }
    let eligibleIdx = contributorsIdx.filter((i) => !state.players[i].folded);
    if (eligibleIdx.length === 0) {
      eligibleIdx = state.players.map((p, i) => i).filter((i) => !state.players[i].folded);
    }
    if (eligibleIdx.length === 0) continue;
    let winnerIdxs;
    if (!showdown) {
      winnerIdxs = [eligibleIdx[0]];
    } else {
      let best = -Infinity;
      for (const i of eligibleIdx) best = Math.max(best, hands[state.players[i].id].score);
      winnerIdxs = eligibleIdx.filter((i) => hands[state.players[i].id].score === best);
    }
    const share = Math.floor(amount / winnerIdxs.length);
    const remainder = amount - share * winnerIdxs.length;
    const ordered = winnerOrderFromDealer(winnerIdxs);
    winnerIdxs.forEach((i) => addTo(payouts, state.players[i].id, share));
    for (let k = 0; k < remainder; k++) {
      addTo(payouts, state.players[ordered[k]].id, 1);
    }
    pots.push({
      amount,
      eligibleIds: eligibleIdx.map((i) => state.players[i].id),
      winnerIds: winnerIdxs.map((i) => state.players[i].id),
    });
  }
  for (const p of state.players) {
    const got = (payouts[p.id] || 0) + (refunds[p.id] || 0);
    if (got !== 0) p.stack += got;
  }
  state.phase = 'done';
  state.actorIndex = -1;
  updatePot(state);
  state.result = { showdown, pots, payouts, refunds, hands };
}
function runout(state) {
  if (state.phase === 'preflop') dealNext(state);
  if (state.phase === 'flop') dealNext(state);
  if (state.phase === 'turn') dealNext(state);
  settle(state, true);
}
function findNeeded(state, startIdx) {
  const n = state.players.length;
  for (let k = 0; k < n; k++) {
    const i = ((startIdx + k) % n + n) % n;
    const p = state.players[i];
    if (p.folded || p.allIn) continue;
    if (!state._acted[i] || p.bet < state.currentBet) return i;
  }
  return -1;
}
function processAfter(state, startIdx) {
  let start = startIdx;
  while (state.phase !== 'done') {
    const nonFoldedIdx = state.players.map((p, i) => i).filter((i) => !state.players[i].folded);
    if (nonFoldedIdx.length <= 1) {
      settle(state, false);
      break;
    }
    const actionableIdx = nonFoldedIdx.filter((i) => !state.players[i].allIn);
    if (actionableIdx.length === 0) {
      runout(state);
      break;
    }
    if (actionableIdx.length === 1 && state.players[actionableIdx[0]].bet === state.currentBet) {
      runout(state);
      break;
    }
    const roundComplete = actionableIdx.every((i) => state._acted[i] && state.players[i].bet === state.currentBet);
    if (roundComplete) {
      if (state.phase === 'river') {
        settle(state, true);
        break;
      }
      advanceStreet(state);
      start = postflopFirstIndexOf(state);
      continue;
    }
    const actor = findNeeded(state, start);
    if (actor === -1) {
      if (state.phase === 'river') { settle(state, true); break; }
      advanceStreet(state);
      start = postflopFirstIndexOf(state);
      continue;
    }
    state.actorIndex = actor;
    break;
  }
  updatePot(state);
}
function createHand(opts) {
  if (!opts || !Array.isArray(opts.players) || opts.players.length < 2 || opts.players.length > 8) {
    throw new Error('players 需要 2-8 人');
  }
  const n = opts.players.length;
  const dealerIndex = ((opts.dealerIndex || 0) % n + n) % n;
  const smallBlind = opts.smallBlind;
  const bigBlind = opts.bigBlind;
  let deck;
  if (opts.deck) deck = opts.deck.slice();
  else if (opts.seed !== undefined && opts.seed !== null) deck = shuffleDeck(opts.seed);
  else deck = shuffledRandom();
  const players = opts.players.map((p) => ({
    id: p.id,
    stack: p.stack,
    bet: 0,
    totalBet: 0,
    folded: false,
    allIn: false,
    holeCards: [],
  }));
  const state = {
    phase: 'preflop',
    board: [],
    pot: 0,
    currentBet: 0,
    actorIndex: -1,
    dealerIndex,
    smallBlind,
    bigBlind,
    players,
    result: null,
    _deck: deck,
    _pos: 0,
    _minInc: bigBlind,
    _acted: new Array(n).fill(false),
    _raiseAllowed: new Array(n).fill(true),
  };
  const sbIdx = sbIndexOf(state);
  for (let round = 0; round < 2; round++) {
    for (let k = 0; k < n; k++) {
      const i = (sbIdx + k) % n;
      players[i].holeCards.push(deck[state._pos++]);
    }
  }
  const bbIdx = (sbIdx + 1) % n;
  const postBlind = (idx, amount) => {
    const p = players[idx];
    const pay = Math.min(p.stack, amount);
    p.stack -= pay;
    p.bet += pay;
    p.totalBet += pay;
    if (p.stack === 0) p.allIn = true;
  };
  postBlind(sbIdx, smallBlind);
  if (n > 2 || true) postBlind(bbIdx, bigBlind);
  state.currentBet = players.reduce((m, p) => Math.max(m, p.bet), 0);
  updatePot(state);
  const firstIdx = n === 2 ? dealerIndex : (bbIdx + 1) % n;
  processAfter(state, firstIdx);
  return state;
}
function legalActions(state, playerId) {
  if (!state || state.phase === 'done' || state.actorIndex < 0) return null;
  const idx = state.players.findIndex((p) => p.id === playerId);
  if (idx === -1 || idx !== state.actorIndex) return null;
  const p = state.players[idx];
  if (p.folded || p.allIn) return null;
  const callAmount = Math.max(0, state.currentBet - p.bet);
  const maxRaiseTo = p.bet + p.stack;
  const fullMinRaiseTo = state.currentBet + state._minInc;
  let canRaise = false;
  if (state._raiseAllowed[idx] && maxRaiseTo > state.currentBet) canRaise = true;
  let minRaiseTo = fullMinRaiseTo;
  if (canRaise && maxRaiseTo < fullMinRaiseTo) minRaiseTo = maxRaiseTo;
  return {
    canFold: true,
    canCheck: callAmount === 0,
    callAmount,
    canRaise,
    minRaiseTo,
    maxRaiseTo,
  };
}
function applyAction(state, playerId, action, amount) {
  if (!state || state.phase === 'done') throw new Error('牌局已结束');
  const idx = state.players.findIndex((p) => p.id === playerId);
  if (idx === -1) throw new Error('玩家不存在');
  if (idx !== state.actorIndex) throw new Error('非该玩家回合');
  const p = state.players[idx];
  if (p.folded || p.allIn) throw new Error('玩家不能行动');
  const valid = ['fold', 'check', 'call', 'raise', 'allin'];
  if (!valid.includes(action)) throw new Error('非法动作');
  const oldCurrentBet = state.currentBet;
  const callAmount = Math.max(0, state.currentBet - p.bet);
  const maxRaiseTo = p.bet + p.stack;
  const fullMinRaiseTo = state.currentBet + state._minInc;
  const raiseAllowed = !!state._raiseAllowed[idx];
  let amountTo;
  if (action === 'fold') {
    amountTo = p.bet;
  } else if (action === 'check') {
    if (callAmount !== 0) throw new Error('不能过牌');
    amountTo = p.bet;
  } else if (action === 'call') {
    const pay = Math.min(callAmount, p.stack);
    amountTo = p.bet + pay;
  } else if (action === 'allin') {
    amountTo = maxRaiseTo;
    if (amountTo > oldCurrentBet && !raiseAllowed) throw new Error('不能加注');
    if (amountTo < p.bet) throw new Error('金额非法');
  } else if (action === 'raise') {
    if (amount === undefined || amount === null || !Number.isInteger(amount)) throw new Error('加注金额非法');
    amountTo = amount;
    if (!raiseAllowed) throw new Error('不能加注');
    if (amountTo <= oldCurrentBet) throw new Error('加注金额非法');
    if (amountTo > maxRaiseTo) throw new Error('加注金额非法');
    if (amountTo < fullMinRaiseTo && amountTo !== maxRaiseTo) throw new Error('加注金额非法');
  }
  const isRaiseTo = amountTo > oldCurrentBet;
  const raiseIncrement = amountTo - oldCurrentBet;
  const isFullRaise = isRaiseTo && raiseIncrement >= state._minInc;
  const isShortRaise = isRaiseTo && !isFullRaise;
  if (action === 'fold') {
    p.folded = true;
  } else {
    const pay = amountTo - p.bet;
    if (pay < 0) throw new Error('金额非法');
    p.stack -= pay;
    p.bet = amountTo;
    p.totalBet += pay;
    if (p.stack === 0) p.allIn = true;
  }
  if (amountTo > state.currentBet) state.currentBet = amountTo;
  state._acted[idx] = true;
  if (isFullRaise) {
    state._minInc = raiseIncrement;
    for (let i = 0; i < state.players.length; i++) {
      if (i === idx) continue;
      const q = state.players[i];
      if (!q.folded && !q.allIn) {
        state._acted[i] = false;
        state._raiseAllowed[i] = true;
      }
    }
    state._raiseAllowed[idx] = false;
  } else if (isShortRaise) {
    for (let i = 0; i < state.players.length; i++) {
      if (i === idx) continue;
      if (state._acted[i]) state._raiseAllowed[i] = false;
    }
    state._raiseAllowed[idx] = false;
  } else {
    state._raiseAllowed[idx] = false;
  }
  updatePot(state);
  processAfter(state, idx + 1);
  return state;
}
function foldPlayer(state, playerId) {
  if (!state || state.phase === 'done' || state.result) return state;
  const idx = state.players.findIndex((p) => p.id === playerId);
  if (idx === -1) throw new Error('玩家不存在');
  const p = state.players[idx];
  if (p.folded) return state;
  const wasActor = idx === state.actorIndex;
  p.folded = true;
  state._acted[idx] = true;
  state._raiseAllowed[idx] = false;
  updatePot(state);
  let start;
  if (wasActor) start = idx + 1;
  else if (state.actorIndex !== null && state.actorIndex !== undefined && state.actorIndex >= 0) start = state.actorIndex;
  else start = idx + 1;
  processAfter(state, start);
  return state;
}
function advance(state, startIdx) {
  if (!state || state.phase === 'done' || state.result) return state;
  let start = startIdx;
  if (start === undefined || start === null || !Number.isInteger(start)) {
    start = state.actorIndex !== null && state.actorIndex !== undefined && state.actorIndex >= 0 ? state.actorIndex : 0;
  }
  processAfter(state, start);
  return state;
}
module.exports = { evaluate, shuffleDeck, createHand, legalActions, applyAction, foldPlayer, advance, processAfter, advancePlayer: advance };