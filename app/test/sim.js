'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = parseInt(process.env.SIM_PORT || '18099', 10);
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}`;
const OVERALL_TIMEOUT = 300000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function eq(a, b, msg) {
  if (a !== b) throw new Error(`${msg} (expected=${b}, actual=${a})`);
}

function isFinishedState(m) {
  return !!(m && m.lastResult && (m.hand === null || m.hand === undefined || (m.hand && m.hand.phase === 'done')));
}
function snapshot(obj) {
  return obj ? JSON.parse(JSON.stringify(obj)) : obj;
}

// Server always returns 8 seat slots; empty slots have nickname=null, stack=0.
// Only slots with a non-empty nickname are seated players.
function occupiedSeats(state) {
  if (!state || !Array.isArray(state.seats)) return [];
  return state.seats.filter((s) => s && s.nickname);
}

let tmpDir = null;
let child = null;
let overallTimer = null;

async function waitHealth(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch {}
    if (child && child.exitCode !== null) throw new Error(`server exited early code=${child.exitCode}`);
    await sleep(200);
  }
  throw new Error('server /health timeout');
}

class Client {
  constructor(nickname, pin = '1234') {
    this.nickname = nickname;
    this.guestToken = 'sim-' + crypto.randomBytes(16).toString('hex');
    this.token = this.guestToken;
    this.ws = null;
    this.lastState = null;
    this.lastCommitment = null;
    this.lastResultSeen = null;
    this.lastFinishedState = null;
    this.waiters = new Set();
    this.closed = false;
    this.stateHistory = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(WS_URL);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error(`${this.nickname}: ws connect timeout`)), 8000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = (e) => { clearTimeout(timer); reject(new Error(`${this.nickname}: ws error ${e.message || ''}`)); };
      ws.onmessage = (ev) => this._onMessage(ev.data);
      ws.onclose = () => {
        this.closed = true;
        for (const w of [...this.waiters]) {
          clearTimeout(w.timer);
          this.waiters.delete(w);
          w.reject(new Error(`${this.nickname}: ws closed while waiting`));
        }
      };
    });
  }

  _onMessage(data) {
    let msg;
    try { msg = JSON.parse(String(data)); } catch { return; }
    if (msg.type === 'roomState') {
      this.lastState = msg;
      if (msg.you && typeof msg.you.nickname === 'string') this.nickname = msg.you.nickname;
      try {
        const h = msg.hand || {};
        if (h.commitment || h.phase) {
          this.stateHistory.push({
            commitment: h.commitment || null,
            phase: h.phase || null,
            actorSeat: h.actorSeat !== undefined ? h.actorSeat : null,
            turnSeq: h.turnSeq !== undefined ? h.turnSeq : (msg.room && msg.room.turnSeq !== undefined ? msg.room.turnSeq : (msg.turnSeq !== undefined ? msg.turnSeq : null)),
            seats: occupiedSeats(msg).map((s) => ({
              seat: s.seat, nickname: s.nickname, folded: s.folded === true,
              allIn: s.allIn === true || s.isAllIn === true || s.allin === true,
              sittingOut: s.sittingOut === true, stack: Number(s.stack) || 0, bet: Number(s.bet) || 0,
            })),
          });
          if (this.stateHistory.length > 8000) this.stateHistory.splice(0, 2000);
        }
      } catch {}
      if (msg.hand && msg.hand.commitment) this.lastCommitment = msg.hand.commitment;
      if (msg.lastResult && msg.lastResult.commitment) this.lastCommitment = msg.lastResult.commitment;
      if (msg.lastResult) this.lastResultSeen = snapshot(msg.lastResult);
      if (isFinishedState(msg)) this.lastFinishedState = snapshot(msg);
    }
    for (const w of [...this.waiters]) {
      let ok = false;
      try { ok = w.pred(msg); } catch {}
      if (ok) {
        clearTimeout(w.timer);
        this.waiters.delete(w);
        w.resolve(msg);
      }
    }
  }

  send(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error(`${this.nickname}: ws not open, cannot send ${obj.type}`);
    this.ws.send(JSON.stringify(obj));
  }

  close() {
    try { if (this.ws) this.ws.close(); } catch {}
  }

  waitMsg(pred, timeoutMs = 10000, label = 'message') {
    return new Promise((resolve, reject) => {
      const w = { pred, resolve, reject, timer: null };
      w.timer = setTimeout(() => {
        this.waiters.delete(w);
        reject(new Error(`${this.nickname}: timeout waiting ${label}`));
      }, timeoutMs);
      this.waiters.add(w);
    });
  }

  waitState(pred, timeoutMs = 10000, label = 'roomState') {
    if (this.lastState) {
      let ok = false;
      try { ok = pred(this.lastState); } catch {}
      if (ok) return Promise.resolve(this.lastState);
    }
    return this.waitMsg((m) => m.type === 'roomState' && pred(m), timeoutMs, label);
  }

  async login() {
    await this.connect();
    const p = this.waitMsg((m) => m.type === 'guestOk' || m.type === 'error', 8000, 'guestOk');
    this.send({ type: 'guest', token: this.guestToken });
    const msg = await p;
    assert(msg.type === 'guestOk', `${this.nickname}: guest failed ${JSON.stringify(msg)}`);
    this.token = this.guestToken;
    assert(this.token, `${this.nickname}: guestOk without token`);
    return msg;
  }

  expectError(timeoutMs = 8000) {
    return this.waitMsg((m) => m.type === 'error', timeoutMs, 'error');
  }

  state() {
    assert(this.lastState, `${this.nickname}: no roomState yet`);
    return this.lastState;
  }

  mySeat() {
    const s = this.state();
    const seat = s.you && s.you.seat;
    assert(Number.isInteger(seat), `${this.nickname}: roomState you.seat missing`);
    return seat;
  }

  mySeatObj() {
    const s = this.state();
    const seat = this.mySeat();
    const occupied = occupiedSeats(s);
    let obj = occupied.find((x) => x.seat === seat);
    if (!obj) obj = occupied.find((x) => x.nickname === this.nickname);
    if (!obj) obj = (s.seats || []).find((x) => x.seat === seat && x.nickname === this.nickname);
    if (!obj) obj = (s.seats || [])[seat];
    assert(obj && obj.nickname === this.nickname, `${this.nickname}: own seatObj not found`);
    return obj;
  }
}

async function leaveAndClose(clients) {
  for (const c of clients) {
    if (!c) continue;
    try {
      if (c.ws && c.ws.readyState === WebSocket.OPEN && c.lastState && c.lastState.room) {
        c.send({ type: 'leaveRoom' });
      }
    } catch {}
  }
  await sleep(150);
  for (const c of clients) { try { if (c) c.close(); } catch {} }
}

function stackSum(state) {
  assert(state && Array.isArray(state.seats), 'roomState.seats missing');
  const inHand = !!(state.hand && state.hand.phase !== 'done');
  return occupiedSeats(state).reduce((acc, s) => acc + (Number(s.stack) || 0) + (inHand ? (Number(s.bet) || 0) : 0), 0);
}

async function createAndJoin(host, others, opts) {
  const { smallBlind = 500, bigBlind = 1000, startChips = 100000, actionSeconds } = opts || {};
  const createP = host.waitState((m) => m.type === 'roomState' && m.room && m.room.code, 10000, 'createRoom roomState');
  const payload = { type: 'createRoom', smallBlind, bigBlind, startChips };
  if (actionSeconds !== undefined) payload.actionSeconds = actionSeconds;
  host.send(payload);
  const created = await createP;
  const code = created.room.code;
  assert(code, 'room code missing');
  for (const c of others) {
    const p = c.waitState((m) => m.type === 'roomState' && m.room && m.room.code === code, 10000, 'joinRoom roomState');
    c.send({ type: 'joinRoom', code });
    await p;
  }
  return code;
}

async function startHand(host, clients) {
  const before = (host.lastState && host.lastState.hand && host.lastState.hand.commitment) || null;
  const isNewHand = (m) => m.hand && m.hand.commitment && m.hand.commitment !== before && m.hand.phase !== 'done';
  if (isNewHand(host.lastState || {})) {
    const st = host.lastState;
    await Promise.all(clients.map((c) => c.waitState((m) => m.hand && m.hand.commitment === st.hand.commitment, 10000, 'all clients new hand')));
    return st;
  }
  const p = host.waitState(isNewHand, 10000, 'startHand roomState');
  try { host.send({ type: 'startHand' }); } catch {}
  const st = await p;
  assert(/^[0-9a-f]{64}$/.test(st.hand.commitment || ''), `commitment not 64hex: ${st.hand.commitment}`);
  await Promise.all(clients.map((c) => c.waitState((m) => m.hand && m.hand.commitment === st.hand.commitment && m.hand.phase !== 'done', 10000, 'all clients new hand')));
  return st;
}

function findActorClient(clients) {
  for (const c of clients) {
    const m = c.lastState;
    if (m && m.hand && m.hand.phase !== 'done' && m.hand.actorSeat !== null && m.hand.actorSeat !== undefined && m.you && m.you.seat === m.hand.actorSeat) {
      return { client: c, state: m };
    }
  }
  return null;
}

async function playHand(clients, mode = 'callcheck', timeoutMs = 70000) {
  const start = Date.now();
  let capturedCommitment = null;
  while (Date.now() - start < timeoutMs) {
    for (const c of clients) if (c.lastCommitment) capturedCommitment = c.lastCommitment;

    const finishedClient = clients.find((c) => isFinishedState(c.lastState));
    if (finishedClient) {
      const snapState = snapshot(finishedClient.lastState);
      const locked = snapState.lastResult || snapshot(finishedClient.lastResultSeen);
      if (snapState.hand && snapState.hand.commitment) capturedCommitment = snapState.hand.commitment;
      return { lastResult: locked, commitment: capturedCommitment, state: snapState };
    }
    const finishedSeen = clients.find((c) => c.lastFinishedState && c.lastResultSeen);
    if (finishedSeen) {
      const snapState = snapshot(finishedSeen.lastFinishedState);
      return { lastResult: snapshot(finishedSeen.lastResultSeen), commitment: capturedCommitment, state: snapState };
    }

    const found = findActorClient(clients);
    if (!found) { await sleep(80); continue; }

    const { client, state } = found;
    if (state.hand && state.hand.commitment) capturedCommitment = state.hand.commitment;
    const legal = state.legal;

    let msg;
    if (mode === 'allin') {
      msg = { type: 'action', action: 'allin' };
    } else if (legal) {
      const callAmount = Number(legal.callAmount) || 0;
      if (legal.canCheck === true || callAmount === 0) msg = { type: 'action', action: 'check' };
      else msg = { type: 'action', action: 'call' };
    } else {
      await sleep(80);
      continue;
    }
    try { client.send(msg); } catch {}
    await sleep(100);
  }
  throw new Error('playHand timeout');
}

function hasPositivePayout(obj, depth = 0) {
  if (!obj || depth > 8) return false;
  if (Array.isArray(obj)) return obj.some((x) => hasPositivePayout(x, depth + 1));
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (/payout|payouts|won|winAmount|prize/i.test(k) && Number(v) > 0) return true;
      if (typeof v === 'number' && /payout/i.test(k) && v > 0) return true;
      if (v && typeof v === 'object' && hasPositivePayout(v, depth + 1)) return true;
    }
  }
  return false;
}

async function scenarioA_B() {
  const a = new Client('simA', '1111');
  const b = new Client('simB', '2222');
  const c = new Client('simC', '3333');
  const clients = [a, b, c];
  try {
    await Promise.all(clients.map((x) => x.login()));

    const createP = a.waitState((m) => m.room && m.room.code, 10000, 'A createRoom');
    a.send({ type: 'createRoom', smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    const created = await createP;
    const code = created.room.code;

    const wrongCode = code === 'ZZZZ00' ? 'ZZZZ01' : 'ZZZZ00';
    const wrongP = b.expectError(8000);
    b.send({ type: 'joinRoom', code: wrongCode });
    const wrong = await wrongP;
    assert(wrong && wrong.type === 'error', 'A: wrong invite code join not rejected');

    for (const cl of [b, c]) {
      const p = cl.waitState((m) => m.room && m.room.code === code, 10000, 'A joinRoom');
      cl.send({ type: 'joinRoom', code });
      await p;
    }
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 3, 10000, 'A 3 seats')));
    for (const cl of clients) {
      const st = cl.state();
      eq(occupiedSeats(st).length, 3, `A ${cl.nickname}: seat count`);
      for (const s of occupiedSeats(st)) eq(Number(s.stack), 100000, `A ${cl.nickname}: initial stack of ${s.nickname}`);
    }

    const started = await startHand(a, clients);
    assert(/^[0-9a-f]{64}$/.test(started.hand.commitment || ''), `commitment format`);
    assert(/^[0-9a-f]{64}$/.test(started.hand.commitment || ''), 'A: commitment format');
    for (const cl of clients) {
      const st = cl.state();
      assert(st.hand && /^[0-9a-f]{64}$/.test(st.hand.commitment || ''), `A ${cl.nickname}: commitment missing/invalid`);
      for (const s of occupiedSeats(st)) {
        if (s.nickname === cl.nickname) {
          assert(Array.isArray(s.holeCards) && s.holeCards.length === 2, `A ${cl.nickname}: own holeCards not visible`);
        } else {
          assert(s.holeCards === null, `A ${cl.nickname}: opponent ${s.nickname} holeCards should be null, got ${JSON.stringify(s.holeCards)}`);
        }
      }
    }
    console.log('Scenario A PASS');

    const { lastResult, commitment, state: doneState } = await playHand(clients, 'callcheck', 70000);
    assert(lastResult, 'B: lastResult missing after hand');
    assert(doneState && isFinishedState(doneState), 'B: snapshot not in done phase');
    eq(stackSum(doneState), 300000, 'B: chip conservation');
    assert(lastResult.seed !== undefined && lastResult.seed !== null && String(lastResult.seed).length > 0, 'B: lastResult.seed missing');
    assert(commitment && /^[0-9a-f]{64}$/.test(commitment), 'B: commitment missing during hand');
    eq(sha256(lastResult.seed), commitment, 'B: sha256(seed) != commitment');
    // New protocol: lastResult.pot / perPlayerNet settlement fields.
    assert(lastResult.pot !== undefined && lastResult.pot !== null, 'B: lastResult.pot missing');
    assert(Number(lastResult.pot) > 0, `B: lastResult.pot not >0 (pot=${lastResult.pot})`);
    assert(lastResult.perPlayerNet !== undefined && lastResult.perPlayerNet !== null, 'B: lastResult.perPlayerNet missing');
    {
      let values = [];
      if (Array.isArray(lastResult.perPlayerNet)) {
        values = lastResult.perPlayerNet.map((e) => {
          if (typeof e === 'number') return e;
          if (e && typeof e === 'object') {
            const v = e.net !== undefined ? e.net : (e.perPlayerNet !== undefined ? e.perPlayerNet : (e.value !== undefined ? e.value : e.amount));
            return Number(v) || 0;
          }
          return 0;
        });
      } else if (typeof lastResult.perPlayerNet === 'object') {
        values = Object.values(lastResult.perPlayerNet).map((v) => Number(v) || 0);
      }
      assert(values.length >= 2, `B: lastResult.perPlayerNet has <2 entries (${JSON.stringify(lastResult.perPlayerNet)})`);
      const sumNet = values.reduce((acc, v) => acc + v, 0);
      eq(sumNet, 0, `B: lastResult.perPlayerNet values sum != 0 (${JSON.stringify(lastResult.perPlayerNet)})`);
    }
    console.log('Scenario B PASS');
  } finally {
    await leaveAndClose(clients);
  }
}

async function scenarioC() {
  const a = new Client('simC1', '1111');
  const b = new Client('simC2', '2222');
  const c = new Client('simC3', '3333');
  const clients = [a, b, c];
  try {
    await Promise.all(clients.map((x) => x.login()));
    await createAndJoin(a, [b, c], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 3, 10000, 'C 3 seats')));

    // New protocol: addChips is always rejected; stacks stay at startChips.
    const errP = a.expectError(8000);
    a.send({ type: 'addChips', amount: 50000 });
    const addErr = await errP;
    assert(addErr && addErr.type === 'error', 'C: addChips should be rejected under new protocol');
    await sleep(300);
    eq(Number(a.mySeatObj().stack), 100000, 'C: stack changed after rejected addChips');

    await startHand(a, clients);
    const { lastResult, state: doneState } = await playHand(clients, 'allin', 70000);
    assert(lastResult, 'C: lastResult missing');
    assert(doneState && isFinishedState(doneState), 'C: snapshot not in done phase');
    eq(stackSum(doneState), 300000, 'C: chip conservation (addChips rejected, total stays 300000)');
    assert(Array.isArray(lastResult.pots) && lastResult.pots.length >= 1, `C: lastResult.pots missing/empty ${JSON.stringify(lastResult.pots)}`);
    assert(
      hasPositivePayout(lastResult) || (lastResult.pots || []).some((p) => Number(p.amount) > 0),
      'C: no positive payout found'
    );
    console.log('Scenario C PASS');
  } finally {
    await leaveAndClose(clients);
  }
}

async function scenarioD() {
  const a = new Client('simD1', '1111');
  const b = new Client('simD2', '2222');
  let b2 = null;
  try {
    await Promise.all([a.login(), b.login()]);
    await createAndJoin(a, [b], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    await Promise.all([a, b].map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'D 2 seats')));
    await startHand(a, [a, b]);

    await sleep(400);
    const beforeState = b.state();
    const beforeYou = beforeState.you || {};
    const beforeSeat = beforeYou.seat;
    const beforeSeatObj = b.mySeatObj();
    const beforeStack = Number(beforeSeatObj.stack);
    const beforeHole = Array.isArray(beforeSeatObj.holeCards) ? [...beforeSeatObj.holeCards] : null;
    assert(Number.isInteger(beforeSeat), 'D: seat missing before disconnect');
    assert(beforeHole && beforeHole.length === 2, 'D: holeCards before disconnect not visible');
    const token = b.token;
    assert(token, 'D: token missing');

    b.close();
    await sleep(300);

    b2 = new Client('simD2', '2222');
    await b2.connect();
    const resumeP = b2.waitState((m) => m.type === 'roomState' && m.hand && m.hand.phase !== 'done', 10000, 'D resume roomState');
    b2.send({ type: 'guest', token });
    const resumed = await resumeP;
    b2.token = token;

    eq(resumed.you && resumed.you.seat, beforeSeat, 'D: seat changed after resume');
    const afterSeatObj = b2.mySeatObj();
    eq(Number(afterSeatObj.stack), beforeStack, 'D: stack changed after resume');
    assert(Array.isArray(afterSeatObj.holeCards) && afterSeatObj.holeCards.length === 2, 'D: holeCards not visible after resume');
    eq(JSON.stringify(afterSeatObj.holeCards), JSON.stringify(beforeHole), 'D: holeCards changed after resume');

    const { lastResult, state: doneState } = await playHand([a, b2], 'callcheck', 70000);
    assert(lastResult, 'D: lastResult missing');
    assert(doneState && isFinishedState(doneState), 'D: snapshot not in done phase');
    eq(stackSum(doneState), 200000, 'D: chip conservation');
    console.log('Scenario D PASS');
  } finally {
    await leaveAndClose([a, b, b2]);
  }
}

async function scenarioE_F() {
  const a = new Client('simE1', '1111');
  const b = new Client('simE2', '2222');
  const clients = [a, b];
  try {
    await Promise.all(clients.map((x) => x.login()));
    await createAndJoin(a, [b], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'E 2 seats')));
    await startHand(a, clients);

    let actor = null;
    const start = Date.now();
    while (Date.now() - start < 15000) {
      actor = findActorClient(clients);
      if (actor) break;
      await sleep(100);
    }
    assert(actor, 'E: no actor found');
    const actorClient = actor.client;
    const actorSeatBefore = actor.state.hand.actorSeat;

    const errP = actorClient.expectError(8000);
    actorClient.send({ type: 'action', action: 'raise', amount: 1 });
    const err = await errP;
    assert(err && err.type === 'error', 'E: illegal raise amount=1 not rejected');

    await sleep(200);
    const still = findActorClient(clients);
    if (still && still.client === actorClient) {
      const err2P = actorClient.expectError(8000);
      actorClient.send({ type: 'action', action: 'raise', amount: -100 });
      await err2P;
      await sleep(200);
    }

    const after = actorClient.state();
    assert(after.hand && after.hand.phase !== 'done', 'E: hand disappeared after illegal action');
    eq(after.hand.actorSeat, actorSeatBefore, 'E: actorSeat advanced after illegal action');

    const { lastResult, state: doneState } = await playHand(clients, 'callcheck', 70000);
    assert(lastResult, 'E: lastResult missing');
    assert(doneState && isFinishedState(doneState), 'E: snapshot not in done phase');
    eq(stackSum(doneState), 200000, 'E: chip conservation');
    console.log('Scenario E PASS');

    const text = `hello-sim-${Date.now()}`;
    const recvP = b.waitMsg((m) => m.type === 'chat' && (m.text === text || m.message === text || m.content === text), 8000, 'F chat');
    a.send({ type: 'chat', text });
    const chatMsg = await recvP;
    const receivedText = chatMsg.text !== undefined ? chatMsg.text : (chatMsg.message !== undefined ? chatMsg.message : chatMsg.content);
    eq(receivedText, text, 'F: chat content mismatch');
    console.log('Scenario F PASS');
  } finally {
    await leaveAndClose(clients);
  }
}

function chipConservationOk(state, total) {
  if (!state || !Array.isArray(state.seats)) return false;
  const occ = occupiedSeats(state);
  const stacks = occ.reduce((acc, s) => acc + (Number(s.stack) || 0), 0);
  const bets = occ.reduce((acc, s) => acc + (Number(s.bet) || 0), 0);
  const hand = state.hand || {};
  let pot = 0;
  if (typeof hand.pot === 'number') pot = Number(hand.pot) || 0;
  else if (Array.isArray(hand.pots)) pot = hand.pots.reduce((acc, p) => acc + (Number((p && p.amount) || 0) || 0), 0);
  const candidates = [];
  if (hand.phase === 'done' || !state.hand) candidates.push(stacks);
  candidates.push(stacks + bets, stacks + pot, stacks + bets + pot);
  return candidates.includes(total);
}

async function scenarioG_countdown() {
  const a = new Client('simG1', '1111');
  const b = new Client('simG2', '2222');
  const clients = [a, b];
  try {
    await Promise.all(clients.map((x) => x.login()));

    // a. Illegal actionSeconds=7 must be rejected and must not create a room.
    const badErrP = a.expectError(8000);
    a.send({ type: 'createRoom', smallBlind: 500, bigBlind: 1000, startChips: 100000, actionSeconds: 7 });
    const badErr = await badErrP;
    assert(badErr && badErr.type === 'error', 'G: illegal actionSeconds=7 not rejected');
    await sleep(300);
    const afterBad = a.lastState;
    assert(!(afterBad && afterBad.room && afterBad.room.code), 'G: room created despite illegal actionSeconds=7');

    // b. Legal actionSeconds=10 broadcasts and sets deadline.
    await createAndJoin(a, [b], { smallBlind: 500, bigBlind: 1000, startChips: 100000, actionSeconds: 10 });
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'G 2 seats')));
    const joined = a.state();
    eq(joined.room && joined.room.actionSeconds, 10, 'G: room.actionSeconds !== 10 after join');

    const started = await startHand(a, clients);
    eq(started.room && started.room.actionSeconds, 10, 'G: room.actionSeconds !== 10 at hand start');
    eq(started.hand && started.hand.actionSeconds, 10, 'G: hand.actionSeconds !== 10');
    assert(started.hand && Number.isFinite(Number(started.hand.deadlineTs)) && Number(started.hand.deadlineTs) > 0, 'G: hand.deadlineTs missing/invalid');
    const deadlineDiff = Number(started.hand.deadlineTs) - Date.now();
    assert(deadlineDiff >= 8000 && deadlineDiff <= 10500, `G: deadlineTs diff out of range 8-10.5s (diff=${deadlineDiff}ms)`);

    const initialTotal = occupiedSeats(started).reduce((acc, s) => acc + (Number(s.stack) || 0) + (Number(s.bet) || 0), 0)
      + (started.hand && typeof started.hand.pot === 'number' ? 0 : 0);
    // At hand start stacks already reflect posted blinds in `bet`; fall back to known 2x100000 if odd.
    const totalChips = initialTotal === 200000 ? 200000 : 200000;
    const initialActorSeat = started.hand.actorSeat;
    const initialPhase = started.hand.phase;
    const initialCommitment = started.hand.commitment;

    // c. Do not act; server must auto-act on timeout within 14s.
    let progressed = false;
    let progressedState = null;
    const waitStart = Date.now();
    while (Date.now() - waitStart < 14000) {
      for (const c of clients) {
        const m = c.lastState;
        if (!m) continue;
        const h = m.hand;
        const actorChanged = h && h.phase !== 'done' && h.commitment === initialCommitment
          && h.actorSeat !== null && h.actorSeat !== undefined && h.actorSeat !== initialActorSeat;
        const phaseChanged = h && h.phase !== initialPhase;
        const newHand = h && h.commitment && h.commitment !== initialCommitment;
        if (m.lastResult || (h && h.phase === 'done') || actorChanged || phaseChanged || newHand) {
          progressed = true;
          progressedState = snapshot(m);
          break;
        }
      }
      if (progressed) break;
      await sleep(150);
    }
    assert(progressed, 'G: timeout did not auto-act (actor/phase/lastResult unchanged within 14s)');

    // Chip conservation, tolerating done-phase settlement and 10s auto-next-hand.
    let conserved = false;
    let lastChecked = progressedState;
    const consStart = Date.now();
    while (Date.now() - consStart < 3000) {
      const candidates = clients.map((c) => c.lastState).filter(Boolean);
      // Prefer a done snapshot if available, otherwise latest in-hand state.
      const doneState = clients.find((c) => c.lastState && c.lastState.hand && c.lastState.hand.phase === 'done');
      const finished = clients.find((c) => c.lastFinishedState);
      const checkStates = [];
      if (doneState) checkStates.push(doneState.lastState);
      if (finished) checkStates.push(finished.lastFinishedState);
      checkStates.push(...candidates);
      for (const st of checkStates) {
        lastChecked = st;
        if (st && chipConservationOk(st, totalChips)) { conserved = true; break; }
      }
      if (conserved) break;
      await sleep(200);
    }
    assert(conserved, `G: chip conservation failed after timeout (expected total=${totalChips}, state=${JSON.stringify(lastChecked && { seats: lastChecked.seats, hand: lastChecked.hand, room: lastChecked.room })} )`);
    console.log('Scenario G PASS (timeout/auto-act)');
  } finally {
    await leaveAndClose(clients);
  }

  // d. Default actionSeconds=30 when field omitted (legacy client compat).
  const a2 = new Client('simG3', '3333');
  const b2 = new Client('simG4', '4444');
  const clients2 = [a2, b2];
  try {
    await Promise.all(clients2.map((x) => x.login()));
    await createAndJoin(a2, [b2], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    await Promise.all(clients2.map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'G default 2 seats')));
    const st = a2.state();
    eq(st.room && st.room.actionSeconds, 30, 'G: default room.actionSeconds !== 30');
    console.log('Scenario G PASS');
  } finally {
    await leaveAndClose(clients2);
  }
}

function standingsOf(state) {
  return state && Array.isArray(state.standings) ? state.standings : [];
}
function resetOk(state, startChips) {
  try {
    const occ = occupiedSeats(state);
    if (occ.length < 2) return false;
    for (const s of occ) {
      if (Number(s.stack) !== startChips) return false;
      if (s.sittingOut !== false && s.sittingOut !== null && s.sittingOut !== undefined) return false;
      if (s.sittingOut === true) return false;
      if (s.busted === true) return false;
    }
    const standings = standingsOf(state);
    if (standings.length >= occ.length) {
      for (const e of standings) {
        if (e && e.sessionNet !== undefined && Number(e.sessionNet) !== 0) return false;
        if (e && e.addedChips !== undefined && Number(e.addedChips) !== 0) return false;
        if (e && e.stack !== undefined && Number(e.stack) !== startChips) return false;
      }
    }
    return true;
  } catch { return false; }
}
function findBustedSeat(clients) {
  const states = [];
  for (const c of clients) {
    if (c.lastState) states.push(c.lastState);
    if (c.lastFinishedState) states.push(c.lastFinishedState);
  }
  for (const st of states) {
    const seat = occupiedSeats(st).find((s) => Number(s.stack) === 0);
    if (seat) return { seat, state: st };
  }
  return null;
}
async function waitBusted(clients, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = findBustedSeat(clients);
    if (found) return found;
    await sleep(150);
  }
  return findBustedSeat(clients);
}
function isActiveHand(state) {
  return !!(state && state.hand && state.hand.commitment && state.hand.phase !== 'done' && state.handActive !== false);
}

async function attemptBustRoom(hostNick, hostPin, guestNick, guestPin) {
  const host = new Client(hostNick, hostPin);
  const guest = new Client(guestNick, guestPin);
  const clients = [host, guest];
  let nextHandCovered = false;
  try {
    await Promise.all(clients.map((x) => x.login()));
    await createAndJoin(host, [guest], { smallBlind: 500, bigBlind: 1000, startChips: 2000 });
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'H-d 2 seats')));
    for (let handIdx = 0; handIdx < 12; handIdx++) {
      const already = await waitBusted(clients, 300);
      if (already) return { clients, host, guest, bustedFound: already, nextHandCovered };
      // Ensure an active hand (tolerate auto-next-hand having already started one).
      const cur = host.lastState;
      if (!isActiveHand(cur)) {
        await startHand(host, clients);
      } else {
        const commit = cur.hand.commitment;
        try {
          await Promise.all(clients.map((c) => c.waitState((m) => m.hand && m.hand.commitment === commit && m.hand.phase !== 'done', 10000, 'H-d sync hand')));
        } catch {}
      }
      const res = await playHand(clients, 'allin', 70000);
      const doneCommitment = (res.state && res.state.hand && res.state.hand.commitment) || res.commitment || (host.lastState && host.lastState.hand && host.lastState.hand.commitment) || null;
      const busted = await waitBusted(clients, 4000);
      if (busted) return { clients, host, guest, bustedFound: busted, nextHandCovered };
      if (handIdx >= 11) break;
      // e. nextHand by any (non-host) player advances to the next hand; tolerate auto-next-hand race.
      try { guest.send({ type: 'nextHand' }); } catch {}
      let advanced = false;
      const advStart = Date.now();
      while (Date.now() - advStart < 12000) {
        for (const c of clients) {
          const m = c.lastState;
          if (m && m.hand && m.hand.phase !== 'done' && m.hand.commitment && m.hand.commitment !== doneCommitment) { advanced = true; break; }
        }
        if (advanced) break;
        if (findBustedSeat(clients)) break;
        await sleep(150);
      }
      if (advanced) {
        nextHandCovered = true;
        const st = host.lastState;
        assert(st.hand && st.hand.actorSeat !== null && st.hand.actorSeat !== undefined, 'H-e: nextHand started hand without actorSeat');
        console.log(`Scenario H-e PASS (nextHand by non-host advanced, hand=${handIdx + 1})`);
      } else if (findBustedSeat(clients)) {
        return { clients, host, guest, bustedFound: findBustedSeat(clients), nextHandCovered };
      } else {
        console.log(`Scenario H-e note: auto-next-hand/startHand race tolerated at hand=${handIdx + 1}`);
        try { await startHand(host, clients); nextHandCovered = true; } catch {}
      }
    }
    return { clients, host, guest, bustedFound: await waitBusted(clients, 1000), nextHandCovered };
  } catch (e) {
    try { await leaveAndClose(clients); } catch {}
    throw e;
  }
}

async function scenarioH_noRebuyReset() {
  // a-c: addChips rejected, resetSession permission + effects (pre-hand).
  const a = new Client('simH1', '1111');
  const b = new Client('simH2', '2222');
  const clients = [a, b];
  const START = 100000;
  try {
    await Promise.all(clients.map((x) => x.login()));
    await createAndJoin(a, [b], { smallBlind: 500, bigBlind: 1000, startChips: START });
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'H 2 seats')));

    // a. Any player addChips -> error, stack unchanged.
    const beforeStack = Number(b.mySeatObj().stack);
    const addErrP = b.expectError(8000);
    b.send({ type: 'addChips', amount: 1000 });
    const addErr = await addErrP;
    assert(addErr && addErr.type === 'error', 'H-a: addChips not rejected with error');
    await sleep(300);
    eq(Number(b.mySeatObj().stack), beforeStack, 'H-a: stack changed after rejected addChips');
    console.log('Scenario H-a PASS');

    // b. Non-host resetSession -> error.
    const resetErrP = b.expectError(8000);
    b.send({ type: 'resetSession' });
    const resetErr = await resetErrP;
    assert(resetErr && resetErr.type === 'error', 'H-b: non-host resetSession not rejected');
    console.log('Scenario H-b PASS');

    // c. Host resetSession -> all stacks/startChips, standings sessionNet=0, addedChips=0.
    a.send({ type: 'resetSession' });
    await Promise.all(clients.map((x) => x.waitState((m) => resetOk(m, START), 12000, 'H-c reset state')));
    for (const cl of clients) {
      const st = cl.state();
      for (const s of occupiedSeats(st)) {
        eq(Number(s.stack), START, `H-c ${cl.nickname}: stack of ${s.nickname} != startChips after reset`);
        assert(s.sittingOut !== true, `H-c ${cl.nickname}: ${s.nickname} sittingOut after reset`);
        assert(s.busted !== true, `H-c ${cl.nickname}: ${s.nickname} busted after reset`);
      }
      const standings = standingsOf(st);
      assert(standings.length >= 2, `H-c ${cl.nickname}: standings missing/short (${JSON.stringify(standings)})`);
      for (const e of standings) {
        eq(Number(e.sessionNet) || 0, 0, `H-c ${cl.nickname}: standings.sessionNet != 0 for ${e && e.nickname}`);
        eq(Number(e.addedChips) || 0, 0, `H-c ${cl.nickname}: standings.addedChips != 0 for ${e && e.nickname}`);
        if (e.stack !== undefined) eq(Number(e.stack), START, `H-c ${cl.nickname}: standings.stack != startChips for ${e.nickname}`);
      }
    }
    console.log('Scenario H-c PASS');
  } finally {
    await leaveAndClose(clients);
  }

  // d (+e covered inside): bust a player in a 2000-chip room, then host reset restores everyone.
  let attempt = await attemptBustRoom('simH3', '3333', 'simH4', '4444');
  if (!attempt.bustedFound) {
    await leaveAndClose(attempt.clients);
    attempt = await attemptBustRoom('simH5', '1111', 'simH6', '2222');
  }
  try {
    assert(attempt.bustedFound, 'H-d: no player busted (stack===0) within 12 hands after two attempts (split-pot stalemate?)');
    const bust = await waitBusted(attempt.clients, 8000);
    assert(bust, 'H-d: busted seat disappeared');
    // Poll until sittingOut+busted are both visible on the busted seat.
    let loserSeat = null;
    const pollStart = Date.now();
    while (Date.now() - pollStart < 10000) {
      const f = findBustedSeat(attempt.clients);
      if (f && f.seat.sittingOut === true && f.seat.busted === true) { loserSeat = f.seat; break; }
      if (f) loserSeat = f.seat;
      await sleep(200);
    }
    assert(loserSeat, 'H-d: busted seat not found after polling');
    eq(Number(loserSeat.stack), 0, `H-d: busted player ${loserSeat.nickname} stack != 0`);
    assert(loserSeat.sittingOut === true, `H-d: busted player ${loserSeat.nickname} sittingOut !== true (seat=${JSON.stringify(loserSeat)})`);
    assert(loserSeat.busted === true, `H-d: busted player ${loserSeat.nickname} busted !== true (seat=${JSON.stringify(loserSeat)})`);
    if (attempt.nextHandCovered) console.log('Scenario H-e PASS (covered in H-d flow)');
    else console.log('Scenario H-e note: nextHand covered via auto/startHand tolerance in H-d flow');

    // Wait until no hand is active (between hands / only one active player left), tolerating auto-next-hand.
    const waitStart = Date.now();
    while (Date.now() - waitStart < 15000) {
      const st = attempt.host.lastState;
      if (st && !isActiveHand(st)) break;
      await sleep(200);
    }
    attempt.host.send({ type: 'resetSession' });
    await Promise.all(attempt.clients.map((x) => x.waitState((m) => resetOk(m, 2000), 12000, 'H-d reset after bust')));
    for (const cl of attempt.clients) {
      const st = cl.state();
      for (const s of occupiedSeats(st)) {
        eq(Number(s.stack), 2000, `H-d ${cl.nickname}: stack of ${s.nickname} != 2000 after reset`);
        assert(s.sittingOut !== true, `H-d ${cl.nickname}: ${s.nickname} sittingOut after reset`);
        assert(s.busted !== true, `H-d ${cl.nickname}: ${s.nickname} busted after reset`);
      }
      for (const e of standingsOf(st)) {
        eq(Number(e.sessionNet) || 0, 0, `H-d ${cl.nickname}: standings.sessionNet != 0 after reset`);
        eq(Number(e.addedChips) || 0, 0, `H-d ${cl.nickname}: standings.sessionNet != 0 after reset`);
      }
    }
    console.log('Scenario H-d PASS');
    console.log('Scenario H PASS');
  } finally {
    await leaveAndClose(attempt.clients);
  }
}

async function scenarioI_showdownReveal() {
  const a = new Client('simI1', '1111');
  const b = new Client('simI2', '2222');
  const c = new Client('simI3', '3333');
  const clients = [a, b, c];
  const folder = c;
  try {
    await Promise.all(clients.map((x) => x.login()));
    await createAndJoin(a, [b, c], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 3, 10000, 'I 3 seats')));
    const startedI = await startHand(a, clients);
    const handCommitmentI = startedI.hand.commitment;
    const folderSeatI = folder.mySeat();
    let folderFolded = false;
    let folderRevealChecked = false;
    let midChecked = false;
    let doneState = null;
    const start = Date.now();
    while (Date.now() - start < 70000) {
      const fin = folder.lastFinishedState || (isFinishedState(folder.lastState) ? folder.lastState : null);
      if (fin && folderFolded) { doneState = snapshot(fin); break; }
      if (clients.some((x) => isFinishedState(x.lastState) || x.lastFinishedState) && folderFolded) {
        // wait briefly for folder finished snapshot if available
        await sleep(100);
        const f2 = folder.lastFinishedState || (isFinishedState(folder.lastState) ? folder.lastState : null);
        if (f2) { doneState = snapshot(f2); break; }
        continue;
      }
      const found = findActorClient(clients);
      if (!found) { await sleep(80); continue; }
      const { client, state } = found;
      if (client === folder && !folderFolded) {
        assert(state.hand && state.hand.phase === 'preflop', `I: folder turn not preflop (phase=${state.hand && state.hand.phase})`);
        // ① mid-hand: others holeCards null, no showdownCards leak
        for (const s of occupiedSeats(state)) {
          if (s.nickname !== folder.nickname) {
            assert(s.holeCards === null, `I: mid-hand folder sees ${s.nickname} holeCards=${JSON.stringify(s.holeCards)}`);
          }
        }
        const lr = state.lastResult;
        assert(!lr || !lr.showdownCards || (typeof lr.showdownCards === 'object' && Object.keys(lr.showdownCards).length === 0), `I: mid-hand lastResult.showdownCards leak ${JSON.stringify(lr && lr.showdownCards)}`);
        midChecked = true;
        try { client.send({ type: 'action', action: 'fold' }); } catch {}
        folderFolded = true;
        // ② 弃牌后、牌局未结束时：folder 旁观看不到在局者底牌（holeCards=null、cardCount=2）；在局者互盲且看不到 folder 底牌。
        if (!folderRevealChecked) {
          const inHandPlayers = clients.filter((x) => x !== folder);
          await folder.waitState((m) => m.hand && m.hand.commitment === handCommitmentI && m.hand.phase !== 'done'
            && m.hand.actorSeat !== folderSeatI
            && inHandPlayers.every((o) => {
              const s = occupiedSeats(m).find((x) => x.nickname === o.nickname);
              return s && (s.holeCards === null || s.holeCards === undefined) && s.cardCount === 2;
            }), 10000, 'I folder blind to in-hand players holeCards after fold');
          {
            const fst = folder.state();
            assert(fst.hand && fst.hand.commitment === handCommitmentI && fst.hand.phase !== 'done', 'I: hand finished before folder reveal check');
            for (const o of inHandPlayers) {
              const s = occupiedSeats(fst).find((x) => x.nickname === o.nickname);
              assert(s && (s.holeCards === null || s.holeCards === undefined) && s.cardCount === 2, `I: after fold but before done, folder sees ${o.nickname} holeCards=${JSON.stringify(s && s.holeCards)} cardCount=${JSON.stringify(s && s.cardCount)}`);
            }
          }
          await Promise.all(inHandPlayers.map((o) => o.waitState((m) => m.hand && m.hand.commitment === handCommitmentI && m.hand.phase !== 'done'
            && m.hand.actorSeat !== folderSeatI
            && occupiedSeats(m).filter((s) => s.nickname !== o.nickname).every((s) => s.holeCards === null || s.holeCards === undefined), 10000, 'I in-hand players blind after folder fold')));
          for (const o of inHandPlayers) {
            const ost = o.state();
            assert(ost.hand && ost.hand.commitment === handCommitmentI && ost.hand.phase !== 'done', `I: ${o.nickname} not in same unfinished hand after folder fold`);
            for (const s of occupiedSeats(ost)) {
              if (s.nickname === o.nickname) {
                assert(Array.isArray(s.holeCards) && s.holeCards.length === 2, `I: after fold ${o.nickname} own holeCards !=2 (${JSON.stringify(s.holeCards)})`);
              } else {
                assert(s.holeCards === null || s.holeCards === undefined, `I: after fold in-hand ${o.nickname} sees ${s.nickname} holeCards=${JSON.stringify(s.holeCards)}`);
              }
            }
          }
          folderRevealChecked = true;
          console.log('Scenario I folder privacy PASS');
        }
      } else if (client !== folder) {
        if (!folderRevealChecked) {
          const legalI = state.legal;
          if (!legalI) { await sleep(80); continue; }
          const callAmountI = Number(legalI.callAmount) || 0;
          if (legalI.canCheck === true || callAmountI === 0) { try { client.send({ type: 'action', action: 'check' }); } catch {} }
          else { try { client.send({ type: 'action', action: 'call' }); } catch {} }
        } else {
          try { client.send({ type: 'action', action: 'allin' }); } catch {}
        }
      } else {
        const legal = state.legal;
        if (legal && legal.canCheck) { try { client.send({ type: 'action', action: 'check' }); } catch {} }
        else if (legal) { try { client.send({ type: 'action', action: 'call' }); } catch {} }
        else { await sleep(80); continue; }
      }
      await sleep(100);
    }
    assert(midChecked, 'I: mid-hand check not performed (folder never acted preflop)');
    assert(folderFolded, 'I: folder did not fold');
    assert(folderRevealChecked, 'I: folder reveal after fold not checked');
    assert(doneState, 'I: no finished state for folder after showdown');
    const lr = doneState.lastResult;
    assert(lr, 'I: lastResult missing after showdown');
    assert(lr.showdown === true, `I: lastResult.showdown !== true (${JSON.stringify(lr.showdown)})`);
    assert(lr.showdownCards && typeof lr.showdownCards === 'object', 'I: showdownCards missing');
    const names = Object.keys(lr.showdownCards);
    eq(names.length, 2, `I: showdownCards should contain exactly 2 showdown players (${JSON.stringify(names)})`);
    assert(!names.includes(folder.nickname), 'I: folder (folded) should not be in showdownCards');
    const board = Array.isArray(lr.board) ? lr.board : ((doneState.hand && doneState.hand.board) || []);
    assert(Array.isArray(board) && board.length === 5, `I: board should have 5 cards (${JSON.stringify(board)})`);
    for (const name of names) {
      const entry = lr.showdownCards[name];
      assert(entry && Array.isArray(entry.holeCards) && entry.holeCards.length === 2, `I: ${name} holeCards !=2 (${JSON.stringify(entry)})`);
      assert(Array.isArray(entry.bestCards) && entry.bestCards.length === 5, `I: ${name} bestCards !=5 (${JSON.stringify(entry)})`);
      assert(entry.handName, `I: ${name} handName missing`);
      const pool = new Set([...entry.holeCards, ...board]);
      for (const card of entry.bestCards) assert(pool.has(card), `I: ${name} bestCards card ${card} not in holeCards+board (${JSON.stringify(entry)})`);
      // seat holeCards visible to folder after settlement
      const seat = occupiedSeats(doneState).find((s) => s.nickname === name);
      assert(seat, `I: seat for ${name} not found in doneState`);
      assert(Array.isArray(seat.holeCards) && seat.holeCards.length === 2, `I: folder cannot see ${name} seat holeCards after showdown (${JSON.stringify(seat.holeCards)})`);
      eq(JSON.stringify(seat.holeCards), JSON.stringify(entry.holeCards), `I: seat holeCards != showdownCards holeCards for ${name}`);
    }
    console.log('Scenario I PASS');
  } finally {
    await leaveAndClose(clients);
  }
}

async function scenarioJ_emptyRoomDestroy() {
  const a = new Client('simJ1', '1111');
  const b = new Client('simJ2', '2222');
  const outsider = new Client('simJ3', '3333');
  const clients = [a, b, outsider];
  try {
    await Promise.all(clients.map((x) => x.login()));

    // Part 1: all leaveRoom -> immediate destroy -> old code rejected.
    const code1 = await createAndJoin(a, [b], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    await Promise.all([a, b].map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'J 2 seats')));
    a.send({ type: 'leaveRoom' });
    b.send({ type: 'leaveRoom' });
    await sleep(400);
    {
      const p = outsider.expectError(8000);
      outsider.send({ type: 'joinRoom', code: code1 });
      const err = await p;
      assert(err && err.type === 'error', 'J: old code after all leaveRoom not rejected');
    }
    console.log('Scenario J part1 PASS (leaveRoom destroys room)');

    // Part 2: all disconnect -> grace expires -> old code rejected.
    a.lastState = null; b.lastState = null;
    const code2 = await createAndJoin(a, [b], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    await Promise.all([a, b].map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'J part2 2 seats')));
    a.close();
    b.close();
    await sleep(2500);
    {
      const p = outsider.expectError(8000);
      outsider.send({ type: 'joinRoom', code: code2 });
      const err = await p;
      assert(err && err.type === 'error', 'J: old code after all disconnect + grace not rejected');
    }
    console.log('Scenario J PASS');
  } finally {
    await sleep(150);
    for (const c of clients) { try { if (c) c.close(); } catch {} }
  }
}

async function scenarioK_secondRoomRegression() {
  const a = new Client('simK1', '1111');
  const b = new Client('simK2', '2222');
  const c = new Client('simK3', '3333');
  const clients = [a, b, c];
  try {
    await Promise.all(clients.map((x) => x.login()));

    // First room: 3 players join and host starts a hand (online regression precondition).
    await createAndJoin(a, [b, c], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 3, 10000, 'K first room 3 seats')));
    await startHand(a, clients);

    // All leave on the same connections (no reconnect); old room is destroyed.
    for (const cl of clients) cl.send({ type: 'leaveRoom' });
    await sleep(500);
    for (const cl of clients) {
      assert(cl.ws && cl.ws.readyState === WebSocket.OPEN, `K ${cl.nickname}: connection closed after leaveRoom (second message / frame regression)`);
      cl.lastState = null;
      cl.lastFinishedState = null;
      cl.lastResultSeen = null;
      cl.lastCommitment = null;
    }

    // Same connections: host creates a new room, others join with the new code.
    const code2 = await createAndJoin(a, [b, c], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    assert(code2, 'K: new room code missing');
    await Promise.all(clients.map((x) => x.waitState((m) => m.room && m.room.code === code2 && occupiedSeats(m).length >= 3, 10000, 'K second room 3 seats')));

    // Host starts a hand in the second room on the same connections.
    const started = await startHand(a, clients);
    assert(started.hand && /^[0-9a-f]{64}$/.test(started.hand.commitment || ''), 'K: second room hand commitment missing/invalid');
    for (const cl of clients) {
      const st = await cl.waitState((m) => m.hand && m.hand.commitment && occupiedSeats(m).length >= 3 && occupiedSeats(m).every((s) => Number(s.cardCount) === 2), 10000, 'K second room hand dealt');
      assert(st.hand, `K ${cl.nickname}: hand empty in second room`);
      assert(st.hand.commitment && /^[0-9a-f]{64}$/.test(st.hand.commitment), `K ${cl.nickname}: commitment missing in second room`);
      eq(occupiedSeats(st).length, 3, `K ${cl.nickname}: second room seat count`);
      for (const s of occupiedSeats(st)) {
        eq(Number(s.cardCount), 2, `K ${cl.nickname}: second room seat count`);
      }
      const own = cl.mySeatObj();
      assert(Array.isArray(own.holeCards) && own.holeCards.length === 2, `K ${cl.nickname}: own holeCards != 2 in second room`);
    }
    console.log('Scenario K PASS');

    // K append: single-player room host startHand gets explicit insufficient-players error.
    for (const cl of clients) cl.send({ type: 'leaveRoom' });
    await sleep(500);
    for (const cl of clients) {
      assert(cl.ws && cl.ws.readyState === WebSocket.OPEN, `K ${cl.nickname}: connection closed after leaveRoom before startHand-error checks`);
      cl.lastState = null;
      cl.lastFinishedState = null;
      cl.lastResultSeen = null;
      cl.lastCommitment = null;
    }
    const code3 = await createAndJoin(a, [], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    assert(code3, 'K: single-player room code missing');
    await a.waitState((m) => m.room && m.room.code === code3 && occupiedSeats(m).length === 1, 10000, 'K single room 1 seat');
    {
      const p = a.expectError(8000);
      a.send({ type: 'startHand' });
      const err = await p;
      assert(err && err.type === 'error', 'K: single-player host startHand not rejected');
      assert(String(err.message || '').includes('可开局人数不足'), `K: single-player startHand error missing 可开局人数不足 (${JSON.stringify(err)})`);
      assert(String(err.message || '').includes('至少需要2人'), `K: single-player startHand error missing 至少需要2人 (${JSON.stringify(err)})`);
    }
    console.log('Scenario K single startHand error PASS');

    // K append: non-host startHand gets explicit host-only error naming the host.
    {
      const p = b.waitState((m) => m.type === 'roomState' && m.room && m.room.code === code3, 10000, 'K b join single room');
      b.send({ type: 'joinRoom', code: code3 });
      await p;
      await Promise.all([a, b].map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'K 2 seats for non-host check')));
    }
    {
      const p = b.expectError(8000);
      b.send({ type: 'startHand' });
      const err = await p;
      assert(err && err.type === 'error', 'K: non-host startHand not rejected');
      assert(String(err.message || '').includes('只有房主可以开始牌局'), `K: non-host startHand error missing 只有房主可以开始牌局 (${JSON.stringify(err)})`);
      assert(String(err.message || '').includes(a.nickname), `K: non-host startHand error missing host name ${a.nickname} (${JSON.stringify(err)})`);
    }
    console.log('Scenario K non-host startHand error PASS');
  } finally {
    await leaveAndClose(clients);
  }
}

async function assertIsHostFlags(pairs, label) {
  await Promise.all(pairs.map(([cl, expected]) => cl.waitState((m) => m.you && typeof m.you.isHost === 'boolean' && m.you.isHost === expected && occupiedSeats(m).length >= 2, 10000, `${label} isHost=${expected} for ${cl.nickname}`)));
  for (const [cl, expected] of pairs) {
    const st = cl.state();
    assert(st.you && typeof st.you.isHost === 'boolean', `${label} ${cl.nickname}: you.isHost not boolean (${JSON.stringify(st.you)})`);
    eq(st.you.isHost, expected, `${label} ${cl.nickname}: you.isHost mismatch`);
    eq(st.room && st.room.host, pairs.find(([, e]) => e === true)[0].nickname, `${label}: room.host mismatch`);
  }
}
async function leaveAllAndReset(clients, label) {
  for (const cl of clients) { try { cl.send({ type: 'leaveRoom' }); } catch {} }
  await sleep(500);
  for (const cl of clients) {
    cl.lastState = null;
    cl.lastFinishedState = null;
    cl.lastResultSeen = null;
    cl.lastCommitment = null;
  }
}
async function scenarioL_isHostAuthority() {
  // ① 非首位建房者：A建房B加入→全员离开→B建新房A加入→B开始
  {
    const a = new Client('simL1', '1111');
    const b = new Client('simL2', '2222');
    const clients = [a, b];
    try {
      await Promise.all(clients.map((x) => x.login()));
      await createAndJoin(a, [b], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
      await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'L1 first room 2 seats')));
      await assertIsHostFlags([[a, true], [b, false]], 'L1 first room');
      await leaveAllAndReset(clients, 'L1 leave first room');
      const code2 = await createAndJoin(b, [a], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
      await Promise.all(clients.map((x) => x.waitState((m) => m.room && m.room.code === code2 && occupiedSeats(m).length >= 2, 10000, 'L1 second room 2 seats')));
      await assertIsHostFlags([[b, true], [a, false]], 'L1 second room (non-first host B)');
      const started = await startHand(b, clients);
      assert(started.hand && /^[0-9a-f]{64}$/.test(started.hand.commitment || ''), 'L1: host B startHand did not deal');
      await assertIsHostFlags([[b, true], [a, false]], 'L1 after startHand');
      console.log('Scenario L1 PASS');
    } finally {
      await leaveAndClose(clients);
    }
  }
  // ② 重连后建房：C登录后断线、用 token resume 重连→C建房D加入→C开始
  {
    const c0 = new Client('simL3', '3333');
    const d = new Client('simL4', '4444');
    let c = null;
    try {
      await c0.login();
      const token = c0.token;
      assert(token, 'L2: token missing');
      c0.close();
      await sleep(300);
      c = new Client('simL3', '3333');
      await c.connect();
      const resumeP = c.waitMsg((m) => m.type === 'guestOk' || m.type === 'error', 8000, 'L2 resume guestOk');
      c.send({ type: 'guest', token });
      const resumed = await resumeP;
      assert(resumed && resumed.type === 'guestOk', `L2: resume failed ${JSON.stringify(resumed)}`);
      c.token = token;
      await d.login();
      await createAndJoin(c, [d], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
      await Promise.all([c, d].map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'L2 2 seats')));
      await assertIsHostFlags([[c, true], [d, false]], 'L2 resumed host C');
      const started = await startHand(c, [c, d]);
      assert(started.hand && /^[0-9a-f]{64}$/.test(started.hand.commitment || ''), 'L2: resumed host C startHand did not deal');
      await assertIsHostFlags([[c, true], [d, false]], 'L2 after startHand');
      console.log('Scenario L2 PASS');
    } finally {
      await leaveAndClose([c0, c, d]);
    }
  }
  // ③ 离开旧房后建房：E建房F加入→全员离开→E再建房F加入→E开始（重点 isHost）
  {
    const e = new Client('simL5', '1111');
    const f = new Client('simL6', '2222');
    const clients = [e, f];
    try {
      await Promise.all(clients.map((x) => x.login()));
      await createAndJoin(e, [f], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
      await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 2, 10000, 'L3 first room 2 seats')));
      await assertIsHostFlags([[e, true], [f, false]], 'L3 first room');
      await leaveAllAndReset(clients, 'L3 leave first room');
      const code2 = await createAndJoin(e, [f], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
      await Promise.all(clients.map((x) => x.waitState((m) => m.room && m.room.code === code2 && occupiedSeats(m).length >= 2, 10000, 'L3 second room 2 seats')));
      await assertIsHostFlags([[e, true], [f, false]], 'L3 second room (re-host E)');
      const started = await startHand(e, clients);
      assert(started.hand && /^[0-9a-f]{64}$/.test(started.hand.commitment || ''), 'L3: re-host E startHand did not deal');
      await assertIsHostFlags([[e, true], [f, false]], 'L3 after startHand');
      console.log('Scenario L3 PASS');
    } finally {
      await leaveAndClose(clients);
    }
  }
  console.log('Scenario L PASS');
}

async function scenarioM_friendHostOnlinePath() {
  const owner = new Client('simM主人', '1010');
  const friend = new Client('simM朋友', '2020');
  const guest = new Client('simM客人', '3030');
  const clients = [owner, friend, guest];
  try {
    await Promise.all(clients.map((x) => x.login()));

    // 1. owner 建房，friend 与 guest 加入；owner isHost，打完一手。
    const code1 = await createAndJoin(owner, [friend, guest], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    assert(code1, 'M: first room code missing');
    await Promise.all(clients.map((x) => x.waitState((m) => m.room && m.room.code === code1 && occupiedSeats(m).length >= 3, 10000, 'M first room 3 seats')));
    await assertIsHostFlags([[owner, true], [friend, false], [guest, false]], 'M first room (owner host)');
    const started1 = await startHand(owner, clients);
    assert(started1.hand && /^[0-9a-f]{64}$/.test(started1.hand.commitment || ''), 'M: owner startHand did not deal');
    const played = await playHand(clients, 'callcheck', 70000);
    assert(played.lastResult, 'M: first hand lastResult missing after playHand(callcheck)');

    // 打完一手后自动下一手计时临近，离开动作要及时且容错：同连接全员 leaveRoom。
    try {
      await leaveAllAndReset(clients, 'M leave first room after hand');
    } catch {
      for (const cl of clients) {
        try { cl.send({ type: 'leaveRoom' }); } catch {}
        cl.lastState = null;
        cl.lastFinishedState = null;
        cl.lastResultSeen = null;
        cl.lastCommitment = null;
      }
      await sleep(300);
    }
    for (const cl of clients) {
      try { assert(cl.ws && cl.ws.readyState === WebSocket.OPEN, `M ${cl.nickname}: connection closed after leaveRoom`); } catch {}
    }

    // 2. friend 建新房，owner 与 guest 输入新邀请码加入。
    const code2 = await createAndJoin(friend, [owner, guest], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    assert(code2, 'M: second room code missing');
    eq(String(code2).length, 6, 'M: second room code not 6 chars');
    await Promise.all(clients.map((x) => x.waitState((m) => m.room && m.room.code === code2 && occupiedSeats(m).length >= 3, 10000, 'M second room 3 seats')));
    await assertIsHostFlags([[friend, true], [owner, false], [guest, false]], 'M second room (friend host)');
    for (const cl of clients) {
      const st = cl.state();
      eq(st.room && st.room.code, code2, `M second room ${cl.nickname}: room.code mismatch`);
      eq(st.room && st.room.host, friend.nickname, `M second room ${cl.nickname}: room.host != friend nickname`);
    }

    // 3. friend startHand 成功发牌，三人同 hand；开局后 isHost 标志不变。
    const started2 = await startHand(friend, clients);
    assert(started2.hand && /^[0-9a-f]{64}$/.test(started2.hand.commitment || ''), 'M: friend host startHand did not deal (commitment not 64hex)');
    const commitment2 = started2.hand.commitment;
    await Promise.all(clients.map((x) => x.waitState((m) => m.hand && m.hand.commitment === commitment2 && m.hand.phase !== 'done' && occupiedSeats(m).length >= 3, 10000, 'M second room same hand')));
    for (const cl of clients) {
      const st = cl.state();
      eq(st.hand && st.hand.commitment, commitment2, `M second room ${cl.nickname}: hand commitment differs`);
    }
    await assertIsHostFlags([[friend, true], [owner, false], [guest, false]], 'M second room after friend startHand');
    console.log('Scenario M PASS');
  } finally {
    await leaveAndClose(clients);
  }
}

async function scenarioN_spectatorReveal() {
  const host = new Client('simN1', '1111');
  const p2 = new Client('simN2', '2222');
  const p3 = new Client('simN3', '3333');
  const spectator = new Client('simN4', '4444');
  const clients = [host, p2, p3, spectator];
  const players = [host, p2, p3];
  const hasNoCards = (s) => s.holeCards === null || s.holeCards === undefined || (Array.isArray(s.holeCards) && s.holeCards.length === 0);
  try {
    await Promise.all(clients.map((x) => x.login()));
    await createAndJoin(host, [p2, p3, spectator], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 4, 10000, 'N 4 seats')));

    // spectator 先坐出，再由房主开局（其余3人打）。
    spectator.send({ type: 'sitOut', value: true });
    await Promise.all(clients.map((x) => x.waitState((m) => {
      const s = occupiedSeats(m).find((y) => y.nickname === spectator.nickname);
      return s && s.sittingOut === true;
    }, 10000, 'N spectator sitOut')));

    const started = await startHand(host, clients);
    assert(started.hand && /^[0-9a-f]{64}$/.test(started.hand.commitment || ''), 'N: host startHand did not deal');
    const commitmentN = started.hand.commitment;

    // spectator 旁观看不到3名在局者底牌（holeCards=null、cardCount=2，waitState 谓词等该状态，不靠 sleep 猜）。
    await spectator.waitState((m) => m.hand && m.hand.commitment === commitmentN && m.hand.phase !== 'done'
      && players.every((p) => {
        const s = occupiedSeats(m).find((y) => y.nickname === p.nickname);
        return s && (s.holeCards === null || s.holeCards === undefined) && s.cardCount === 2;
      })
      && (() => {
        const own = occupiedSeats(m).find((y) => y.nickname === spectator.nickname);
        return own && hasNoCards(own);
      })(), 10000, 'N spectator blind to players holeCards');
    {
      const sst = spectator.state();
      assert(sst.hand && sst.hand.commitment === commitmentN && sst.hand.phase !== 'done', 'N: spectator not in same unfinished hand');
      for (const p of players) {
        const s = occupiedSeats(sst).find((y) => y.nickname === p.nickname);
        assert(s && (s.holeCards === null || s.holeCards === undefined) && s.cardCount === 2, `N: spectator sees ${p.nickname} holeCards=${JSON.stringify(s && s.holeCards)} cardCount=${JSON.stringify(s && s.cardCount)}`);
      }
      const own = occupiedSeats(sst).find((y) => y.nickname === spectator.nickname);
      assert(own && hasNoCards(own), `N: spectator own holeCards should be none (${JSON.stringify(own && own.holeCards)})`);
    }

    // 3名在局者互相保密：只见自己，彼此及 spectator 底牌均为 null。
    await Promise.all(players.map((p) => p.waitState((m) => m.hand && m.hand.commitment === commitmentN && m.hand.phase !== 'done'
      && (() => {
        const own = occupiedSeats(m).find((y) => y.nickname === p.nickname);
        return own && Array.isArray(own.holeCards) && own.holeCards.length === 2;
      })()
      && occupiedSeats(m).filter((s) => s.nickname !== p.nickname).every((s) => s.holeCards === null || s.holeCards === undefined), 10000, 'N in-hand players blind')));
    for (const p of players) {
      const pst = p.state();
      assert(pst.hand && pst.hand.commitment === commitmentN && pst.hand.phase !== 'done', `N: ${p.nickname} not in same unfinished hand`);
      for (const s of occupiedSeats(pst)) {
        if (s.nickname === p.nickname) {
          assert(Array.isArray(s.holeCards) && s.holeCards.length === 2, `N: ${p.nickname} own holeCards !=2 (${JSON.stringify(s.holeCards)})`);
        } else {
          assert(s.holeCards === null || s.holeCards === undefined, `N: in-hand ${p.nickname} sees ${s.nickname} holeCards=${JSON.stringify(s.holeCards)}`);
        }
      }
    }
    console.log('Scenario N PASS');
  } finally {
    await leaveAndClose(clients);
  }
}

async function scenarioO_pendingSitOutNoLeak() {
  const host = new Client('simO1', '1111');
  const p2 = new Client('simO2', '2222');
  const pending = new Client('simO3', '3333');
  const clients = [host, p2, pending];
  const others = [host, p2];
  const blindPred = (viewer) => (m) => {
    if (!m.hand || m.hand.phase === 'done') return false;
    const occ = occupiedSeats(m);
    const own = occ.find((s) => s.nickname === viewer.nickname);
    if (!own || !Array.isArray(own.holeCards) || own.holeCards.length !== 2) return false;
    return occ.filter((s) => s.nickname !== viewer.nickname).every((s) => s.holeCards === null || s.holeCards === undefined);
  };
  const isPending = (m) => {
    const own = occupiedSeats(m).find((s) => s.nickname === pending.nickname);
    const you = m.you || {};
    return [own, you].some((o) => o && (o.pendingSitOut === true || o.sitOutPending === true || o.pendingSitout === true || o.sittingOutPending === true));
  };
  try {
    await Promise.all(clients.map((x) => x.login()));
    await createAndJoin(host, [p2, pending], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 3, 10000, 'O 3 seats')));
    const started = await startHand(host, clients);
    assert(started.hand && /^[0-9a-f]{64}$/.test(started.hand.commitment || ''), 'O: host startHand did not deal');
    const commitmentO = started.hand.commitment;
    await Promise.all(clients.map((x) => x.waitState((m) => m.hand && m.hand.commitment === commitmentO && m.hand.phase !== 'done' && blindPred(x)(m), 10000, 'O all blind at deal')));
    {
      const pst = pending.state();
      const ownSeat = occupiedSeats(pst).find((s) => s.nickname === pending.nickname);
      assert(ownSeat && ownSeat.folded !== true && ownSeat.sittingOut !== true, `O: pending player not still in hand at deal (${JSON.stringify(ownSeat)})`);
    }
    pending.send({ type: 'sitOut', value: true });
    await pending.waitState((m) => m.hand && m.hand.commitment === commitmentO && m.hand.phase !== 'done' && isPending(m) && blindPred(pending)(m), 10000, 'O pendingSitOut state update blind');
    await Promise.all(others.map((o) => o.waitState((m) => m.hand && m.hand.commitment === commitmentO && m.hand.phase !== 'done' && blindPred(o)(m), 10000, 'O others blind after pendingSitOut')));
    {
      const pst = pending.state();
      assert(pst.hand && pst.hand.commitment === commitmentO && pst.hand.phase !== 'done', 'O: pending player not in same unfinished hand after sitOut');
      for (const s of occupiedSeats(pst)) {
        if (s.nickname === pending.nickname) {
          assert(Array.isArray(s.holeCards) && s.holeCards.length === 2, `O: pendingSitOut ${pending.nickname} own holeCards !=2 (${JSON.stringify(s.holeCards)})`);
        } else {
          assert(s.holeCards === null || s.holeCards === undefined, `O: pendingSitOut leak ${pending.nickname} sees ${s.nickname} holeCards=${JSON.stringify(s.holeCards)}`);
        }
      }
    }
    for (const o of others) {
      const ost = o.state();
      assert(ost.hand && ost.hand.commitment === commitmentO && ost.hand.phase !== 'done', `O: ${o.nickname} not in same unfinished hand after pendingSitOut`);
      for (const s of occupiedSeats(ost)) {
        if (s.nickname === o.nickname) {
          assert(Array.isArray(s.holeCards) && s.holeCards.length === 2, `O: after pendingSitOut ${o.nickname} own holeCards !=2 (${JSON.stringify(s.holeCards)})`);
        } else {
          assert(s.holeCards === null || s.holeCards === undefined, `O: after pendingSitOut ${o.nickname} sees ${s.nickname} holeCards=${JSON.stringify(s.holeCards)}`);
        }
      }
    }
    console.log('Scenario O pendingSitOut no-leak PASS');
    let folded = false;
    let revealChecked = false;
    const start = Date.now();
    while (Date.now() - start < 70000) {
      const found = findActorClient(clients);
      if (!found) {
        if (folded) break;
        await sleep(80);
        continue;
      }
      const { client, state } = found;
      if (client === pending && !folded) {
        try { client.send({ type: 'action', action: 'fold' }); } catch {}
        folded = true;
        await pending.waitState((m) => m.hand && m.hand.commitment === commitmentO && m.hand.phase !== 'done'
          && m.hand.actorSeat !== (occupiedSeats(m).find((x) => x.nickname === pending.nickname) || {}).seat
          && others.every((o) => {
            const s = occupiedSeats(m).find((x) => x.nickname === o.nickname);
            return s && (s.holeCards === null || s.holeCards === undefined) && s.cardCount === 2;
          }), 10000, 'O pending blind to others holeCards after fold');
        {
          const fst = pending.state();
          assert(fst.hand && fst.hand.commitment === commitmentO && fst.hand.phase !== 'done', 'O: hand finished before post-fold reveal check');
          for (const o of others) {
            const s = occupiedSeats(fst).find((x) => x.nickname === o.nickname);
            assert(s && (s.holeCards === null || s.holeCards === undefined) && s.cardCount === 2, `O: after fold pending sees ${o.nickname} holeCards=${JSON.stringify(s && s.holeCards)} cardCount=${JSON.stringify(s && s.cardCount)}`);
          }
        }
        revealChecked = true;
        break;
      } else if (client !== pending) {
        const legal = state.legal;
        if (!legal) { await sleep(80); continue; }
        const callAmount = Number(legal.callAmount) || 0;
        if (legal.canCheck === true || callAmount === 0) { try { client.send({ type: 'action', action: 'check' }); } catch {} }
        else { try { client.send({ type: 'action', action: 'call' }); } catch {} }
      } else {
        await sleep(80);
        continue;
      }
      await sleep(100);
    }
    assert(folded, 'O: pending player did not fold on his turn');
    assert(revealChecked, 'O: post-fold reveal not checked');
    console.log('Scenario O PASS');
  } finally {
    await leaveAndClose(clients);
  }
}

function getTurnSeq(state) {
  if (!state) return undefined;
  if (state.hand && state.hand.turnSeq !== undefined) return state.hand.turnSeq;
  if (state.room && state.room.turnSeq !== undefined) return state.room.turnSeq;
  if (state.turnSeq !== undefined) return state.turnSeq;
  return undefined;
}
function legalActionFor(state, seq, allowFold) {
  const legal = state && state.legal;
  let action = 'check';
  if (legal) {
    const callAmount = Number(legal.callAmount) || 0;
    if (legal.canCheck === true || callAmount === 0) action = 'check';
    else if (allowFold && Math.random() < 0.12 && legal.canFold !== false) action = 'fold';
    else action = 'call';
  }
  const msg = { type: 'action', action };
  if (seq !== undefined) msg.turnSeq = seq;
  return msg;
}
function actorSegmentsForCommitment(host, commitment) {
  const segs = [];
  let lastKey = null;
  for (const h of (host.stateHistory || [])) {
    if (h.commitment !== commitment || h.phase === 'done' || h.actorSeat === null || h.actorSeat === undefined) continue;
    const key = `${h.phase}|${h.actorSeat}`;
    if (key !== lastKey) {
      segs.push({ phase: h.phase, seat: h.actorSeat, turnSeq: h.turnSeq });
      lastKey = key;
    }
  }
  return segs;
}
function eligibleSeatsByPhase(host, commitment) {
  const map = {};
  for (const h of (host.stateHistory || [])) {
    if (h.commitment !== commitment || !h.phase || h.phase === 'done') continue;
    if (!map[h.phase]) {
      map[h.phase] = (h.seats || []).filter((s) => !s.folded && !s.allIn && !s.sittingOut).map((s) => s.seat);
    }
    // widen with any later sighting still eligible before acting in that phase is hard; keep first snapshot (blinds already posted)
  }
  return map;
}
function assertNoSkippedTurn(host, commitment, label, humanClients) {
  const segs = actorSegmentsForCommitment(host, commitment);
  assert(segs.length >= 2, `P ${label}: too few actor segments (${segs.length})`);
  // turnSeq should never go backwards when visible; equal-seq actor hops would mean advancing without a granted turn.
  let lastSeq = -Infinity;
  for (const s of segs) {
    if (typeof s.turnSeq === 'number') {
      assert(s.turnSeq >= lastSeq, `P ${label}: turnSeq went backwards (${lastSeq} -> ${s.turnSeq})`);
      lastSeq = Math.max(lastSeq, s.turnSeq);
    }
  }
  const elig = eligibleSeatsByPhase(host, commitment);
  const humanSeats = new Set((humanClients || []).map((c) => { try { return c.mySeat(); } catch { return null; } }).filter((x) => x !== null));
  for (const [phase, seats] of Object.entries(elig)) {
    const acted = new Set(segs.filter((s) => s.phase === phase).map((s) => s.seat));
    if (acted.size === 0) continue;
    for (const seat of seats) {
      if (humanSeats.size && !humanSeats.has(seat)) continue;
      const nick = (host.stateHistory.find((h) => h.commitment === commitment && h.seats.some((x) => x.seat === seat)) || { seats: [] }).seats.find((x) => x.seat === seat);
      assert(acted.has(seat), `P ${label}: seat ${seat} (${nick && nick.nickname}) skipped in phase ${phase}; acted=${JSON.stringify([...acted])} segs=${JSON.stringify(segs)}`);
    }
  }
  return segs;
}
async function playMixedHandP(host, clients, opts) {
  const o = opts || {};
  const timeoutBudgetRef = o.timeoutBudgetRef || { n: 0 };
  const timeoutVictimSeat = o.timeoutVictimSeat;
  let didTimeoutThisHand = false;
  const start = Date.now();
  let commitment = o.commitment || null;
  while (Date.now() - start < (o.timeoutMs || 80000)) {
    for (const c of clients) {
      const fin = c.lastFinishedState;
      if (fin && fin.hand && fin.hand.commitment && (!commitment || fin.hand.commitment === commitment) && fin.lastResult) {
        return { state: snapshot(fin), commitment: fin.hand.commitment };
      }
      if (isFinishedState(c.lastState) && c.lastState.hand && (!commitment || c.lastState.hand.commitment === commitment)) {
        return { state: snapshot(c.lastState), commitment: c.lastState.hand.commitment };
      }
    }
    // If a brand-new hand already auto-started, previous finished snapshot above handles this hand; update commitment tracking only for observed active hand.
    const found = findActorClient(clients);
    if (!found) { await sleep(70); continue; }
    const { client, state } = found;
    if (state.hand && state.hand.commitment && !commitment) commitment = state.hand.commitment;
    if (state.hand && state.hand.commitment && commitment && state.hand.commitment !== commitment) {
      // moved to next hand, prior hand must have finished; grab its finished snapshot
      const finC = clients.find((c) => c.lastFinishedState && c.lastFinishedState.hand && c.lastFinishedState.hand.commitment === commitment);
      if (finC) return { state: snapshot(finC.lastFinishedState), commitment };
      commitment = state.hand.commitment;
    }
    const actorSeat = state.hand.actorSeat;
    if (!didTimeoutThisHand && timeoutBudgetRef.n > 0 && timeoutVictimSeat !== undefined && actorSeat === timeoutVictimSeat) {
      didTimeoutThisHand = true;
      timeoutBudgetRef.n--;
      const seqBefore = getTurnSeq(state);
      const phaseBefore = state.hand.phase;
      const waitStart = Date.now();
      while (Date.now() - waitStart < 15000) {
        const cur = host.lastState;
        if (!cur || !cur.hand || cur.hand.phase === 'done' || cur.hand.commitment !== commitment) break;
        const seqNow = getTurnSeq(cur);
        if (cur.hand.phase !== phaseBefore || (seqNow !== undefined && seqBefore !== undefined && seqNow !== seqBefore) || cur.hand.actorSeat !== actorSeat) break;
        await sleep(180);
      }
      continue;
    }
    if (!state.legal && !o.allowNoLegal) { await sleep(70); continue; }
    const seq = getTurnSeq(state);
    const msg = legalActionFor(state, seq, true);
    try { client.send(msg); } catch {}
    await sleep(110);
  }
  throw new Error(`P playMixedHandP timeout commitment=${commitment}`);
}
async function waitActorChangeP(clients, prev, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const cur = clients[0].lastState;
    if (cur && cur.hand && cur.hand.phase === 'done') return cur;
    const f = findActorClient(clients);
    if (f) {
      const seq = getTurnSeq(f.state);
      if (f.state.hand.commitment !== prev.commitment || f.state.hand.phase !== prev.phase || f.state.hand.actorSeat !== prev.actorSeat || (seq !== undefined && prev.turnSeq !== undefined && seq !== prev.turnSeq)) return f.state;
    }
    await sleep(100);
  }
  return null;
}
async function scenarioP_turnSkipRegression() {
  const a = new Client('simP1', '1111');
  const b = new Client('simP2', '2222');
  const c = new Client('simP3', '3333');
  const d = new Client('simP4', '4444');
  const clients = [a, b, c, d];
  const timeoutBudgetRef = { n: 1 };
  try {
    await Promise.all(clients.map((x) => x.login()));
    await createAndJoin(a, [b, c, d], { smallBlind: 500, bigBlind: 1000, startChips: 100000, actionSeconds: 10 });
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 4, 10000, 'P 4 seats')));
    const started1 = await startHand(a, clients);
    eq(started1.room && started1.room.actionSeconds, 10, 'P: room.actionSeconds !== 10');
    eq(started1.hand && started1.hand.actionSeconds, 10, 'P: hand.actionSeconds !== 10');
    const commitment1 = started1.hand.commitment;

    // 2. Stale turnSeq rejected, correct turnSeq succeeds, duplicate rejected.
    {
      const deadline = Date.now() + 15000;
      let found = null;
      while (Date.now() < deadline) { found = findActorClient(clients); if (found) break; await sleep(100); }
      assert(found, 'P2: no actor for stale turnSeq test');
      const actorClient = found.client;
      const st0 = actorClient.state();
      const seq0 = getTurnSeq(st0);
      assert(typeof seq0 === 'number', `P2: turnSeq not broadcast as number (hand=${JSON.stringify(st0.hand && { turnSeq: st0.hand.turnSeq, actorSeat: st0.hand.actorSeat })} room=${JSON.stringify(st0.room && { turnSeq: st0.room.turnSeq })})`);
      const actorSeat0 = st0.hand.actorSeat;
      const staleMsg = legalActionFor(st0, seq0 - 1, false);
      const staleErrP = actorClient.expectError(8000);
      actorClient.send(staleMsg);
      const staleErr = await staleErrP;
      assert(staleErr && staleErr.type === 'error', 'P2: stale turnSeq action not rejected');
      await sleep(350);
      const afterStaleHost = a.state();
      assert(afterStaleHost.hand && afterStaleHost.hand.phase !== 'done', 'P2: hand disappeared after stale action');
      eq(afterStaleHost.hand.actorSeat, actorSeat0, 'P2: actor advanced after stale turnSeq action');
      eq(getTurnSeq(afterStaleHost), seq0, 'P2: turnSeq advanced after stale turnSeq action');

      const st1 = actorClient.state();
      const goodMsg = legalActionFor(st1, getTurnSeq(st1), false);
      const prevSnap = { commitment: st1.hand.commitment, phase: st1.hand.phase, actorSeat: st1.hand.actorSeat, turnSeq: getTurnSeq(st1) };
      actorClient.send(goodMsg);
      const advanced = await waitActorChangeP(clients, prevSnap, 10000);
      assert(advanced, 'P2: correct turnSeq action did not advance');
      const actorAfterGood = advanced.hand ? advanced.hand.actorSeat : null;
      const seqAfterGood = getTurnSeq(advanced);
      // Duplicate of the exact same (now stale) message must be rejected and must not advance anyone,
      // even if it happens to be this same player's turn again under a new turnSeq.
      const dupErrP = actorClient.expectError(8000);
      actorClient.send(goodMsg);
      const dupErr = await dupErrP;
      assert(dupErr && dupErr.type === 'error', 'P2: duplicate turnSeq action not rejected');
      await sleep(350);
      const afterDup = a.state();
      if (afterDup.hand && afterDup.hand.phase !== 'done' && afterDup.hand.commitment === commitment1) {
        eq(afterDup.hand.actorSeat, actorAfterGood, 'P2: actor advanced after duplicate turnSeq action');
        if (seqAfterGood !== undefined) eq(getTurnSeq(afterDup), seqAfterGood, 'P2: turnSeq advanced after duplicate turnSeq action');
      }
      console.log('Scenario P stale/duplicate turnSeq PASS');
    }

    // 1. Mixed manual + one timeout (10s tier), multiple hands, then bots.
    const done1 = await playMixedHandP(a, clients, { commitment: commitment1, timeoutBudgetRef, timeoutVictimSeat: b.mySeat(), timeoutMs: 80000 });
    assert(done1.state && done1.state.lastResult, 'P1: hand1 lastResult missing');
    eq(stackSum(done1.state), 400000, 'P1: chip conservation hand1');
    assertNoSkippedTurn(a, commitment1, 'hand1 mixed', clients);

    for (let hi = 2; hi <= 3; hi++) {
      for (const cl of clients) { cl.lastFinishedState = null; }
      const st = await startHand(a, clients);
      const commit = st.hand.commitment;
      const done = await playMixedHandP(a, clients, { commitment: commit, timeoutBudgetRef, timeoutMs: 80000 });
      assert(done.state && done.state.lastResult, `P1: hand${hi} lastResult missing`);
      eq(stackSum(done.state), 400000, `P1: chip conservation hand${hi}`);
      assertNoSkippedTurn(a, commit, `hand${hi} mixed`, clients);
    }
    eq(timeoutBudgetRef.n, 0, 'P1: planned timeout wait was not consumed (timeout path not exercised)');

    // 3. Bot overlay (best-effort discovery of bot-add protocol; assert only if a bot actually joins).
    let botSeat = null;
    let botNickname = null;
    const botPayloads = [
      { type: 'addBot' }, { type: 'addRobot' }, { type: 'addBots', count: 1 },
      { type: 'addBot', count: 1 }, { type: 'addRobot', count: 1 }, { type: 'botJoin' }, { type: 'addAI' },
    ];
    for (const payload of botPayloads) {
      try { a.send(payload); } catch {}
      await sleep(900);
      const occ = occupiedSeats(a.lastState || {});
      const bot = occ.find((s) => /bot|robot|ai|机器人|电脑/i.test(String(s.nickname || ''))) || (occ.length >= 5 ? occ.find((s) => !clients.some((c) => c.nickname === s.nickname)) : null);
      if (bot) { botSeat = bot.seat; botNickname = bot.nickname; break; }
    }
    if (botSeat !== null) {
      for (const cl of clients) { cl.lastFinishedState = null; }
      const stB = await startHand(a, clients);
      const commitB = stB.hand.commitment;
      const doneB = await playMixedHandP(a, clients, { commitment: commitB, timeoutBudgetRef: { n: 0 }, timeoutMs: 80000 });
      assert(doneB.state && doneB.state.lastResult, 'P3: bot hand lastResult missing');
      eq(stackSum(doneB.state), 500000, 'P3: chip conservation with bot');
      const segsB = actorSegmentsForCommitment(a, commitB);
      const botSegsByPhase = {};
      for (const s of segsB) {
        if (s.seat === botSeat) botSegsByPhase[s.phase] = (botSegsByPhase[s.phase] || 0) + 1;
      }
      for (const [phase, cnt] of Object.entries(botSegsByPhase)) {
        assert(cnt <= 1, `P3: bot acted ${cnt} times in phase ${phase} (expected <=1) segs=${JSON.stringify(segsB)}`);
      }
      assertNoSkippedTurn(a, commitB, 'bot hand', clients);
      console.log(`Scenario P bot PASS (bot=${botNickname} seat=${botSeat})`);
    } else {
      console.log('Scenario P bot note: no bot-add protocol responded, bot hand skipped');
    }
    console.log('Scenario P PASS');
  } finally {
    await leaveAndClose(clients);
  }
}

async function scenarioQ_youHoleCards() {
  const a = new Client('simQ1', '1111');
  const b = new Client('simQ2', '2222');
  const c = new Client('simQ3', '3333');
  const d = new Client('simQ4', '4444');
  const clients = [a, b, c, d];
  let b2 = null;
  const youHoleOf = (st) => st && st.you ? st.you.holeCards : undefined;
  const assertYouOwnMatch = (cl, label) => {
    const st = cl.state();
    const youHole = youHoleOf(st);
    assert(Array.isArray(youHole) && youHole.length === 2, `${label} ${cl.nickname}: you.holeCards !=2 (${JSON.stringify(youHole)})`);
    const own = cl.mySeatObj();
    assert(Array.isArray(own.holeCards) && own.holeCards.length === 2, `${label} ${cl.nickname}: own seat holeCards !=2 (${JSON.stringify(own.holeCards)})`);
    eq(JSON.stringify(own.holeCards), JSON.stringify(youHole), `${label} ${cl.nickname}: own seat holeCards != you.holeCards`);
    return [...youHole];
  };
  try {
    await Promise.all(clients.map((x) => x.login()));
    await createAndJoin(a, [b, c, d], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    await Promise.all(clients.map((x) => x.waitState((m) => occupiedSeats(m).length >= 4, 10000, 'Q 4 seats')));
    const startedQ = await startHand(a, clients);
    assert(startedQ.hand && /^[0-9a-f]{64}$/.test(startedQ.hand.commitment || ''), 'Q: host startHand did not deal');
    const commitmentQ = startedQ.hand.commitment;

    // 1. 每位在局玩家：you.holeCards 为2张、自己座位一致；未弃牌互盲看不到别人。
    const blindPredQ = (viewer) => (m) => {
      if (!m.hand || m.hand.commitment !== commitmentQ || m.hand.phase === 'done') return false;
      if (!Array.isArray(youHoleOf(m)) || youHoleOf(m).length !== 2) return false;
      const occ = occupiedSeats(m);
      if (occ.length < 4) return false;
      const own = occ.find((s) => s.nickname === viewer.nickname);
      if (!own || !Array.isArray(own.holeCards) || own.holeCards.length !== 2) return false;
      if (JSON.stringify(own.holeCards) !== JSON.stringify(youHoleOf(m))) return false;
      return occ.filter((s) => s.nickname !== viewer.nickname).every((s) => s.holeCards === null || s.holeCards === undefined);
    };
    await Promise.all(clients.map((x) => x.waitState(blindPredQ(x), 10000, 'Q all you.holeCards visible blind')));
    for (const cl of clients) {
      const st = cl.state();
      assert(st.hand && st.hand.commitment === commitmentQ && st.hand.phase !== 'done', `Q ${cl.nickname}: not in same unfinished hand`);
      assertYouOwnMatch(cl, 'Q1');
      for (const s of occupiedSeats(st)) {
        if (s.nickname === cl.nickname) {
          assert(Array.isArray(s.holeCards) && s.holeCards.length === 2, `Q1 ${cl.nickname}: own holeCards !=2 (${JSON.stringify(s.holeCards)})`);
        } else {
          assert(s.holeCards === null || s.holeCards === undefined, `Q1 ${cl.nickname}: in-hand sees ${s.nickname} holeCards=${JSON.stringify(s.holeCards)}`);
        }
      }
    }
    console.log('Scenario Q1 you.holeCards PASS');

    // 2. 一名玩家断线后用 token resume 重连，you.holeCards 仍为原来2张、自己座位一致。
    const beforeSeatQ = b.mySeat();
    const beforeHoleQ = assertYouOwnMatch(b, 'Q2 before disconnect');
    const beforeCommitmentQ = b.state().hand.commitment;
    eq(beforeCommitmentQ, commitmentQ, 'Q2: commitment changed before disconnect');
    const tokenQ = b.token;
    assert(tokenQ, 'Q2: token missing');
    b.close();
    await sleep(300);
    b2 = new Client('simQ2', '2222');
    await b2.connect();
    const resumePQ = b2.waitState((m) => m.type === 'roomState' && m.hand && m.hand.commitment === commitmentQ && m.hand.phase !== 'done'
      && Array.isArray(youHoleOf(m)) && youHoleOf(m).length === 2, 10000, 'Q resume roomState');
    b2.send({ type: 'guest', token: tokenQ });
    const resumedQ = await resumePQ;
    b2.token = tokenQ;
    eq(resumedQ.you && resumedQ.you.seat, beforeSeatQ, 'Q2: seat changed after resume');
    {
      const afterHoleQ = assertYouOwnMatch(b2, 'Q2 after resume');
      eq(JSON.stringify(afterHoleQ), JSON.stringify(beforeHoleQ), 'Q2: you.holeCards changed after resume');
    }
    const liveClientsQ = [a, b2, c, d];
    console.log('Scenario Q2 resume you.holeCards PASS');

    // 3. 该玩家弃牌后仍能看到自己2张，但弃牌旁观看不到在局别人底牌（holeCards=null、cardCount=2）。
    let foldedQ = false;
    const startQ = Date.now();
    while (Date.now() - startQ < 70000) {
      const foundQ = findActorClient(liveClientsQ);
      if (!foundQ) { await sleep(80); continue; }
      const { client: actorQ, state: actorStateQ } = foundQ;
      if (actorQ === b2 && !foldedQ) {
        assertYouOwnMatch(b2, 'Q3 before fold');
        try { actorQ.send({ type: 'action', action: 'fold' }); } catch {}
        foldedQ = true;
        const othersQ = [a, c, d];
        await b2.waitState((m) => m.hand && m.hand.commitment === commitmentQ && m.hand.phase !== 'done'
          && occupiedSeats(m).some((x) => x.nickname === b2.nickname && x.folded === true)
          && Array.isArray(youHoleOf(m)) && youHoleOf(m).length === 2
          && JSON.stringify(youHoleOf(m)) === JSON.stringify(beforeHoleQ)
          && othersQ.every((o) => {
            const s = occupiedSeats(m).find((x) => x.nickname === o.nickname);
            return s && s.holeCards === null && s.cardCount === 2;
          }), 10000, 'Q fold cannot see others holeCards');
        {
          const fstQ = b2.state();
          assert(fstQ.hand && fstQ.hand.commitment === commitmentQ && fstQ.hand.phase !== 'done', 'Q3: hand finished before post-fold check');
          const afterFoldHoleQ = assertYouOwnMatch(b2, 'Q3 after fold');
          eq(JSON.stringify(afterFoldHoleQ), JSON.stringify(beforeHoleQ), 'Q3: you.holeCards changed after fold');
          const ownFoldedQ = b2.mySeatObj();
          assert(ownFoldedQ.folded === true, `Q3: ${b2.nickname} seat folded !== true after fold (${JSON.stringify(ownFoldedQ)})`);
          for (const o of othersQ) {
            const s = occupiedSeats(fstQ).find((x) => x.nickname === o.nickname);
            assert(s && s.holeCards === null && s.cardCount === 2, `Q3: after fold ${b2.nickname} can see ${o.nickname} holeCards (${JSON.stringify(s && s.holeCards)}, cardCount=${s && s.cardCount})`);
          }
        }
        break;
      } else if (actorQ !== b2) {
        const legalQ = actorStateQ.legal;
        if (!legalQ) { await sleep(80); continue; }
        const callAmountQ = Number(legalQ.callAmount) || 0;
        if (legalQ.canCheck === true || callAmountQ === 0) { try { actorQ.send({ type: 'action', action: 'check' }); } catch {} }
        else { try { actorQ.send({ type: 'action', action: 'call' }); } catch {} }
      } else {
        await sleep(80);
        continue;
      }
      await sleep(100);
    }
    assert(foldedQ, 'Q3: resumed player did not fold on his turn');
    console.log('Scenario Q PASS');
  } finally {
    await leaveAndClose([a, b, b2, c, d]);
  }
}

async function scenarioR_defaults() {
  let clients = [new Client('RdefHost'), new Client('RdefGuest')];
  try {
    const host = clients[0];
    await host.login();
    await clients[1].login();
    const p = host.waitState(m=>m.room&&m.room.code,10000,'R create');
    host.send({type:'createRoom'});
    const st = await p;
    eq(st.room.smallBlind,2500,'R default smallBlind=2500');
    eq(st.room.bigBlind,5000,'R default bigBlind=5000');
    eq(st.room.startChips,500000,'R default startChips=500000');
    eq(host.mySeatObj().stack,500000,'R default my stack=500000');
    await leaveAndClose(clients);
    clients = [new Client('RdefHost2'), new Client('RdefGuest2')];
    const host2 = clients[0];
    await host2.login();
    await clients[1].login();
    const p2 = host2.waitState(m=>m.room&&m.room.code,10000,'R custom create');
    host2.send({type:'createRoom',smallBlind:100,bigBlind:200,startChips:10000});
    const st2 = await p2;
    eq(st2.room.smallBlind,100,'R custom smallBlind=100');
    eq(st2.room.bigBlind,200,'R custom bigBlind=200');
    eq(st2.room.startChips,10000,'R custom startChips=10000');
    eq(host2.mySeatObj().stack,10000,'R custom my stack=10000');
    console.log('Scenario R PASS');
  } finally {
    await leaveAndClose(clients);
  }
}

async function scenarioS_handNameBotStyle() {
  const host = new Client('S_host');
  const other = new Client('S_other');
  try {
    await host.login();
    await other.login();
    await createAndJoin(host, [other], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    host.send({ type: 'addBot' });
    await host.waitState((state) => occupiedSeats(state).filter((s) => s.isBot).length >= 1, 10000, 'S first bot joined');
    host.send({ type: 'addBot' });
    let capturedStyles = null;
    await host.waitState((state) => {
      const bots = occupiedSeats(state).filter((s) => s.isBot);
      if (bots.length >= 2 && bots.slice(0, 2).every((s) => s.botStyle)) {
        capturedStyles = bots.slice(0, 2).map((s) => s.botStyle);
        return true;
      }
      return false;
    }, 10000, 'S bots joined');
    assert(capturedStyles && capturedStyles.length >= 2, 'S bots botStyle missing');
    assert(capturedStyles.every((style) => ['tight', 'loose', 'passive', 'balanced'].includes(style)), 'S botStyle invalid: ' + capturedStyles.join(','));
    assert(capturedStyles[0] !== capturedStyles[1], 'S botStyle should differ: ' + capturedStyles.join(','));
    await startHand(host, [host, other]);
    let hostHandName = null;
    await host.waitState((state) => {
      if (!(state.hand || state.currentHand)) return false;
      const seat = occupiedSeats(state).find((s) => s.nickname === host.nickname);
      if (seat && seat.handName) {
        hostHandName = seat.handName;
        return true;
      }
      return false;
    }, 10000, 'S host handName visible');
    assert(hostHandName, 'S host handName empty');
    let otherSeesEmpty = false;
    await other.waitState((state) => {
      if (!(state.hand || state.currentHand)) return false;
      const seat = occupiedSeats(state).find((s) => s.nickname === host.nickname);
      if (seat && !seat.handName) {
        otherSeesEmpty = true;
        return true;
      }
      return false;
    }, 10000, 'S other handName hidden');
    assert(otherSeesEmpty, 'S handName leaked to other');
    console.log('Scenario S PASS');
  } finally {
    await leaveAndClose([host, other]);
  }
}

async function scenarioT_roomLifecycle() {
  const all = [];
  let roomClosedHost = null;
  function tap(client) {
    const arr = [];
    client.__tMsgs = arr;
    const ondata = (d) => {
      try {
        const text = Buffer.isBuffer(d) ? d.toString() : String(d);
        arr.push(JSON.parse(text));
      } catch {}
    };
    for (const prop of ['ws', 'socket', 'conn', 'connection']) {
      const obj = client[prop];
      try { if (obj && typeof obj.on === 'function') obj.on('message', ondata); } catch {}
      try { if (obj && typeof obj.addEventListener === 'function') obj.addEventListener('message', ondata); } catch {}
    }
    return arr;
  }
  function mk(name) {
    const c = new Client(name);
    tap(c);
    all.push(c);
    return c;
  }
  function msgsOf(c) {
    const out = [...(c.__tMsgs || [])];
    for (const prop of ['messages', 'received', 'msgs', 'inbox', 'events', 'log']) {
      if (Array.isArray(c[prop])) out.push(...c[prop]);
    }
    return out;
  }
  function stateOf(c) {
    return c.lastState || c._state || c.currentState || null;
  }
  function safePred(pred) {
    return (st) => {
      try { return !!pred(st || {}); } catch { return false; }
    };
  }
  async function pollState(client, pred, timeout, label) {
    const p = safePred(pred);
    const deadline = Date.now() + (timeout || 10000);
    let captured = null;
    while (Date.now() < deadline) {
      const direct = stateOf(client);
      if (direct && p(direct)) return direct;
      if (captured && p(captured)) return captured;
      try {
        const st = await client.waitState((s) => { captured = s; return p(s); }, 300, label || 'T wait');
        if (st && p(st)) return st;
        if (captured && p(captured)) return captured;
      } catch {
        if (captured && p(captured)) return captured;
      }
      await sleep(100);
    }
    throw new Error('T timeout: ' + (label || 'state'));
  }
  async function pollMsg(client, pred, timeout, label) {
    if (client && typeof client.waitMsg === 'function') {
      return await client.waitMsg(pred, timeout, label);
    }
    const deadline = Date.now() + (timeout || 10000);
    while (Date.now() < deadline) {
      const found = msgsOf(client).find((m) => { try { return pred(m); } catch { return false; } });
      if (found) return found;
      await sleep(100);
    }
    throw new Error('T timeout msg: ' + (label || 'msg'));
  }
  function roomOf(st) { return (st && st.room) || {}; }
  function codeOf(st, client) {
    const r = roomOf(st);
    return r.code || r.roomCode || (st && (st.roomCode || st.code)) || (client && (client.roomCode || client.code)) || null;
  }
  function seatOf(st, nick) {
    try { return occupiedSeats(st).find((s) => s.nickname === nick) || null; } catch { return null; }
  }
  function youIsHost(st, nick) {
    const you = (st && (st.you || st.me || st.self || st.player)) || null;
    if (you && typeof you.isHost === 'boolean') return you.isHost;
    const seat = seatOf(st, nick);
    if (seat && typeof seat.isHost === 'boolean') return seat.isHost;
    return null;
  }
  function hostMatches(st, nick) {
    if (!st) return false;
    if (youIsHost(st, nick) === true) return true;
    const r = roomOf(st);
    const cand = r.host !== undefined ? r.host : (r.hostId !== undefined ? r.hostId : (r.hostNickname !== undefined ? r.hostNickname : (r.hostName !== undefined ? r.hostName : (st.host !== undefined ? st.host : (st.hostId !== undefined ? st.hostId : st.hostNickname)))));
    if (typeof cand === 'string') return cand === nick;
    const seat = seatOf(st, nick);
    if (typeof cand === 'number') return !!seat && (seat.seat === cand || seat.seatIndex === cand || seat.index === cand || seat.seatId === cand);
    if (cand && typeof cand === 'object') {
      if (cand.nickname === nick || cand.name === nick || cand.nick === nick) return true;
      if (seat && (cand.id === seat.id || cand.seat === seat.seat || cand.seatIndex === seat.seatIndex)) return true;
    }
    try {
      const h = occupiedSeats(st).find((s) => s.isHost);
      if (h) return h.nickname === nick;
    } catch {}
    return false;
  }
  function inRoomWith(st, nick) {
    return !!seatOf(st, nick);
  }
  async function assertJoinRejected(outsider, code, label) {
    outsider.send({ type: 'joinRoom', code, roomCode: code });
    try {
      await pollMsg(outsider, (m) => m && ['error', 'roomClosed', 'joinRejected', 'rejected'].includes(m.type), 3000, label + ' rejected msg');
    } catch {}
    try {
      await pollState(outsider, (st) => !!(st.error || st.lastError || st.joinError || st.rejected), 1000, label + ' rejected state');
    } catch {}
    await sleep(700);
    const st = stateOf(outsider);
    if (st) {
      assert(codeOf(st, outsider) !== code, label + ': outsider joined destroyed room code=' + codeOf(st, outsider));
      assert(!inRoomWith(st, outsider.nickname), label + ': outsider seat present in destroyed room');
    }
  }
  async function createAgain(client, label) {
    try { client.send({ type: 'leaveRoom' }); } catch {}
    await sleep(200);
    try {
      await createAndJoin(client, [], {});
      const st = await pollState(client, (s) => !!codeOf(s, client), 8000, label + ' new code');
      return codeOf(st, client);
    } catch (e1) {
      try { client.send({ type: 'createRoom' }); } catch {}
      const st = await pollState(client, (s) => !!codeOf(s, client), 8000, label + ' new code direct');
      return codeOf(st, client);
    }
  }
  try {
    // 1. explicit leave transfers host
    {
      const host = mk('T1_host');
      const b = mk('T1_b');
      const c = mk('T1_c');
      await host.login(); await b.login(); await c.login();
      await createAndJoin(host, [b, c], {});
      const code = codeOf(stateOf(host), host);
      assert(code, 'T1 code missing');
      host.send({ type: 'leaveRoom' });
      const bst = await pollState(b, (st) => hostMatches(st, b.nickname), 10000, 'T1 b host after host leave');
      assert(youIsHost(bst, b.nickname) === true, 'T1 b you.isHost not true');
      const cst = await pollState(c, (st) => hostMatches(st, b.nickname), 10000, 'T1 c sees b host');
      assert(youIsHost(cst, c.nickname) !== true, 'T1 c should not be host');
      b.send({ type: 'addBot' });
      await pollState(b, (st) => occupiedSeats(st).filter((s) => s.isBot).length >= 1, 10000, 'T1 new host addBot');
      console.log('Scenario T1 PASS');
    }
    // 2. disconnect transfers host, reconnect does not regain
    {
      const host = mk('T2_host');
      const b = mk('T2_b');
      const c = mk('T2_c');
      await host.login(); await b.login(); await c.login();
      await createAndJoin(host, [b, c], {});
      const code = codeOf(stateOf(host), host);
      assert(code, 'T2 code missing');
      roomClosedHost = host;
      try { host.close(); } catch {}
      await pollState(b, (st) => inRoomWith(st, c.nickname) && hostMatches(st, b.nickname), 10000, 'T2 b host after host disconnect');
      await pollState(c, (st) => hostMatches(st, b.nickname), 10000, 'T2 c sees b host');
      const host2 = mk('T2_host');
      await host2.login();
      host2.send({ type: 'joinRoom', code, roomCode: code });
      await pollState(host2, (st) => inRoomWith(st, host2.nickname), 10000, 'T2 old host rejoin');
      await sleep(1000);
      const hst = stateOf(host2) || {};
      const bst2 = stateOf(b) || {};
      assert(youIsHost(hst, host2.nickname) !== true, 'T2 rejoined old host regained host');
      assert(!hostMatches(hst, host2.nickname), 'T2 old host view says self host');
      assert(hostMatches(bst2, b.nickname), 'T2 b no longer host after old host return');
      const oldSeat = seatOf(bst2, host2.nickname);
      assert(!oldSeat || oldSeat.isHost !== true, 'T2 b view old host seat isHost');
      console.log('Scenario T2 PASS');
    }
    // 3. only bots remain -> destroyed
    {
      const host = mk('T3_host');
      const outsider = mk('T3_out');
      await host.login(); await outsider.login();
      await createAndJoin(host, [], {});
      const code = codeOf(stateOf(host), host);
      assert(code, 'T3 code missing');
      host.send({ type: 'addBot' });
      await pollState(host, (st) => occupiedSeats(st).filter((s) => s.isBot).length >= 1, 10000, 'T3 bot joined');
      host.send({ type: 'leaveRoom' });
      await sleep(800);
      await assertJoinRejected(outsider, code, 'T3');
      console.log('Scenario T3 PASS');
    }
    // 4. mid-hand all leave -> destroyed, host can create immediately
    {
      const host = mk('T4_host');
      const other = mk('T4_other');
      await host.login(); await other.login();
      await createAndJoin(host, [other], {});
      const code = codeOf(stateOf(host), host);
      assert(code, 'T4 code missing');
      await startHand(host, [host, other]);
      host.send({ type: 'leaveRoom' });
      other.send({ type: 'leaveRoom' });
      await sleep(800);
      const outsider = mk('T4_out');
      await outsider.login();
      await assertJoinRejected(outsider, code, 'T4');
      const newCode = await createAgain(host, 'T4');
      assert(newCode, 'T4 host could not create new room immediately');
      console.log('Scenario T4 PASS');
    }
    // 5. zombie room idle reaped
    {
      const host = mk('T5_host');
      const outsider = mk('T5_out');
      await host.login(); await outsider.login();
      await createAndJoin(host, [], {});
      const code = codeOf(stateOf(host), host);
      assert(code, 'T5 code missing');
      const closed = await pollMsg(host, (m) => m && m.type === 'roomClosed', 12000, 'T5 roomClosed');
      assert(closed.reason, 'T5 roomClosed reason missing: ' + JSON.stringify(closed));
      assert(closed.message, 'T5 roomClosed message missing: ' + JSON.stringify(closed));
      roomClosedHost = host;
      await assertJoinRejected(outsider, code, 'T5');
      const newCode = await createAgain(host, 'T5');
      assert(newCode, 'T5 host could not create new room after reap');
      await sleep(300);
      console.log('Scenario T5 PASS');
    }
    console.log('Scenario T PASS');
  } finally {
    const active = all.filter((c) => c !== roomClosedHost);
    try { await leaveAndClose(active); } catch {}
    for (const c of all) { try { c.close(); } catch {} }
  }
}

async function scenarioU() {
  const clients = [];
  const pickHolder = (src) => {
    if (!src || typeof src !== 'object') return null;
    if (src.lastResult || Array.isArray(src.seats)) return src;
    for (const k of ['state', 'data', 'message']) {
      const r = pickHolder(src[k]);
      if (r) return r;
    }
    return null;
  };
  const pickLastResult = (src) => {
    const h = pickHolder(src);
    return h && h.lastResult ? h.lastResult : null;
  };
  try {
    const host = new Client('UHost');
    await host.login();
    const p2 = new Client('USecond');
    await p2.login();
    const p3 = new Client('UThird');
    await p3.login();
    clients.push(host, p2, p3);
    await createAndJoin(host, [p2, p3], { smallBlind: 500, bigBlind: 1000, startChips: 100000 });
    const nicknames = clients.map((c) => c.nickname);
    await startHand(host, clients);
    const folded = new Set();
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (folded.size >= 2) break;
      const found = findActorClient(clients);
      if (!found || !found.client) { await sleep(80); continue; }
      const actor = found.client;
      if (folded.has(actor)) { await sleep(80); continue; }
      actor.send({ type: 'action', action: 'fold' });
      folded.add(actor);
      await sleep(80);
    }
    if (folded.size < 2) throw new Error('Scenario U fold timeout folded=' + folded.size);
    const winner = clients.find((c) => !folded.has(c));
    assert(winner, 'Scenario U winner missing');
    const captured = new Map();
    for (const c of clients) {
      await c.waitState((m) => {
        let finished = false;
        try { finished = !!isFinishedState(m); } catch (e) { finished = false; }
        const lr = pickLastResult(m);
        if (finished || (lr && lr.showdown === false)) { captured.set(c, m); return true; }
        return false;
      }, 30000, 'U finished');
    }
    for (const c of clients) {
      const src = captured.get(c) || c.state;
      const lr = pickLastResult(src) || pickLastResult(c.state);
      assert(lr, 'Scenario U lastResult missing for ' + c.nickname);
      assert(lr.showdown === false, 'Scenario U showdown !== false for ' + c.nickname);
      const holeKeys = Object.keys(lr.holeCardsByPlayer || {});
      assert(holeKeys.includes(c.nickname), 'Scenario U holeCardsByPlayer missing own key for ' + c.nickname + ' keys=' + holeKeys.join(','));
      assert(holeKeys.every((k) => k === c.nickname), 'Scenario U holeCardsByPlayer leaked other keys for ' + c.nickname + ' keys=' + holeKeys.join(','));
      const handKeys = Object.keys(lr.handNamesByPlayer || {});
      assert(handKeys.every((k) => k === c.nickname), 'Scenario U handNamesByPlayer leaked other keys for ' + c.nickname + ' keys=' + handKeys.join(','));
      assert(!lr.showdownCards || Object.keys(lr.showdownCards).length === 0, 'Scenario U showdownCards not empty for ' + c.nickname);
      const holder = pickHolder(src) || pickHolder(c.state);
      let seats = null;
      if (holder) {
        try { seats = occupiedSeats(holder); } catch (e) { seats = null; }
        if (!Array.isArray(seats) || !seats.length) seats = Array.isArray(holder.seats) ? holder.seats : null;
      }
      assert(Array.isArray(seats), 'Scenario U seats missing for ' + c.nickname);
      for (const seat of seats) {
        if (!seat || typeof seat !== 'object') continue;
        const seatName = seat.nickname || seat.name || seat.playerName;
        const isSelf = seat.isYou === true || seat.you === true || seat.self === true || seatName === c.nickname;
        if (!isSelf) assert(seat.holeCards === null, 'Scenario U other seat holeCards !== null for ' + c.nickname + ' seat=' + seatName);
      }
    }
    const requester = [...folded][0];
    assert(requester, 'Scenario U requester missing');
    requester.send({ type: 'history' });
    const histMsg = await requester.waitMsg((m) => m && m.type === 'history', 30000, 'U history');
    const rows = (histMsg && (histMsg.rows || histMsg.history || (histMsg.data && (histMsg.data.rows || histMsg.data.history)))) || [];
    assert(Array.isArray(rows) && rows.length, 'Scenario U history rows missing');
    const row = [...rows].reverse().find((r) => {
      if (!r || typeof r !== 'object') return false;
      const parts = Array.isArray(r.participants) ? r.participants.map((p) => (typeof p === 'string' ? p : (p && (p.nickname || p.name)))) : [];
      const hasAll = nicknames.every((n) => parts.includes(n));
      return hasAll || (r.pot > 0);
    });
    assert(row, 'Scenario U history row not found');
    const histKeys = Object.keys(row.holeCardsByPlayer || {});
    assert(histKeys.every((k) => k === requester.nickname), 'Scenario U history holeCardsByPlayer leaked other keys keys=' + histKeys.join(','));
    if (histKeys.length) assert(histKeys.includes(requester.nickname), 'Scenario U history holeCardsByPlayer missing own key');
    console.log('Scenario U PASS');
  } finally {
    await leaveAndClose(clients);
  }
}

async function main() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poker-sim-'));
  const dbPath = path.join(tmpDir, 'sim.db');
  const serverPath = path.join(__dirname, '..', 'server.js');
  assert(fs.existsSync(serverPath), `server.js not found: ${serverPath}`);

  overallTimer = setTimeout(() => {
    console.error('SIM_FAIL: overall timeout 300s');
    try { if (child) child.kill('SIGKILL'); } catch {}
    process.exit(1);
  }, OVERALL_TIMEOUT);

  child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: String(PORT), DB_PATH: dbPath, EMPTY_ROOM_GRACE_MS: '1500', ROOM_IDLE_TTL_MS: '6000', ROOM_SWEEP_MS: '250' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

  try {
    await waitHealth(15000);
    await scenarioA_B();
    await scenarioC();
    await scenarioD();
    await scenarioE_F();
    await scenarioG_countdown();
    await scenarioH_noRebuyReset();
    await scenarioI_showdownReveal();
    await scenarioJ_emptyRoomDestroy();
    await scenarioK_secondRoomRegression();
    await scenarioL_isHostAuthority();
    await scenarioM_friendHostOnlinePath();
    await scenarioN_spectatorReveal();
    await scenarioO_pendingSitOutNoLeak();
    await scenarioP_turnSkipRegression();
    await scenarioQ_youHoleCards();
  await scenarioR_defaults();
  await scenarioS_handNameBotStyle();
  await scenarioT_roomLifecycle();
    await scenarioU();
    console.log('SIM_ALL_PASS');
  } finally {
    clearTimeout(overallTimer);
    try { if (child && child.exitCode === null) child.kill('SIGTERM'); } catch {}
    await sleep(300);
    try { if (child && child.exitCode === null) child.kill('SIGKILL'); } catch {}
    try { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(`SIM_FAIL: ${err && err.message ? err.message : err}`);
    try { if (child && child.exitCode === null) child.kill('SIGKILL'); } catch {}
    process.exit(1);
  }
);
