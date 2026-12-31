const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const zlib = require('zlib');

const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const poker = require('./poker.js');
const { evaluate, createHand, legalActions, applyAction } = poker;
const PORT = parseInt(process.env.PORT || '18089', 10);
const DB_PATH_RAW = process.env.DB_PATH || './data/poker.db';
const DB_PATH = path.isAbsolute(DB_PATH_RAW) ? DB_PATH_RAW : path.resolve(process.cwd(), DB_PATH_RAW);
const MAX_FRAME = 64 * 1024;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const BOT_NAMES = ['机器人·阿强', '机器人·小美', '机器人·大牛', '机器人·阿花', '机器人·老K', '机器人·小亮', '机器人·阿哲', '机器人·小雪'];
const BOT_STYLES = ['tight', 'loose', 'passive', 'balanced'];
const BOT_STYLE_PARAMS = {
  tight: { callLoose: -6, raiseFreq: 0.6, foldLow: 52, foldMid: 38 },
  loose: { callLoose: 8, raiseFreq: 1.3, foldLow: 28, foldMid: 20 },
  passive: { callLoose: 3, raiseFreq: 0.3, foldLow: 38, foldMid: 28 },
  balanced: { callLoose: 0, raiseFreq: 1, foldLow: 45, foldMid: 30 }
};
function botStyleForName(nickname) {
  const idx = BOT_NAMES.indexOf(nickname);
  return BOT_STYLES[(idx >= 0 ? idx : 0) % BOT_STYLES.length];
}
function liveHandName(hole, board) {
  if (!hole || hole.length < 2) return null;
  if (board && board.length >= 3) {
    try {
      const r = evaluate(hole.concat(board));
      if (r && r.name) return r.name;
    } catch (e) {}
    return null;
  }
  const r1 = hole[0] % 13 + 2;
  const r2 = hole[1] % 13 + 2;
  const hi = Math.max(r1, r2);
  const label = (r) => r === 14 ? 'A' : r === 13 ? 'K' : r === 12 ? 'Q' : r === 11 ? 'J' : String(r);
  const suited = Math.floor(hole[0] / 13) === Math.floor(hole[1] / 13);
  if (r1 === r2) return '一对' + label(r1);
  const lo = Math.min(r1, r2);
  return '高牌' + label(hi);
}
const EMPTY_ROOM_GRACE_MS = (() => { const v = parseInt(process.env.EMPTY_ROOM_GRACE_MS || '60000', 10); return Number.isFinite(v) && v >= 0 ? v : 60000; })();
const ROOM_IDLE_TTL_MS = (() => { const v = parseInt(process.env.ROOM_IDLE_TTL_MS || '1800000', 10); return Number.isFinite(v) && v >= 0 ? v : 1800000; })();
const ROOM_SWEEP_MS = (() => { const v = parseInt(process.env.ROOM_SWEEP_MS || '30000', 10); return Number.isFinite(v) && v > 0 ? v : 30000; })();
const DESTROYED_CODE_TTL_MS = (() => { const v = parseInt(process.env.DESTROYED_CODE_TTL_MS || '86400000', 10); return Number.isFinite(v) && v >= 0 ? v : 86400000; })();
const MAX_ROOMS = (() => { const v = parseInt(process.env.MAX_ROOMS || '200', 10); return Number.isFinite(v) && v > 0 ? v : 200; })();

const DB_RETENTION_DAYS = (() => { const v = parseInt(process.env.DB_RETENTION_DAYS || '90', 10); return Number.isFinite(v) && v >= 0 ? v : 90; })();
const DB_CLEANUP_MS = (() => { const v = parseInt(process.env.DB_CLEANUP_MS || String(6 * 60 * 60 * 1000), 10); return Number.isFinite(v) && v > 0 ? v : 6 * 60 * 60 * 1000; })();
const MAX_CLIENTS = (() => { const v = parseInt(process.env.MAX_CLIENTS || '500', 10); return Number.isFinite(v) && v > 0 ? v : 500; })();

const destroyedCodes = new Map();
function touchRoom(room) { if (room) room.lastActivityAt = now(); }
function pruneDestroyedCodes() {
  const cutoff = now() - DESTROYED_CODE_TTL_MS;
  for (const [c, t] of destroyedCodes) { if (t <= cutoff) destroyedCodes.delete(c); }
  while (destroyedCodes.size > 10000) { const first = destroyedCodes.keys().next().value; if (first === undefined) break; destroyedCodes.delete(first); }
}
function sweepRooms() {
  pruneDestroyedCodes();
  for (const room of Array.from(rooms.values())) {
    if (!rooms.has(room.code)) continue;
    if (!room.createdAt) room.createdAt = now();
    if (!room.lastActivityAt) room.lastActivityAt = room.createdAt;
    if (!hasOnlineHuman(room)) maybeScheduleEmptyDestroy(room);
    if (ROOM_IDLE_TTL_MS > 0 && now() - room.lastActivityAt >= ROOM_IDLE_TTL_MS) {
      if (!room.handActive || !hasOnlineHuman(room)) destroyRoom(room, 'idle');
    }
  }
}
function log(...a) { try { console.log(new Date().toISOString(), ...a); } catch (_) {} }
function logError(tag, e) { try { const msg = e && e.stack ? String(e.stack).slice(0, 2000) : (e && e.message ? String(e.message).slice(0, 2000) : String(e).slice(0, 2000)); console.error(new Date().toISOString(), String(tag || 'error'), msg); } catch (_) { try { console.error(tag, e); } catch (_) {} } }

function now() { return Date.now(); }
function sha256Hex(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function isInt(v) { return typeof v === 'number' && Number.isInteger(v); }
function errMsg(e) { return (e && e.message) ? String(e.message) : '服务器错误'; }
try { fs.mkdirSync(path.dirname(DB_PATH), { recursive: true }); } catch (_) {}
const db = new DatabaseSync(DB_PATH);
try { db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;'); } catch (e) { try { logError('pragma', e); } catch (_) { try { console.error(e); } catch (_) {} } }
db.exec(`
CREATE TABLE IF NOT EXISTS users (nickname TEXT PRIMARY KEY, pin_hash TEXT, salt TEXT, hands INT DEFAULT 0, net INT DEFAULT 0, biggest_pot INT DEFAULT 0, created_at INT);
CREATE TABLE IF NOT EXISTS hand_history (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INT, room_code TEXT, summary TEXT);
CREATE TABLE IF NOT EXISTS chip_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INT, room_code TEXT, nickname TEXT, amount INT, kind TEXT);
`);
const stmtGetUser = db.prepare('SELECT * FROM users WHERE nickname=?');
const stmtInsertUser = db.prepare('INSERT INTO users(nickname,pin_hash,salt,hands,net,biggest_pot,created_at) VALUES(?,?,?,0,0,0,?)');
const stmtUpdateUser = db.prepare('UPDATE users SET hands=hands+?, net=net+?, biggest_pot=MAX(biggest_pot,?) WHERE nickname=?');
const stmtInsertHistory = db.prepare('INSERT INTO hand_history(ts,room_code,summary) VALUES(?,?,?)');
const stmtInsertChip = db.prepare('INSERT INTO chip_log(ts,room_code,nickname,amount,kind) VALUES(?,?,?,?,?)');

db.exec(`CREATE TABLE IF NOT EXISTS hand_viewers (
  hand_id INTEGER NOT NULL, guest TEXT NOT NULL, label TEXT NOT NULL,
  PRIMARY KEY(guest,hand_id)
);
CREATE TRIGGER IF NOT EXISTS cleanup_viewers AFTER DELETE ON hand_history
BEGIN DELETE FROM hand_viewers WHERE hand_id=OLD.id; END;`);
const indexViewer = db.prepare('INSERT INTO hand_viewers VALUES(?,?,?)');
const ownHistory = db.prepare(`SELECT h.summary,v.label FROM hand_viewers v
  JOIN hand_history h ON h.id=v.hand_id WHERE v.guest=? ORDER BY v.hand_id DESC LIMIT 20`);
try { db.exec('CREATE INDEX IF NOT EXISTS idx_hand_history_ts ON hand_history(ts)'); } catch (e) { try { logError('idx_hand_history_ts', e); } catch (_) { try { console.error(e); } catch (_) {} } }
try { db.exec('CREATE INDEX IF NOT EXISTS idx_chip_log_ts ON chip_log(ts)'); } catch (e) { try { logError('idx_chip_log_ts', e); } catch (_) { try { console.error(e); } catch (_) {} } }
function cleanupOldRecords() {
  if (!DB_RETENTION_DAYS || DB_RETENTION_DAYS <= 0) return;
  const cutoff = Date.now() - DB_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let c1 = 0; let c2 = 0;
  try { const r = db.prepare('DELETE FROM hand_history WHERE ts < ?').run(cutoff); c1 = r && typeof r.changes !== 'undefined' ? Number(r.changes) || 0 : 0; } catch (e) { try { logError('cleanupOldRecords:hand_history', e); } catch (_) { try { console.error(e); } catch (_) {} } }
  try { const r = db.prepare('DELETE FROM chip_log WHERE ts < ?').run(cutoff); c2 = r && typeof r.changes !== 'undefined' ? Number(r.changes) || 0 : 0; } catch (e) { try { logError('cleanupOldRecords:chip_log', e); } catch (_) { try { console.error(e); } catch (_) {} } }
  if (c1 || c2) { try { log('cleanupOldRecords', 'hand_history', c1, 'chip_log', c2); } catch (_) {} }
}
try { cleanupOldRecords(); } catch (_) {}
const dbCleanupTimer = setInterval(() => { try { cleanupOldRecords(); } catch (_) {} }, DB_CLEANUP_MS);
try { if (dbCleanupTimer && typeof dbCleanupTimer.unref === 'function') dbCleanupTimer.unref(); } catch (_) {}
function chipLog(code, nickname, amount, kind) { try { stmtInsertChip.run(now(), code, nickname, amount, kind); } catch (_) {} }
function userStats(nickname) {
  const r = stmtGetUser.get(nickname);
  if (!r) return { hands: 0, net: 0, biggestPot: 0 };
  return { hands: r.hands || 0, net: r.net || 0, biggestPot: r.biggest_pot || 0 };
}

const clients = new Set();
const rooms = new Map();
function sessionNetOf(room, seat) {
  if (!seat) return 0;
  return (seat.stack || 0) + (room.handActive ? (seat.totalBet || 0) : 0) + (seat.leftTaken || 0) - room.startChips - (seat.addedChips || 0);
}
function findSeatByNickname(room, nickname) {
  if (!room || !nickname) return null;
  for (let i = 0; i < 8; i++) { const s = room.seats[i]; if (s && s.nickname === nickname) return { seat: s, index: i }; }
  return null;
}
function findSeatByGuestId(room, guestId) {
  if (!room || !guestId) return null;
  for (let i = 0; i < 8; i++) { const s = room.seats[i]; if (s && s.guestId && s.guestId === guestId) return { seat: s, index: i }; }
  return null;
}
function playerDisplayName(n) {
  const cn = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  const num = Number(n) || 1;
  return '玩家' + (num >= 1 && num <= 10 ? cn[num] : String(num));
}
function nextDisplayName(room) {
  if (!room) return playerDisplayName(1);
  if (!room.nextPlayerNo || room.nextPlayerNo < 1) room.nextPlayerNo = 1;
  const name = playerDisplayName(room.nextPlayerNo);
  room.nextPlayerNo += 1;
  return name;
}
function ensureGuestUser(guestId) {
  try {
    if (!guestId) return;
    if (!stmtGetUser.get(guestId)) stmtInsertUser.run(guestId, '', '', now());
  } catch (_) {}
}
function humanCount(room) { let n = 0; for (const s of room.seats) if (s && !s.isBot) n++; return n; }
function hasOnlineHuman(room) {
  if (!room) return false;
  for (const s of room.seats) {
    if (s && !s.isBot && s.client && !s.client.dead && s.connected !== false) return true;
  }
  return false;
}
function cancelEmptyDestroy(room) {
  if (room && room.emptyTimer) { clearTimeout(room.emptyTimer); room.emptyTimer = null; }
}
function maybeScheduleEmptyDestroy(room) {
  if (!room || !rooms.has(room.code)) return;
  if (hasOnlineHuman(room)) { cancelEmptyDestroy(room); return; }
  if (room.emptyTimer) return;
  room.emptyTimer = setTimeout(() => {
    room.emptyTimer = null;
    if (!rooms.has(room.code)) return;
    if (hasOnlineHuman(room)) return;
    destroyRoom(room, 'empty');
  }, EMPTY_ROOM_GRACE_MS);
  if (room.emptyTimer.unref) room.emptyTimer.unref();
}
function eligibleSeats(room, ignorePending) {
  const out = [];
  for (let i = 0; i < 8; i++) {
    const s = room.seats[i]; if (!s) continue;
    const sitting = ignorePending ? s.sittingOut : (s.pendingSitOut !== null && s.pendingSitOut !== undefined ? s.pendingSitOut : s.sittingOut);
    if (!sitting && s.stack > 0) out.push(i);
  }
  return out;
}
function startHandBlockedReason(room) {
  const parts = [];
  if (room) {
    for (let i = 0; i < 8; i++) {
      const s = room.seats[i]; if (!s) continue;
      const sitting = (s.pendingSitOut !== null && s.pendingSitOut !== undefined ? s.pendingSitOut : s.sittingOut);
      if ((s.stack || 0) <= 0) parts.push(s.nickname + '筹码已输光');
      else if (sitting) parts.push(s.nickname + '坐出');
    }
  }
  return '可开局人数不足：' + (parts.length ? parts.join('、') + '，' : '') + '至少需要2人';
}
function applyPending(room) {
  for (const s of room.seats) {
    if (!s) continue;
    if (s.pendingSitOut !== null && s.pendingSitOut !== undefined) { s.sittingOut = !!s.pendingSitOut; s.pendingSitOut = null; }
  }
}
function clearRoomTimers(room) {
  if (room.handTimer) { clearTimeout(room.handTimer); room.handTimer = null; }
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  if (room.nextTimer) { clearTimeout(room.nextTimer); room.nextTimer = null; }
  if (room.emptyTimer) { clearTimeout(room.emptyTimer); room.emptyTimer = null; }
}
function destroyRoom(room, reason) {
  if (!room || !rooms.has(room.code)) return;
  const r = reason || 'destroyed';
  const code = room.code;
  clearRoomTimers(room);
  const message = r === 'idle' ? '房间长时间无活动，已关闭' : r === 'empty' ? '房间已空，已关闭' : '房间已关闭';
  for (const s of room.seats) if (s && !s.isBot && s.client && !s.client.dead && s.connected !== false) wsSend(s.client, { type: 'roomClosed', code, reason: r, message });
  for (const s of room.seats) {
    if (s && s.client) { if (s.client.roomCode === code) s.client.roomCode = null; s.client.nickname = null; s.client = null; }
    if (s) s.connected = false;
  }
  room.handActive = false;
  rooms.delete(code);
  destroyedCodes.set(code, now());
  pruneDestroyedCodes();
  log('房间销毁', code, 'reason', r);
}
function encodeFrame(str, opcode) {
  const payload = Buffer.isBuffer(str) ? str : Buffer.from(String(str), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) { header = Buffer.alloc(2); header[1] = len; }
  else if (len <= 65535) { header = Buffer.alloc(4); header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, payload]);
}
function wsSend(client, obj) {
  if (!client || client.dead || !client.socket || client.socket.destroyed) return;
  if (client.socket.writableLength > 1024 * 1024) { closeClient(client, 1008); return; }
  try {
    const data = typeof obj === 'string' ? obj : JSON.stringify(obj);
    if (obj && typeof obj === 'object' && obj.type === 'roomState') {
      if (client._lastRoomState === data) return;
      client._lastRoomState = data;
    }
    client.socket.write(encodeFrame(data, 1));
  } catch (_) {}
}
function wsSendFrame(client, opcode, payloadBuf) {
  if (!client || client.dead || !client.socket || client.socket.destroyed) return;
  try { client.socket.write(encodeFrame(payloadBuf || Buffer.alloc(0), opcode)); } catch (_) {}
}
function sendError(client, message) { wsSend(client, { type: 'error', message: String(message || '错误') }); }
function sendNoticeRoom(room, message) {
  for (const s of room.seats) if (s && !s.isBot && s.client && !s.client.dead) wsSend(s.client, { type: 'notice', message });
}
function transferHostIfNeeded(room, departedNickname, seatIndex) {
  if (!room || !departedNickname || room.host !== departedNickname) return false;
  if (!hasOnlineHuman(room)) return false;
  const start = Number.isInteger(seatIndex) ? seatIndex : -1;
  let newHost = null;
  for (let k = 1; k <= 8; k++) { const cand = room.seats[(start + k) % 8]; if (cand && !cand.isBot && cand.client && !cand.client.dead && cand.connected !== false) { newHost = cand.nickname; break; } }
  if (!newHost || newHost === departedNickname) return false;
  room.host = newHost;
  sendNoticeRoom(room, departedNickname + ' 已离线，房主已转给 ' + newHost);
  pushRoomState(room);
  return true;
}
function pokerPlayer(state, nickname) {
  if (!state || !Array.isArray(state.players)) return null;
  return state.players.find(p => p.id === nickname) || null;
}
function syncFromPoker(room) {
  const st = room.handState; if (!st) return;
  for (const p of st.players) {
    const f = findSeatByNickname(room, p.id); if (!f) continue;
    f.seat.stack = p.stack; f.seat.bet = p.bet || 0; f.seat.totalBet = p.totalBet || 0;
    f.seat.folded = !!p.folded; f.seat.allIn = !!p.allIn;
    if (p.holeCards) f.seat.holeCards = p.holeCards.slice();
  }
}
function actorNickname(room) {
  const st = room.handState; if (!st || !Array.isArray(st.players) || st.actorIndex === null || st.actorIndex === undefined || st.actorIndex < 0) return null;
  const p = st.players[st.actorIndex]; return p ? p.id : null;
}
function actorSeatIndex(room) {
  const n = actorNickname(room); if (!n) return null;
  const f = findSeatByNickname(room, n); return f ? f.index : null;
}
function participantSeatMap(room) {
  const m = new Map(); const st = room.handState; if (!st) return m;
  st.players.forEach((p) => { const f = findSeatByNickname(room, p.id); if (f) m.set(p.id, f.index); });
  return m;
}
function computeStandings(room) {
  const standings = [];
  for (let i = 0; i < 8; i++) { const s = room.seats[i]; if (s && !s.isBot) standings.push({ nickname: s.nickname, sessionNet: sessionNetOf(room, s), stack: s.stack || 0, addedChips: s.addedChips || 0, left: false }); }
  for (const l of (room.leftPlayers || [])) standings.push({ nickname: l.nickname, sessionNet: l.sessionNet, stack: l.stack || 0, addedChips: l.addedChips || 0, left: true });
  return standings;
}
function sanitizeResultForViewer(result, viewerNick) {
  if (!result || typeof result !== 'object') return result;
  const sc = result.showdownCards;
  const publicSet = new Set();
  if (Array.isArray(sc)) {
    for (const e of sc) {
      if (typeof e === 'string') publicSet.add(e);
      else if (e && typeof e === 'object') {
        const n = e.nickname || e.nick || e.name || e.player || e.holder;
        if (n) publicSet.add(n);
      }
    }
  } else if (sc && typeof sc === 'object') {
    for (const k of Object.keys(sc)) {
      publicSet.add(k);
      const v = sc[k];
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const n = v.nickname || v.nick || v.name || v.player || v.holder;
        if (n) publicSet.add(n);
      }
    }
  }
  const allowed = (k) => k === viewerNick || publicSet.has(k);
  const {seed, ...out} = result;
  const filterMap = (map) => {
    if (!map || typeof map !== 'object') return map;
    const o = {};
    for (const k of Object.keys(map)) {
      if (allowed(k)) o[k] = map[k];
    }
    return o;
  };
  if ('holeCardsByPlayer' in result) out.holeCardsByPlayer = filterMap(result.holeCardsByPlayer);
  if ('handNamesByPlayer' in result) out.handNamesByPlayer = filterMap(result.handNamesByPlayer);
  if ('hands' in result && result.hands && typeof result.hands === 'object' && !Array.isArray(result.hands)) out.hands = filterMap(result.hands);
  return out;
}
function buildRoomState(room, viewerNick, sharedStandings) {
  const st = room.handState;
  const seatMap = participantSeatMap(room);
  const dealerSeat = room.currentDealerSeat !== null && room.currentDealerSeat !== undefined ? room.currentDealerSeat : null;
  const aSeat = (room.handActive || st) ? actorSeatIndex(room) : null;
  const result = room.lastResult || null;
  const viewerF = findSeatByNickname(room, viewerNick);
  const viewerSeatPre = viewerF ? viewerF.seat : null;
  const viewerPP = st ? pokerPlayer(st, viewerNick) : null;
  const showdownActive = !!((result && result.showdown) || (st && st.result && st.result.showdown));
  const viewerIsParticipant = !!viewerPP;
  const viewerRawHole = viewerPP ? (viewerPP.holeCards || (viewerSeatPre ? viewerSeatPre.holeCards : null) || null) : null;
  const viewerHoleCards = viewerIsParticipant && viewerRawHole ? viewerRawHole.slice() : null;
  const seats = [];
  for (let i = 0; i < 8; i++) {
    const s = room.seats[i];
    if (!s) {
      seats.push({ seat: i, nickname: null, isBot: false, stack: 0, bet: 0, totalBet: 0, folded: false, allIn: false, sittingOut: false, pendingSitOut: null, connected: false, isDealer: dealerSeat === i && !!st, isActor: false, inHand: false, holeCards: null, cardCount: 0, sessionNet: 0, handName: null, busted: false });
      continue;
    }
    const pp = st ? pokerPlayer(st, s.nickname) : null;
    const inHand = !!(s.inHand && pp);
    let hole = null;
    const rawHole = pp && pp.holeCards ? pp.holeCards : (s.holeCards || null);
    if (rawHole && pp) {
      if (viewerNick === s.nickname) hole = rawHole.slice();
      else if (showdownActive && !pp.folded) hole = rawHole.slice();
    }
    let handName = null;
    const handsMap = (result && result.hands) ? result.hands : (st && st.result && st.result.hands) ? st.result.hands : null;
    if (handsMap && handsMap[s.nickname] && pp && (viewerNick === s.nickname || (showdownActive && !pp.folded))) handName = handsMap[s.nickname].name || null;
    if (!handName && viewerNick === s.nickname && rawHole && pp && !pp.folded) handName = liveHandName(rawHole, (st && st.board) || []);
    seats.push({
      seat: i, nickname: s.nickname, isBot: !!s.isBot,
      stack: s.stack || 0,
      bet: pp ? (pp.bet || 0) : (s.bet || 0),
      totalBet: pp ? (pp.totalBet || 0) : (s.totalBet || 0),
      folded: pp ? !!pp.folded : !!s.folded,
      allIn: pp ? !!pp.allIn : !!s.allIn,
      sittingOut: !!s.sittingOut, pendingSitOut: (s.pendingSitOut === undefined ? null : s.pendingSitOut),
      connected: s.isBot ? true : !!(s.client && !s.client.dead && s.connected !== false),
      botStyle: s.isBot ? (s.botStyle || botStyleForName(s.nickname)) : null,
      isDealer: !!st && dealerSeat === i,
      isActor: room.handActive && aSeat === i,
      inHand: inHand,
      busted: (!s.isBot && (s.stack || 0) <= 0 && !inHand),
      holeCards: hole,
      cardCount: rawHole ? rawHole.length : 0,
      sessionNet: sessionNetOf(room, s),
      handName
    });
  }
  const youSeat = viewerF ? viewerF.seat : null;
  const youIdx = viewerF ? viewerF.index : null;
  let hand = null;
  if (st) {
    hand = {
      phase: st.phase, board: (st.board || []).slice(), pot: st.pot || 0, currentBet: st.currentBet || 0,
      actorSeat: room.handActive ? aSeat : null,
      deadlineTs: room.handActive ? (room.deadlineTs || null) : null,
      turnSeq: room.turnSeq || 0,
      actionSeconds: room.actionSeconds || 30,
      commitment: room.commitment || null
    };
  }
  let legal = null;
  if (room.handActive && st && viewerNick && actorNickname(room) === viewerNick) {
    try { legal = legalActions(st, viewerNick); } catch (_) { legal = null; }
  }
  const standings = sharedStandings || computeStandings(room);
  return {
    type: 'roomState',
    room: { code: room.code, host: room.host, smallBlind: room.smallBlind, bigBlind: room.bigBlind, startChips: room.startChips, actionSeconds: room.actionSeconds || 30 },
    you: youSeat ? { nickname: youSeat.nickname, seat: youIdx, stack: youSeat.stack || 0, sessionNet: sessionNetOf(room, youSeat), sittingOut: !!youSeat.sittingOut, isHost: room.host === viewerNick, holeCards: viewerHoleCards } : null,
    seats, hand, legal,
    turnSeq: room.turnSeq || 0,
    lastResult: sanitizeResultForViewer(result, viewerNick),
    standings
  };
}
function _etag(data) {
  return '"' + crypto.createHash('md5').update(data).digest('hex').slice(0, 16) + '"';
}
function _acceptGzip(req) {
  const h = (req && req.headers && req.headers['accept-encoding']) || '';
  return /(^|[\s,])gzip([\s;,]|$)/i.test(h);
}
let _indexCache = null;
function serveIndex(req, res) {
  if (!_indexCache) {
    const data = fs.readFileSync(indexPath);
    _indexCache = { data, gz: zlib.gzipSync(data), etag: _etag(data) };
  }
  const c = _indexCache;
  if (req.headers && req.headers['if-none-match'] === c.etag) {
    res.writeHead(304, { ETag: c.etag, 'Cache-Control': 'no-cache' });
    res.end();
    return;
  }
  const gz = _acceptGzip(req);
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ETag: c.etag, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
  if (gz) headers['Content-Encoding'] = 'gzip';
  res.writeHead(200, headers);
  res.end(gz ? c.gz : c.data);
}
const _fontCache = new Map();
function _serveFont(req, res, data, contentType, name) {
  let c = _fontCache.get(name);
  if (!c) {
    c = { data, gz: zlib.gzipSync(data), etag: _etag(data) };
    _fontCache.set(name, c);
  }
  if (req.headers && req.headers['if-none-match'] === c.etag) {
    res.writeHead(304, { ETag: c.etag, 'Cache-Control': 'public, max-age=604800, immutable' });
    res.end();
    return;
  }
  const gz = _acceptGzip(req);
  const headers = { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=604800, immutable', ETag: c.etag, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
  if (gz) headers['Content-Encoding'] = 'gzip';
  res.writeHead(200, headers);
  res.end(gz ? c.gz : c.data);
}
function _pushRoomStateNow(room) {
  if (!room || !rooms.has(room.code)) return;
  const standings = computeStandings(room);
  for (const s of room.seats) {
    if (s && !s.isBot && s.client && !s.client.dead) {
      try { wsSend(s.client, buildRoomState(room, s.nickname, standings)); } catch (_) {}
    }
  }
}
function pushRoomState(room) {
  if (!room || !rooms.has(room.code) || room._pushQueued) return;
  room._pushQueued = true;
  queueMicrotask(() => { room._pushQueued = false; _pushRoomStateNow(room); });
}
function pushToClientInRoom(room, nickname) {
  const f = findSeatByNickname(room, nickname); if (!f || !f.seat.client) return;
  try { wsSend(f.seat.client, buildRoomState(room, nickname)); } catch (_) {}
}
function clearHandTimers(room) {
  if (room.handTimer) { clearTimeout(room.handTimer); room.handTimer = null; }
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
}
function scheduleActor(room, force) {
  if (!room.handActive || !room.handState || !rooms.has(room.code)) return;
  const actor = actorNickname(room);
  if (!actor) { clearHandTimers(room); room.deadlineTs = null; room._timerActor = null; room.turnSeq = (room.turnSeq || 0) + 1; return; }
  if (!force && room._timerActor === actor && room.turnSeq && (room.handTimer || room.botTimer) && room.deadlineTs && room.deadlineTs > now()) return;
  clearHandTimers(room);
  room.turnSeq = (room.turnSeq || 0) + 1;
  const seq = room.turnSeq;
  room._timerActor = actor;
  room._timerSeq = seq;
  const secs = room.actionSeconds || 30;
  room.deadlineTs = now() + secs * 1000;
  const f = findSeatByNickname(room, actor);
  if (f && f.seat.isBot) {
    room.botTimer = setTimeout(() => { botAct(room, seq, actor); }, 800 + Math.floor(Math.random() * 1200));
  }
  room.handTimer = setTimeout(() => {
    try { timeoutAct(room, seq, actor); } catch (e) { log('超时处理异常', errMsg(e)); }
  }, secs * 1000);
  if (room.handTimer.unref) room.handTimer.unref();
  if (room.botTimer && room.botTimer.unref) room.botTimer.unref();
}
function maybeScheduleActorIfChanged(room) {
  if (!room || !room.handActive || !room.handState || !rooms.has(room.code)) return;
  if (room.handState.result) { settleHand(room); return; }
  const actor = actorNickname(room);
  if (!actor) return;
  if (room._timerActor !== actor) scheduleActor(room, true);
  else if (!room.handTimer && !room.botTimer) scheduleActor(room, true);
  else scheduleActor(room, false);
}
function afterAction(room) {
  if (!room || room._afterRunning) return;
  const seq = room.turnSeq || 0;
  if (room._afterDoneSeq === seq && seq !== 0) return;
  room._afterRunning = true;
  room._afterDoneSeq = seq;
  try {
    syncFromPoker(room);
    const st = room.handState;
    if (st && st.result) { settleHand(room); return; }
    if (!st || !actorNickname(room)) {
      if (st && st.result) settleHand(room);
      else { pushRoomState(room); }
      return;
    }
    scheduleActor(room, true);
    pushRoomState(room);
  } finally { room._afterRunning = false; }
}
function doAction(room, nickname, action, amount) {
  const st = room.handState;
  if (!st || !room.handActive) throw new Error('当前没有进行中的牌局');
  if ((action === 'raise' || action === 'allin') && amount !== undefined && amount !== null && !isInt(amount)) throw new Error('下注金额必须为整数');
  if (action === 'raise' && !isInt(amount)) throw new Error('加注金额必须为整数');
  const legal = legalActions(st, nickname);
  if (!legal) throw new Error('现在不能行动');
  if (action === 'raise') {
    if (!legal.canRaise) throw new Error('无法加注');
    if (amount < legal.minRaiseTo || amount > legal.maxRaiseTo) throw new Error('加注金额不合法');
  }
  try {
    room._oppStats = room._oppStats || {};
    const os = room._oppStats[nickname] = room._oppStats[nickname] || { actions: 0, raises: 0, foldsFacing: 0, callsFacing: 0 };
    os.actions++;
    if (action === 'raise' || action === 'allin') os.raises++;
    if (legal.callAmount > 0 && action === 'fold') os.foldsFacing++;
    if (legal.callAmount > 0 && (action === 'call' || action === 'raise' || action === 'allin')) os.callsFacing++;
  } catch (_) {}
  applyAction(st, nickname, action, action === 'raise' ? amount : undefined);
}
function timeoutAct(room, seq, expectedActor) {
  if (!rooms.has(room.code) || !room.handActive || !room.handState) return;
  if (seq !== undefined && seq !== null && seq !== (room.turnSeq || 0)) return;
  const actor = actorNickname(room); if (!actor) return;
  if (expectedActor && expectedActor !== actor) return;
  if (seq !== undefined && seq !== null && room.deadlineTs && now() < room.deadlineTs) return;
  let legal = null;
  try { legal = legalActions(room.handState, actor); } catch (_) {}
  if (!legal) { scheduleActor(room, true); return; }
  try {
    if (legal.canCheck) doAction(room, actor, 'check');
    else if (legal.canFold) doAction(room, actor, 'fold');
    else if (legal.callAmount > 0) doAction(room, actor, 'call');
    else return;
    afterAction(room);
  } catch (e) {
    log('超时自动行动失败', room.code, actor, errMsg(e));
    try { doAction(room, actor, 'fold'); afterAction(room); } catch (_) { pushRoomState(room); }
  }
}
function settleHand(room) {
  const st = room.handState; if (!st || !st.result) return;
  if (room.settling) return; room.settling = true;
  clearHandTimers(room);
  room._timerActor = null;
  syncFromPoker(room);
  const result = st.result;
  room.handActive = false;
  room.deadlineTs = null;
  const updates = [];
  const commitment = room.commitment;
  const participants = (st.players || []).map(p => p.id);
  const winnersSet = new Set();
  const winningPots = {};
  for (const pot of (result.pots || [])) {
    for (const w of (pot.winnerIds || [])) { winnersSet.add(w); winningPots[w] = (winningPots[w] || 0) + (pot.amount || 0); }
  }
  const winners = Array.from(winnersSet);
  const payouts = result.payouts || {}; const refunds = result.refunds || {};
  const perPlayer = {};
  for (const p of (st.players || [])) {
    const netHand = (payouts[p.id] || 0) + (refunds[p.id] || 0) - (p.totalBet || 0);
    perPlayer[p.id] = netHand;
    const f = findSeatByNickname(room, p.id);
    const owner = room.handOwners.get(p.id);
    if (owner) updates.push([owner,p.id,netHand,winningPots[p.id] || 0]);
    if (f) f.seat.inHand = false;
  }
  const showdownCards = {};
  if (result.showdown) {
    for (const p of (st.players || [])) {
      if (p.folded) continue;
      const h = (result.hands || {})[p.id];
      if (!h) continue;
      showdownCards[p.id] = {
        holeCards: (p.holeCards || []).slice(),
        bestCards: Array.isArray(h.bestCards) ? h.bestCards.slice() : [],
        handName: h.name || null
      };
    }
  }
  const holeCardsByPlayer = {};
  for (const p of (st.players || [])) holeCardsByPlayer[p.id] = (p.holeCards || []).slice();
  const handNamesByPlayer = {};
  for (const [name, hole] of Object.entries(holeCardsByPlayer)) {
    try {
      handNamesByPlayer[name] = (!hole || !hole.length) ? null
        : (st.board && st.board.length >= 3) ? evaluate([...hole, ...st.board]).name
        : liveHandName(hole, st.board);
    } catch (_) { handNamesByPlayer[name] = null; }
  }
  const summary = {
    commitment,
    participants: participants.slice(),
    pot: st.pot || 0,
    winners: winners.slice(),
    winnerIds: winners.slice(),
    payouts, refunds,
    hands: result.hands || {},
    board: (st.board || []).slice(),
    perPlayerNet: perPlayer,
    showdown: !!result.showdown,
    showdownCards,
    holeCardsByPlayer, handNamesByPlayer,
    roomCode: room.code, ts: now(), smallBlind: room.smallBlind, bigBlind: room.bigBlind
  };
  try {
    db.exec('BEGIN IMMEDIATE');
    const id = stmtInsertHistory.run(now(), room.code, JSON.stringify(summary)).lastInsertRowid;
    for (const [guest,label,net,won] of updates) {
      stmtUpdateUser.run(1,net,won,guest);
      indexViewer.run(id,guest,label);
    }
    db.exec('COMMIT');
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    logError('战绩写入失败',err);
    sendNoticeRoom(room,'本手战绩未保存，牌桌筹码不受影响');
  }
  room.lastResult = {
    showdown: !!result.showdown, pots: result.pots || [], payouts, refunds, hands: result.hands || {},
    commitment, board: (st.board || []).slice(), winners: winners.slice(),
    pot: st.pot || 0, perPlayerNet: perPlayer, participants: participants.slice(),
    showdownCards, holeCardsByPlayer, handNamesByPlayer
  };
  touchRoom(room); log('结算', room.code, 'pot', st.pot, 'winners', winners.join(','));
  applyPending(room);
  for (const s of room.seats) {
    if (s && s.stack <= 0) s.sittingOut = true;
    if (s) { s.bet = 0; }
  }
  room.settling = false;
  pushRoomState(room);
  sendNoticeRoom(room, '本手结束，赢家：' + (winners.join('、') || '无'));
  pushRoomState(room);
  if (room.nextTimer) clearTimeout(room.nextTimer);
  room.nextTimer = setTimeout(() => {
    room.nextTimer = null;
    if (!rooms.has(room.code)) return;
    applyPending(room);
    const elig = eligibleSeats(room, false);
    if (elig.length >= 2) { try { startHand(room); } catch (e) { log('自动开局失败', errMsg(e)); } }
  }, 10000);
  if (room.nextTimer.unref) room.nextTimer.unref();
}
function startHand(room) {
  if (room.handActive) throw new Error('牌局进行中');
  if (room.nextTimer) { clearTimeout(room.nextTimer); room.nextTimer = null; }
  applyPending(room);
  const elig = eligibleSeats(room, false);
  if (elig.length < 2) throw new Error(startHandBlockedReason(room));
  let dealerSeat;
  if (room.currentDealerSeat === null || room.currentDealerSeat === undefined || !elig.includes(room.currentDealerSeat)) {
    dealerSeat = elig[Math.floor(Math.random() * elig.length)];
  } else {
    let found = null;
    for (let k = 1; k <= 8; k++) { const cand = (room.currentDealerSeat + k) % 8; if (elig.includes(cand)) { found = cand; break; } }
    dealerSeat = found !== null ? found : room.currentDealerSeat;
  }
  room.currentDealerSeat = dealerSeat;
  const players = elig.map(idx => {
    const s = room.seats[idx];
    s.inHand = true; s.folded = false; s.allIn = false; s.bet = 0; s.totalBet = 0; s.holeCards = null;
    return { id: s.nickname, stack: s.stack };
  });
  room.handOwners = new Map(elig.map(i=>[room.seats[i].nickname,room.seats[i].guestId]));
  const dealerIndex = elig.indexOf(dealerSeat);
  const seed = crypto.randomBytes(32).toString('hex');
  const commitment = sha256Hex(seed);
  const state = createHand({ players, dealerIndex, smallBlind: room.smallBlind, bigBlind: room.bigBlind, seed });
  room.handState = state; room.commitment = commitment;
  room.handActive = true; room.lastResult = null;
  room.turnSeq = room.turnSeq || 0;
  room._timerActor = null; room._timerSeq = null; room._afterDoneSeq = null; room._afterRunning = false;
  syncFromPoker(room);
  touchRoom(room); log('开局', room.code, 'dealerSeat', dealerSeat, 'players', players.map(p => p.id).join(','));
  if (state.result) { settleHand(room); return; }
  scheduleActor(room, true);
  pushRoomState(room);
}
// ===== 机器人智能（规则启发式，不接大模型）=====
// 胜率粗估：翻前手牌强度 / 翻后成牌相对强度 + 听牌 outs；再结合位置、多人、底池赔率、对手历史、筹码深度决策。
function botPreflopEquity(hole) {
  const r = hole.map(c => c % 13 + 2).sort((a, b) => b - a);
  const suited = Math.floor(hole[0] / 13) === Math.floor(hole[1] / 13);
  if (r[0] === r[1]) return 0.52 + (r[0] - 2) / 12 * 0.34; // 22≈.52 AA≈.86
  let eq = 0.30 + (r[0] - 2) / 12 * 0.22 + (r[1] - 2) / 12 * 0.10;
  if (suited) eq += 0.03;
  const gap = r[0] - r[1];
  if (gap === 1) eq += 0.025; else if (gap === 2) eq += 0.012; else if (gap >= 5) eq -= 0.03;
  if (r[0] === 14 && r[1] >= 10) eq += 0.04;
  return Math.min(0.78, eq);
}
function botDrawOuts(hole, board) {
  if (!board.length || board.length >= 5) return 0;
  const all = hole.concat(board);
  let outs = 0;
  const suitCount = [0, 0, 0, 0];
  all.forEach(c => suitCount[Math.floor(c / 13)]++);
  const holeSuits = hole.map(c => Math.floor(c / 13));
  if (suitCount.some((n, s) => n === 4 && holeSuits.includes(s))) outs += 9; // 同花听
  const ranks = new Set(all.map(c => c % 13 + 2));
  if (ranks.has(14)) ranks.add(1);
  let bestWindow = 0, openEnded = false;
  for (let lo = 1; lo <= 10; lo++) {
    let have = 0, holeIn = 0;
    for (let r = lo; r < lo + 5; r++) {
      if (ranks.has(r)) have++;
      if (hole.some(c => (c % 13 + 2) === r || (r === 1 && c % 13 + 2 === 14))) holeIn++;
    }
    if (have === 4 && holeIn > 0) {
      bestWindow = Math.max(bestWindow, 4);
      const missing = [lo, lo + 1, lo + 2, lo + 3, lo + 4].find(r => !ranks.has(r));
      if (missing === lo || missing === lo + 4) openEnded = true;
    }
  }
  if (bestWindow === 4) outs += openEnded ? 8 : 4; // 两头顺/卡顺
  return Math.min(outs, 15);
}
function botEquityMC(hole, board, opps, rangePct, budgetMs) {
  const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  if (!opps || opps <= 0) return 1;
  let prior;
  if (board.length < 3) prior = Math.pow(clamp(botPreflopEquity(hole), 0.01, 0.99), Math.max(1, opps * 0.85));
  else {
    let cat = 0;
    try { cat = evaluate(hole.concat(board).slice(0, 7)).category; } catch (_) {}
    prior = [0.18, 0.32, 0.43, 0.56, 0.68, 0.78, 0.88, 0.94, 0.97][Math.min(8, cat)];
  }
  const mc = _botMonteCarlo(hole, board, opps, rangePct, budgetMs || 22);
  if (!mc.done) return clamp(prior, 0.02, 0.98);
  const w = clamp(mc.done / Math.max(1, mc.target), 0, 1);
  const weight = (board.length === 0 ? 0.65 : 0.92) * w;
  return clamp(prior * (1 - weight) + mc.equity * weight, 0.02, 0.98);
}

// ===== 蒙特卡洛胜率 + 范围推断 =====
const _rankOf = new Uint8Array(52);
const _suitOf = new Uint8Array(52);
for (let c = 0; c < 52; c++) { _rankOf[c] = (c % 13) + 2; _suitOf[c] = (c / 13) | 0; }
const _rc = new Uint8Array(15);
const _sc = new Uint8Array(4);
const _sm = new Int32Array(4);
const _used = new Uint8Array(7);
const _P5 = 759375, _P4 = 50625, _P3 = 3375, _P2 = 225, _P1 = 15;
const _WHEEL = (1 << 14) | (1 << 5) | (1 << 4) | (1 << 3) | (1 << 2);

function _straightHigh(mask) {
  for (let h = 14; h >= 6; h--) if (((mask >> (h - 4)) & 31) === 31) return h;
  return (mask & _WHEEL) === _WHEEL ? 5 : 0;
}

function fastScore7(cards) {
  const n = cards.length;
  let used = 0, rankMask = 0;
  for (let i = 0; i < n; i++) {
    const c = cards[i], r = _rankOf[c], s = _suitOf[c];
    if (_rc[r] === 0) _used[used++] = r;
    _rc[r]++; _sc[s]++; _sm[s] |= 1 << r; rankMask |= 1 << r;
  }

  let flushSuit = -1;
  for (let s = 0; s < 4; s++) if (_sc[s] >= 5) { flushSuit = s; break; }

  let score;
  const sf = flushSuit >= 0 ? _straightHigh(_sm[flushSuit]) : 0;

  if (sf > 0) {
    score = 8 * _P5 + sf * _P4;
  } else {
    let quad = -1, trip1 = -1, trip2 = -1, pair1 = -1, pair2 = -1;
    for (let r = 14; r >= 2; r--) {
      const cnt = _rc[r];
      if (cnt === 4) quad = r;
      else if (cnt === 3) { if (trip1 < 0) trip1 = r; else if (trip2 < 0) trip2 = r; }
      else if (cnt === 2) { if (pair1 < 0) pair1 = r; else if (pair2 < 0) pair2 = r; }
    }

    if (quad >= 0) {
      let kick = 0;
      for (let r = 14; r >= 2; r--) if (r !== quad && _rc[r] > 0) { kick = r; break; }
      score = 7 * _P5 + quad * _P4 + kick * _P3;
    } else if (trip1 >= 0 && (trip2 >= 0 || pair1 >= 0)) {
      const pairRank = trip2 > pair1 ? trip2 : pair1;
      score = 6 * _P5 + trip1 * _P4 + pairRank * _P3;
    } else if (flushSuit >= 0) {
      const m = _sm[flushSuit];
      let t0 = 0, t1 = 0, t2 = 0, t3 = 0, t4 = 0, k = 0;
      for (let r = 14; r >= 2 && k < 5; r--) if ((m >> r) & 1) {
        if (k === 0) t0 = r; else if (k === 1) t1 = r; else if (k === 2) t2 = r; else if (k === 3) t3 = r; else t4 = r;
        k++;
      }
      score = 5 * _P5 + t0 * _P4 + t1 * _P3 + t2 * _P2 + t3 * _P1 + t4;
    } else {
      const st = _straightHigh(rankMask);
      if (st > 0) {
        score = 4 * _P5 + st * _P4;
      } else if (trip1 >= 0) {
        let k1 = 0, k2 = 0;
        for (let r = 14; r >= 2; r--) if (r !== trip1 && _rc[r] > 0) { if (!k1) k1 = r; else { k2 = r; break; } }
        score = 3 * _P5 + trip1 * _P4 + k1 * _P3 + k2 * _P2;
      } else if (pair2 >= 0) {
        let kick = 0;
        for (let r = 14; r >= 2; r--) if (r !== pair1 && r !== pair2 && _rc[r] > 0) { kick = r; break; }
        score = 2 * _P5 + pair1 * _P4 + pair2 * _P3 + kick * _P2;
      } else if (pair1 >= 0) {
        let k1 = 0, k2 = 0, k3 = 0;
        for (let r = 14; r >= 2; r--) if (r !== pair1 && _rc[r] > 0) {
          if (!k1) k1 = r; else if (!k2) k2 = r; else { k3 = r; break; }
        }
        score = _P5 + pair1 * _P4 + k1 * _P3 + k2 * _P2 + k3 * _P1;
      } else {
        let t0 = 0, t1 = 0, t2 = 0, t3 = 0, t4 = 0, k = 0;
        for (let r = 14; r >= 2 && k < 5; r--) if (_rc[r] > 0) {
          if (k === 0) t0 = r; else if (k === 1) t1 = r; else if (k === 2) t2 = r; else if (k === 3) t3 = r; else t4 = r;
          k++;
        }
        score = t0 * _P4 + t1 * _P3 + t2 * _P2 + t3 * _P1 + t4;
      }
    }
  }

  for (let i = 0; i < used; i++) _rc[_used[i]] = 0;
  _sc[0] = _sc[1] = _sc[2] = _sc[3] = 0;
  _sm[0] = _sm[1] = _sm[2] = _sm[3] = 0;
  return score;
}

let _comboThrCache = null;
function _botHoleStr01(a, b) {
  const r1 = a % 13, r2 = b % 13, hi = Math.max(r1, r2), lo = Math.min(r1, r2);
  const suited = Math.floor(a / 13) === Math.floor(b / 13) ? 1 : 0;
  const gap = hi - lo;
  let s;
  if (r1 === r2) s = 0.78 + (hi / 12) * 0.20;
  else s = 0.12 + (hi / 12) * 0.42 + (lo / 12) * 0.16 + suited * 0.07
    + (gap === 1 ? 0.06 : gap === 2 ? 0.03 : gap >= 5 ? -0.05 : 0) + (hi === 12 ? 0.05 : 0);
  return s < 0 ? 0 : s > 1 ? 1 : s;
}
function _botComboThreshold(rangePct) {
  if (rangePct >= 0.99) return -1;
  if (!_comboThrCache) {
    const arr = new Float32Array(1326); let k = 0;
    for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) arr[k++] = _botHoleStr01(a, b);
    _comboThrCache = arr.sort();
  }
  const idx = Math.max(0, Math.min(1325, Math.floor((1 - rangePct) * 1325)));
  return _comboThrCache[idx];
}
const _mcRem = new Int16Array(52);
const _mcUsed = new Uint8Array(52);
function _botMonteCarlo(hole, board, opps, rangePct, budgetMs) {
  const deadline = performance.now() + (budgetMs || 22);
  const nb = board.length, needBoard = 5 - nb;
  let n = 0;
  for (let c = 0; c < 52; c++) {
    if (c === hole[0] || c === hole[1] || board.includes(c)) continue;
    _mcRem[n++] = c;
  }
  const thr = _botComboThreshold(rangePct == null ? 1 : rangePct);
  const maxTry = thr < 0 ? 1 : (rangePct <= 0.12 ? 22 : 12);
  const self = [hole[0], hole[1], ...board];
  if (nb === 5 && opps === 1) {
    const my = fastScore7(self);
    let w = 0, done = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      if (thr >= 0 && _botHoleStr01(_mcRem[i], _mcRem[j]) < thr) continue;
      const sc = fastScore7([_mcRem[i], _mcRem[j], ...board]);
      w += sc < my ? 1 : sc === my ? 0.5 : 0; done++;
      if ((done & 127) === 0 && performance.now() > deadline) return { equity: done ? w / done : 0.5, done, target: 990 };
    }
    return { equity: done ? w / done : 0.5, done, target: 990 };
  }
  const base = nb === 0 ? 300 : nb === 3 ? 500 : nb === 4 ? 700 : 1000;
  const target = Math.min(Math.max(80, Math.min(1000, Math.round(base / Math.sqrt(opps)))), Math.floor(4000 / (opps + 1)));
  let acc = 0, done = 0;
  for (let it = 0; it < target; it++) {
    _mcUsed.fill(0);
    _mcUsed[hole[0]] = _mcUsed[hole[1]] = 1;
    for (const c of board) _mcUsed[c] = 1;
    const oppHoles = [];
    for (let o = 0; o < opps; o++) {
      let a = -1, b = -1;
      for (let t = 0; t < maxTry; t++) {
        a = _mcRem[(Math.random() * n) | 0]; if (_mcUsed[a]) { a = -1; continue; }
        b = _mcRem[(Math.random() * n) | 0]; if (b === a || _mcUsed[b]) { a = -1; continue; }
        if (thr < 0 || _botHoleStr01(a, b) >= thr) break;
        a = -1;
      }
      if (a < 0) {
        do { a = _mcRem[(Math.random() * n) | 0]; } while (_mcUsed[a]);
        do { b = _mcRem[(Math.random() * n) | 0]; } while (b === a || _mcUsed[b]);
      }
      _mcUsed[a] = _mcUsed[b] = 1;
      oppHoles.push([a, b]);
    }
    const fullBoard = board.slice();
    for (let i = 0; i < needBoard; i++) {
      let c; do { c = _mcRem[(Math.random() * n) | 0]; } while (_mcUsed[c]);
      _mcUsed[c] = 1; fullBoard.push(c);
    }
    const my = fastScore7([hole[0], hole[1], ...fullBoard]);
    let res = 1;
    for (const oh of oppHoles) {
      const sc = fastScore7([oh[0], oh[1], ...fullBoard]);
      if (sc > my) { res = 0; break; }
      if (sc === my) res -= 0.5 / opps;
    }
    acc += res; done++;
    if ((it & 31) === 31 && performance.now() > deadline) break;
  }
  return { equity: done ? acc / done : 0.5, done, target };
}
function botRangePct(st, callAmt, pot, opp, bb) {
  const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  let range;
  if (!callAmt || callAmt <= 0) range = 0.72;
  else range = 0.78 - 0.38 * Math.min(callAmt / Math.max(1, pot || 1), 2);
  const raises = st && st.currentBet > (bb || 1) * 2 ? 1 : 0;
  range *= Math.pow(0.82, raises);
  if (opp && opp.known) {
    range *= clamp(1 + (opp.agg - 0.30) * 0.5, 0.75, 1.20);
    range *= clamp(1 - (opp.foldRate - 0.40) * 0.6, 0.70, 1.10);
  }
  if (st && st.phase === 'river') range *= 0.85;
  else if (st && st.phase === 'turn') range *= 0.95;
  return clamp(range, 0.08, 0.85);
}
function botPickFrac(eq, isBluff, style) {
  const FRAC = [1 / 3, 0.5, 0.75, 1.0, 1.33];
  let ws = eq > 0.68 && !isBluff ? [3, 3, 3, 2, 1] : (isBluff || eq < 0.35) ? [3, 3, 2, 1, 0.8] : [4, 3, 2, 1, 0.3];
  ws = ws.map((w, i) => w * (1 + ((style && style.agg) || 1) * i * 0.18));
  let sum = ws.reduce((a, b) => a + b, 0), r = Math.random() * sum;
  for (let i = 0; i < ws.length; i++) { r -= ws[i]; if (r <= 0) return FRAC[i]; }
  return 0.5;
}

function botOppProfile(room, st, selfNick) {
  const stats = room._oppStats || {};
  let agg = 0, foldRate = 0, n = 0;
  for (const p of st.players) {
    if (p.folded || p.id === selfNick) continue;
    const s = stats[p.id]; if (!s || s.actions < 4) continue;
    agg += s.raises / Math.max(1, s.actions);
    const facing = s.foldsFacing + s.callsFacing;
    if (facing >= 3) foldRate += s.foldsFacing / facing;
    n++;
  }
  return n ? { agg: agg / n, foldRate: foldRate / n, known: true } : { agg: 0.18, foldRate: 0.45, known: false };
}
const BOT_STYLE_AI = {
  tight:    { loose: -0.045, agg: 0.75, bluff: 0.35, slow: 0.35 },
  loose:    { loose: 0.055,  agg: 1.30, bluff: 1.50, slow: 0.15 },
  passive:  { loose: 0.030,  agg: 0.40, bluff: 0.20, slow: 0.45 },
  balanced: { loose: 0,      agg: 1.00, bluff: 1.00, slow: 0.25 }
};

function botActRule(room, seq, expectedActor) {
  if (!rooms.has(room.code) || !room.handActive || !room.handState) return;
  if (seq !== undefined && seq !== null && seq !== (room.turnSeq || 0)) return;
  const actor = actorNickname(room); if (!actor) return;
  if (expectedActor && expectedActor !== actor) return;
  const f = findSeatByNickname(room, actor); if (!f || !f.seat.isBot) { maybeScheduleActorIfChanged(room); return; }
  const seat = f.seat; const st = room.handState;
  let legal = null;
  try { legal = legalActions(st, actor); } catch (_) { legal = null; }
  if (!legal) { pushRoomState(room); return; }
  const pp = pokerPlayer(st, actor);
  const style = BOT_STYLE_AI[seat.botStyle || botStyleForName(seat.nickname)] || BOT_STYLE_AI.balanced;
  const bb = st.bigBlind || room.bigBlind || 1;
  const pot = st.pot || 0;
  const callAmt = legal.callAmount || 0;
  const stackBB = ((pp && pp.stack) || 0) / bb;
  const street = st.phase === 'preflop' ? 0 : st.phase === 'flop' ? 1 : st.phase === 'turn' ? 2 : 3;
  // 位置：相对庄家的顺位，越晚越靠后行动
  const myIdx = st.players.findIndex(p => p.id === actor);
  const nP = st.players.length;
  const posRel = myIdx >= 0 ? ((myIdx - st.dealerIndex) % nP + nP) % nP : 0; // 0=庄
  const latePos = posRel === 0 || posRel >= nP - 2;
  const blindPos = posRel === 1 || posRel === 2;
  const _ppHole = (pp && pp.holeCards) || [];
  const _opps = Math.max(1, st.players.filter(p => !p.folded && p.id !== actor).length);
  const _oppProfile = botOppProfile(room, st, actor);
  let eq = botEquityMC(_ppHole, st.board || [], _opps, botRangePct(st, callAmt, pot, _oppProfile, bb), 22) + style.loose;
  if (street === 0) eq += latePos ? 0.025 : blindPos ? -0.01 : -0.015;
  const opp = _oppProfile;
  const potOdds = callAmt > 0 ? callAmt / Math.max(1, pot + callAmt) : 0;
  const rnd = Math.random();
  let action = null, amount;
  const raiseTo = (frac) => {
    // frac 为底池比例；翻前用大盲倍数
    let target;
    if (street === 0) {
      target = callAmt > bb ? Math.round((st.currentBet * (2.6 + rnd * 0.8)) / bb) * bb
                             : Math.round(bb * (2.4 + rnd * 1.1));
    } else {
      target = Math.round((st.currentBet + botPickFrac(eq, eq < 0.35, style) * Math.max(pot, bb)) / bb) * bb;
    }
    amount = Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, target));
    action = 'raise';
  };
  try {
    if (callAmt === 0) {
      // 无人下注：价值下注 / 半诈唬 / 诈唬 / 慢打
      if (legal.canRaise && eq > 0.88 && rnd < style.slow) action = 'check'; // 慢打
      else if (legal.canRaise && eq > 0.62 && rnd < 0.82 * style.agg + 0.15) raiseTo(0.5 + rnd * 0.35);
      else if (legal.canRaise && eq > 0.48 && rnd < 0.38 * style.agg) raiseTo(0.4 + rnd * 0.25);
      else if (legal.canRaise && street >= 2 && eq < 0.30 && opp.foldRate > 0.5 && rnd < 0.10 * style.bluff / _opps) raiseTo(0.6); // 诈唬
      else if (legal.canRaise && street === 0 && latePos && eq > 0.40 && rnd < 0.55 * style.agg) raiseTo(0);
      else action = 'check';
    } else {
      // 面对下注：底池赔率 vs 胜率；对手越激进要求越高
      let need = potOdds + 0.03 + (opp.known && opp.agg > 0.28 ? 0.05 : 0) + (street === 3 ? 0.02 : 0) + (_opps > 1 ? 0.04 : 0);
      const _outs = botDrawOuts(_ppHole, st.board || []);
      if (_outs >= 8 && street >= 1 && street <= 2 && stackBB > 25) need *= 0.8; else if (_outs >= 4 && street >= 1 && street <= 2 && stackBB > 25) need *= 0.9;
      const bigBet = callAmt > pot * 0.9;
      if (legal.canRaise && stackBB < 16 && eq > 0.55) { amount = legal.maxRaiseTo; action = 'raise'; } // 短筹码推
      else if (legal.canRaise && eq > 0.86 && rnd >= style.slow * 0.7) raiseTo(0.65 + rnd * 0.4);
      else if (legal.canRaise && eq > 0.70 && rnd < 0.55 * style.agg) raiseTo(0.55 + rnd * 0.3);
      else if (legal.canRaise && street >= 1 && street <= 2 && eq > 0.45 && eq < 0.62 && rnd < 0.16 * style.bluff / Math.sqrt(_opps) && !bigBet) raiseTo(0.6); // 半诈唬
      else if (eq >= need) action = 'call';
      else if (callAmt <= bb && eq > 0.34) action = 'call'; // 便宜看牌
      else if (blindPos && street === 0 && callAmt <= bb * 2 && eq > 0.42) action = 'call'; // 盲位防守
      else action = 'fold';
      // 深筹码弱牌不打大池：跟注额超过筹码 1/3 且胜率不占优就弃
      if (action === 'call' && callAmt > ((pp && pp.stack) || 0) / 3 && eq < 0.62) action = 'fold';
    }
    if (action === 'raise' && !legal.canRaise) action = legal.canCheck ? 'check' : 'call';
    if (action === 'check' && !legal.canCheck) action = legal.canFold ? 'fold' : 'call';
    if (action === 'call' && callAmt === 0 && legal.canCheck) action = 'check';
    if (action === 'fold' && !legal.canFold) action = legal.canCheck ? 'check' : 'call';
    doAction(room, actor, action, amount);
    afterAction(room);
  } catch (e) {
    log('机器人行动异常兜底', room.code, actor, errMsg(e));
    try {
      const l2 = legalActions(room.handState, actor);
      if (l2 && l2.canCheck) doAction(room, actor, 'check');
      else if (l2 && l2.canFold) doAction(room, actor, 'fold');
      else if (l2) doAction(room, actor, 'call');
      afterAction(room);
    } catch (_) { try { pushRoomState(room); } catch (_) {} }
  }
}

function botAct(room, seq, expectedActor) { botActRule(room, seq, expectedActor); }
function makeSeat(nickname, isBot, stack, guestId) {
  return { nickname, guestId: guestId || null, isBot: !!isBot, botStyle: isBot ? botStyleForName(nickname) : null, stack, bet: 0, totalBet: 0, folded: false, allIn: false, holeCards: null, sittingOut: false, pendingSitOut: null, connected: !isBot, client: null, inHand: false, addedChips: 0, leftTaken: 0 };
}
function foldSeatIfNeeded(room, nickname) {
  const st = room.handState; if (!st || !room.handActive) return false;
  const pp = pokerPlayer(st, nickname); if (!pp || pp.folded) return false;
  const prevActor = actorNickname(room);
  try {
    if (typeof poker.foldPlayer === 'function') poker.foldPlayer(st, nickname);
    else if (prevActor === nickname) doAction(room, nickname, 'fold');
    else { pp.folded = true; if (st.actorIndex >= 0 && typeof poker.advance === 'function') poker.advance(st, st.actorIndex); else if (typeof poker.advance === 'function') poker.advance(st, 0); }
  } catch (e) {
    log('离开弃牌失败', room.code, nickname, errMsg(e));
    try { pp.folded = true; if (typeof poker.advance === 'function') poker.advance(st, prevActor === nickname ? (st.players.findIndex(p => p.id === nickname) + 1) : (st.actorIndex >= 0 ? st.actorIndex : 0)); } catch (_) {}
  }
  syncFromPoker(room);
  if (room.handState && room.handState.result && room.handActive) { settleHand(room); return true; }
  const curActor = actorNickname(room);
  if (curActor !== prevActor) {
    if (curActor) scheduleActor(room, true);
    else { clearHandTimers(room); room.deadlineTs = null; room._timerActor = null; }
  }
  return true;
}
function removeSeatFromRoom(room, seatIndex, clientToNotify) {
  const seat = room.seats[seatIndex]; if (!seat) return;
  const nickname = seat.nickname;
  const prevActor = actorNickname(room);
  if (room.handActive && seat.inHand) foldSeatIfNeeded(room, nickname);
  const curSeat = room.seats[seatIndex];
  const stackNow = curSeat ? curSeat.stack : seat.stack;
  const net = sessionNetOf(room, { stack: stackNow, leftTaken: seat.leftTaken || 0, addedChips: seat.addedChips || 0 });
  const leftTakenTotal = (seat.leftTaken || 0) + (stackNow || 0);
  room.leftPlayers = room.leftPlayers || [];
  if (!seat.isBot) {
    room.leftPlayers = room.leftPlayers.filter(x => seat.guestId ? x.guestId !== seat.guestId : x.nickname !== nickname);
    room.leftPlayers.push({ nickname, guestId: seat.guestId || null, sessionNet: net, left: true, leftTaken: leftTakenTotal });
  }
  if (curSeat && curSeat.client) { curSeat.client.roomCode = null; curSeat.client.nickname = null; }
  room.seats[seatIndex] = null;
  if (clientToNotify) { clientToNotify.roomCode = null; clientToNotify.nickname = null; }
  if (room.host === nickname) {
    let newHost = null;
    for (let k = 1; k <= 8; k++) { const cand = room.seats[(seatIndex + k) % 8]; if (cand && !cand.isBot) { newHost = cand.nickname; break; } }
    if (!newHost) { for (const s of room.seats) if (s && !s.isBot) { newHost = s.nickname; break; } }
    room.host = newHost;
  }
  log('离开房间', room.code, nickname);
  if (humanCount(room) === 0) { destroyRoom(room, 'empty'); return; }
  maybeScheduleEmptyDestroy(room);
  if (room.handActive && room.handState && room.handState.result) settleHand(room);
  else if (room.handActive) maybeScheduleActorIfChanged(room);
  pushRoomState(room);
}
function generateRoomCode(exclude) {
  for (let tries = 0; tries < 1000; tries++) {
    const code = String(crypto.randomInt(100000,1000000));
    pruneDestroyedCodes();
    if (!rooms.has(code) && code !== exclude && !destroyedCodes.has(code)) return code;
  }
  return null;
}
const indexPath = path.join(__dirname, 'public', 'index.html');
const server = http.createServer((req, res) => {
  try {
    const url = (req.url || '/').split('?')[0];
    if (req.method === 'GET' && url === '/health') {
      const mu = process.memoryUsage();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
      res.end(JSON.stringify({ ok: true, uptimeSec: Math.floor(process.uptime()), rooms: (typeof rooms !== 'undefined' && rooms && typeof rooms.size === 'number') ? rooms.size : 0, clients: clients.size, rssMB: Math.round(mu.rss / 1048576), heapUsedMB: Math.round(mu.heapUsed / 1048576) })); return;
    }
    if (req.method === 'GET' && url === '/') {
      try { serveIndex(req, res); } catch (_) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not Found'); }
      return;
    }
    if (req.method === 'GET' && url.startsWith('/fonts/')) {
      let name = '';
      try { name = decodeURIComponent(url.slice('/fonts/'.length)); } catch (_) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not Found'); return; }
      const fontsDir = path.join(__dirname, 'public', 'fonts');
      const lowerName = name.toLowerCase();
      let contentType = null;
      if (lowerName.endsWith('.woff2')) contentType = 'font/woff2';
      else if (lowerName.endsWith('.txt')) contentType = 'text/plain; charset=utf-8';
      if (!contentType || !/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..') || name.includes('/') || name.includes('\\')) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not Found'); return; }
      const filePath = path.join(__dirname, 'public', 'fonts', name);
      const resolvedDir = path.resolve(fontsDir);
      const resolvedPath = path.resolve(filePath);
      if (resolvedPath !== path.join(resolvedDir, name) || !resolvedPath.startsWith(resolvedDir + path.sep)) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not Found'); return; }
      fs.readFile(resolvedPath, (e, data) => {
        if (e) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not Found'); }
        else { _serveFont(req, res, data, contentType, name); }

      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not Found');
  } catch (_) { try { res.writeHead(500); res.end(''); } catch (_) {} }
});
server.on('upgrade', (req, socket, head) => {
  try {
    const url = (req.url || '/').split('?')[0];
    if (url !== '/' && url !== '/ws') { socket.destroy(); return; }
    if (clients.size >= MAX_CLIENTS) return socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
    );
    try { if (socket && typeof socket.setNoDelay === 'function') socket.setNoDelay(true); } catch (_) {}
    const client = {
      socket, nickname: null, guestId: null, roomCode: null,
      buffer: Buffer.alloc(0), fragBuffers: null, fragOpcode: null,
      lastSeen: now(), lastPing: now(), dead: false, kicked: false,
      msgTimes: [], pongWaitStart: now(), _lastRoomState: null
    };
    clients.add(client);
    socket.on('data', (chunk) => handleData(client, chunk));
    socket.on('close', () => handleDisconnect(client));
    socket.on('error', () => handleDisconnect(client));
    if (head && head.length) handleData(client, head);
    log('WS连接', socket.remoteAddress || '');
  } catch (_) { try { socket.destroy(); } catch (_) {} }
});
function handleDisconnect(client) {
  if (client._cleaned) return; client._cleaned = true;
  client.dead = true;
  clients.delete(client);
  try {
    if (client.guestId && client.roomCode) {
      const room = rooms.get(client.roomCode);
      if (room) {
        const f = findSeatByGuestId(room, client.guestId);
        if (f && f.seat.client === client) { f.seat.client = null; f.seat.connected = false; if (!transferHostIfNeeded(room, f.seat.nickname, f.index)) pushRoomState(room); maybeScheduleEmptyDestroy(room); }
      }
    }
  } catch (_) {}
}
function closeClient(client, code) {
  if (client.dead) { try { client.socket.destroy(); } catch (_) {} return; }
  try {
    let payload = Buffer.alloc(2);
    if (code) payload.writeUInt16BE(code, 0);
    client.socket.write(encodeFrame(payload, 8));
  } catch (_) {}
  try { client.socket.end(); } catch (_) {}
  setTimeout(() => { try { client.socket.destroy(); } catch (_) {} }, 50);
}
function handleData(client, chunk) {
  if (client.dead) return;
  if (client.buffer.length + chunk.length > MAX_FRAME * 2) { closeClient(client, 1009); return; }
  client.buffer = Buffer.concat([client.buffer, chunk]);
  while (true) {
    if (client.buffer.length < 2) break;
    const b0 = client.buffer[0]; const b1 = client.buffer[1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let offset = 2;
    if (!masked) { closeClient(client, 1002); return; }
    if (len === 126) {
      if (client.buffer.length < 4) break;
      len = client.buffer.readUInt16BE(2); offset = 4;
    } else if (len === 127) {
      if (client.buffer.length < 10) break;
      const big = client.buffer.readBigUInt64BE(2);
      if (big > BigInt(MAX_FRAME)) { closeClient(client, 1009); return; }
      len = Number(big); offset = 10;
    }
    if (len > MAX_FRAME) { closeClient(client, 1009); return; }
    if (client.buffer.length < offset + 4 + len) break;
    const mask = client.buffer.slice(offset, offset + 4);
    const payloadMasked = client.buffer.slice(offset + 4, offset + 4 + len);
    const payload = Buffer.alloc(len);
    for (let i = 0; i < len; i++) payload[i] = payloadMasked[i] ^ mask[i % 4];
    client.buffer = client.buffer.slice(offset + 4 + len);
    client.lastSeen = now();
    try {
      if (opcode === 9) {
        wsSendFrame(client, 10, payload);
      } else if (opcode === 10) {
        client.lastSeen = now();
      } else if (opcode === 8) {
        try { wsSendFrame(client, 8, payload); } catch (_) {}
        try { client.socket.end(); } catch (_) {}
        handleDisconnect(client);
        return;
      } else if (opcode === 1 || opcode === 2) {
        if (opcode === 2) { continue; }
        if (!fin) { client.fragBuffers = [payload]; client.fragOpcode = opcode; if (payload.length > MAX_FRAME) { closeClient(client, 1009); return; } }
        else {
          if (client.fragBuffers) { client.fragBuffers = null; }
          processText(client, payload.toString('utf8'));
        }
      } else if (opcode === 0) {
        if (!client.fragBuffers) { continue; }
        client.fragBuffers.push(payload);
        const total = client.fragBuffers.reduce((a, b) => a + b.length, 0);
        if (total > MAX_FRAME) { closeClient(client, 1009); return; }
        if (fin) {
          const full = Buffer.concat(client.fragBuffers);
          client.fragBuffers = null;
          processText(client, full.toString('utf8'));
        }
      } else {
        continue;
      }
    } catch (e) {
      log('帧处理异常', errMsg(e));
    }
    if (client.dead) return;
  }
}
function processText(client, text) {
  if (Buffer.byteLength(text, 'utf8') > MAX_FRAME) { closeClient(client, 1009); return; }
  const t = now();
  client.msgTimes = client.msgTimes.filter(x => t - x < 1000);
  if (client.msgTimes.length >= 20) { sendError(client, '消息太频繁'); return; }
  client.msgTimes.push(t);
  client.lastSeen = t;
  let msg;
  try { msg = JSON.parse(text); }
  catch (_) { sendError(client, '消息格式错误'); return; }
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') { sendError(client, '消息格式错误'); return; }
  try { handleMessage(client, msg); }
  catch (e) { logError('消息处理异常', e); sendError(client, errMsg(e) || '服务器错误'); }
}
setInterval(() => {
  const t = now();
  for (const client of Array.from(clients)) {
    if (client.dead) continue;
    if (t - client.lastSeen > 60000) { closeClient(client, 1001); handleDisconnect(client); continue; }
    if (t - client.lastPing >= 30000) { client.lastPing = t; try { wsSendFrame(client, 9, Buffer.alloc(0)); } catch (_) {} }
  }
}, 5000);
const roomSweepTimer = setInterval(() => { try { sweepRooms(); } catch (_) {} }, ROOM_SWEEP_MS);
if (roomSweepTimer.unref) roomSweepTimer.unref();
function kickOldClient(guestId, exceptClient) {
  for (const other of clients) {
    if (other !== exceptClient && guestId && other.guestId === guestId && !other.dead) {
      other.kicked = true;
      if (other.roomCode) {
        const room = rooms.get(other.roomCode);
        if (room) { const f = findSeatByGuestId(room, guestId); if (f && f.seat.client === other) { f.seat.client = null; f.seat.connected = false; transferHostIfNeeded(room, f.seat.nickname, f.index); maybeScheduleEmptyDestroy(room); } }
      }
      other.nickname = null; other.roomCode = null;
      try { wsSend(other, { type: 'error', message: '已在其他页面打开' }); } catch (_) {}
      closeClient(other, 1000);
      other._cleaned = true; clients.delete(other); other.dead = true;
    }
  }
}
function handleMessage(client, msg) {
  if(['joinRoom','createRoom'].includes(msg.type)){
      const t=Date.now();
      const attempts=client.roomAttempts=(client.roomAttempts||[]).filter(x=>t-x<10000);
      if(attempts.length>=15)return sendError(client,'请稍后再试');
      attempts.push(t);
    }
    const type = msg.type;
  if (type==='ping') return wsSend(client,{type:'pong',at:now()});
  if (type === 'guest') { doGuest(client, msg); return; }
  if (type === 'login' || type === 'resume') { sendError(client, '页面已更新，请刷新后重试'); return; }
  if (!client.guestId) { sendError(client, '连接中，请稍候'); return; }
  if (client.roomCode && rooms.has(client.roomCode)) touchRoom(rooms.get(client.roomCode));
  if (type === 'leaderboard') {
    wsSend(client, { type: 'leaderboard', rows: [] });
    return;
  }
  if (type === 'history') { doHistory(client, msg); return; }
  if (type === 'createRoom') { doCreateRoom(client, msg); return; }
  if (type === 'joinRoom') { doJoinRoom(client, msg); return; }
  const roomTypes = ['leaveRoom','sitOut','startHand','action','addChips','addBot','removeBot','chat','resetSession','nextHand'];
  if (!roomTypes.includes(type)) { sendError(client, '未知消息类型'); return; }
  const room = client.roomCode ? rooms.get(client.roomCode) : null;
  if (!room) { sendError(client, '不在房间中'); return; }
  const meF = findSeatByNickname(room, client.nickname);
  if (!meF) { sendError(client, '不在房间中'); client.roomCode = null; return; }
  const me = meF.seat;
  if (type === 'chat') {
    if (typeof msg.text !== 'string') { sendError(client, '聊天内容不合法'); return; }
    const text = msg.text.trim();
    if (text.length === 0) { sendError(client, '聊天内容不能为空'); return; }
    if (text.length > 200) { sendError(client, '聊天内容不能超过200字符'); return; }
    const payload = { type: 'chat', nickname: me.nickname, text, ts: now() };
    for (const s of room.seats) if (s && !s.isBot && s.client && !s.client.dead) wsSend(s.client, payload);
    return;
  }
  if (type === 'leaveRoom') {
    const idx = meF.index;
    const code = room.code;
    removeSeatFromRoom(room, idx, client);
    wsSend(client, { type: 'leftRoom' });
    if (rooms.has(code)) log('离开', client.nickname, code);
    return;
  }
  if (type === 'sitOut') {
    const val = !!msg.value;
    if (room.handActive && me.inHand && !me.folded) {
      me.pendingSitOut = val;
      wsSend(client, { type: 'notice', message: val ? '已设置坐出，本手结束后生效' : '已设置回来，本手结束后生效' });
      pushRoomState(room);
    } else {
      if (!val && me.stack <= 0) { sendError(client, '筹码已输光，请房主重置本场'); return; }
      me.sittingOut = val; me.pendingSitOut = null;
      pushRoomState(room);
    }
    return;
  }
  if (type === 'startHand') {
    const seatedCount = room.seats.filter((s) => s).length;
    const elig0 = eligibleSeats(room, false);
    const isHost = room.host === client.nickname;
    log('startHand请求', room.code, '请求者', client.nickname, '是否房主', isHost, 'handActive', !!room.handActive, '在座人数', seatedCount, '可开局人数', elig0.length);
    if (!isHost) {
      const m = '只有房主可以开始牌局（房主是' + room.host + '）';
      log('startHand失败', room.code, client.nickname, m);
      sendError(client, m); return;
    }
    if (room.handActive) {
      const m = '牌局进行中，请等待本手结束';
      log('startHand失败', room.code, client.nickname, m);
      sendError(client, m); return;
    }
    if (elig0.length < 2) {
      const m = startHandBlockedReason(room);
      log('startHand失败', room.code, client.nickname, m);
      sendError(client, m); return;
    }
    try { startHand(room); } catch (e) { const m = errMsg(e); log('startHand失败', room.code, client.nickname, m); sendError(client, m); }
    return;
  }
  if (type === 'nextHand') {
    if (room.handActive) { sendError(client, '牌局进行中'); return; }
    if (room.nextTimer) { clearTimeout(room.nextTimer); room.nextTimer = null; }
    const elig = eligibleSeats(room, false);
    if (elig.length >= 2) { try { startHand(room); } catch (e) { sendError(client, errMsg(e)); } }
    else { sendError(client, startHandBlockedReason(room)); }
    return;
  }
  if (type === 'resetSession') {
    if (room.host !== client.nickname) { sendError(client, '只有房主可以重置本场'); return; }
    if (room.handActive) { sendError(client, '牌局进行中不能重置本场'); return; }
    clearRoomTimers(room);
    room.settling = false;
    room.turnSeq = (room.turnSeq || 0) + 1; room._timerActor = null; room._timerSeq = null; room._afterDoneSeq = null;
    for (const s of room.seats) {
      if (!s) continue;
      s.stack = room.startChips; s.addedChips = 0; s.leftTaken = 0; s.sittingOut = false; s.pendingSitOut = null;
      s.bet = 0; s.totalBet = 0; s.folded = false; s.allIn = false; s.inHand = false; s.holeCards = null;
      chipLog(room.code, s.guestId || s.nickname, room.startChips, 'reset');
    }
    room.leftPlayers = []; room.lastResult = null; room.handState = null; room.handActive = false; room.deadlineTs = null; room.currentDealerSeat = null;
    room.handSeed = null; room.commitment = null;
    const txt = '房主已重置本场，全员筹码恢复 ' + room.startChips;
    sendNoticeRoom(room, txt);
    const chatPayload = { type: 'chat', nickname: '系统', text: txt, ts: now() };
    for (const s of room.seats) if (s && !s.isBot && s.client && !s.client.dead) wsSend(s.client, chatPayload);
    pushRoomState(room);
    return;
  }
  if (type === 'action') {
    handleAction(client, room, me, msg); return;
  }
  if (type === 'addChips') {
    sendError(client, '本房间不允许补码，筹码输光请房主重置本场');
    return;
  }
  if (type === 'addBot') {
    if (room.host !== client.nickname) { sendError(client, '只有房主可以添加机器人'); return; }
    const emptyIdx = room.seats.findIndex(s => !s);
    if (emptyIdx === -1) { sendError(client, '房间已满'); return; }
    let botName = null;
    for (const n of BOT_NAMES) if (!findSeatByNickname(room, n)) { botName = n; break; }
    if (!botName) {
      let k = 2; while (findSeatByNickname(room, '机器人·' + k)) k++;
      botName = '机器人·' + k;
    }
    const bot = makeSeat(botName, true, room.startChips);
    bot.connected = true;
    room.seats[emptyIdx] = bot;
    log('添加机器人', room.code, botName + ' 加入房间（坐' + emptyIdx + '号位）');
    sendNoticeRoom(room, botName + ' 加入房间（坐' + emptyIdx + '号位）');
    pushRoomState(room);
    return;
  }
  if (type === 'removeBot') {
    if (room.host !== client.nickname) { sendError(client, '只有房主可以移除机器人'); return; }
    let idx = -1;
    for (let i = 7; i >= 0; i--) if (room.seats[i] && room.seats[i].isBot) { idx = i; break; }
    if (idx === -1) { sendError(client, '没有机器人'); return; }
    const botNick = room.seats[idx].nickname;
    if (room.handActive && room.seats[idx].inHand) foldSeatIfNeeded(room, botNick);
    if (room.seats[idx]) room.seats[idx] = null;
    sendNoticeRoom(room, botNick + ' 离开房间');
    if (room.handActive && room.handState && room.handState.result) settleHand(room);
    else if (room.handActive) maybeScheduleActorIfChanged(room);
    pushRoomState(room);
    return;
  }
}
function doGuest(client, msg) {
  let token = typeof msg.token === 'string' ? msg.token : '';
  let generated = false;
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) { token = crypto.randomBytes(24).toString('hex'); generated = true; }
  const guestId = 'g_' + sha256Hex('guest:' + token).slice(0, 32);
  kickOldClient(guestId, client);
  if (client.guestId && client.guestId !== guestId && client.roomCode) {
    const r = rooms.get(client.roomCode);
    if (r) { const f = findSeatByGuestId(r, client.guestId); if (f && f.seat.client === client) { f.seat.client = null; f.seat.connected = false; transferHostIfNeeded(r, f.seat.nickname, f.index); maybeScheduleEmptyDestroy(r); } }
    client.roomCode = null; client.nickname = null;
  }
  client.guestId = guestId;
  ensureGuestUser(guestId);
  const stats = userStats(guestId);
  const payload = { type: 'guestOk', stats, at:now() };
  if (generated) payload.token = token;
  let foundRoom = null; let found = null;
  for (const room of rooms.values()) { const f = findSeatByGuestId(room, guestId); if (f) { foundRoom = room; found = f; break; } }
  payload.restoring=!!found;
  if (found) {
    found.seat.client = client; found.seat.connected = true; client.roomCode = foundRoom.code; client.nickname = found.seat.nickname;
    cancelEmptyDestroy(foundRoom); touchRoom(foundRoom);
    wsSend(client, payload);
    pushRoomState(foundRoom);
  } else {
    client.nickname = null;
    wsSend(client, payload);
  }
}
function doHistory(client) {
  const rows = [];
  for (const {summary,label} of ownHistory.all(client.guestId)) {
    try { rows.push(sanitizeResultForViewer(JSON.parse(summary),label)); }
    catch { log('跳过异常历史记录'); }
  }
  wsSend(client,{type:'history',rows});
}
function parseBlindParams(msg, isCreate) {
  let smallBlind = msg.smallBlind === undefined || msg.smallBlind === null ? 2500 : msg.smallBlind;
  let bigBlind = msg.bigBlind === undefined || msg.bigBlind === null ? 5000 : msg.bigBlind;
  let startChips = msg.startChips === undefined || msg.startChips === null ? 500000 : msg.startChips;
  let actionSeconds = msg.actionSeconds === undefined || msg.actionSeconds === null ? 30 : msg.actionSeconds;
  if (!isInt(smallBlind) || smallBlind <= 0) throw new Error('小盲注不合法');
  if (!isInt(bigBlind) || bigBlind <= 0) throw new Error('大盲注不合法');
  if (!isInt(startChips) || startChips <= 0 || startChips > 100000000) throw new Error('初始筹码不合法');
  if (bigBlind < smallBlind) throw new Error('大盲注不能小于小盲注');
  if (!isInt(actionSeconds) || ![10, 15, 20, 30, 60].includes(actionSeconds)) throw new Error('行动时间不合法');
  return { smallBlind, bigBlind, startChips, actionSeconds };
}
function doCreateRoom(client, msg) {
  if (client.roomCode && rooms.has(client.roomCode)) { sendError(client, '已在房间中，请先离开'); return; }
  let params;
  try { params = parseBlindParams(msg, true); } catch (e) { sendError(client, errMsg(e)); return; }
  if (rooms.size >= MAX_ROOMS) { sendError(client, '房间数已达上限，暂时无法创建新房间'); return; }
  const code = generateRoomCode(null);
  if (!code) { sendError(client, '邀请码生成失败'); return; }
  const displayName = playerDisplayName(1);
  const room = {
    code, smallBlind: params.smallBlind, bigBlind: params.bigBlind, startChips: params.startChips, actionSeconds: params.actionSeconds,
    host: displayName, seats: Array(8).fill(null), createdAt: now(), lastActivityAt: now(), nextPlayerNo: 2,
    handState: null, handActive: false, settling: false,
    handSeed: null, commitment: null, deadlineTs: null,
    handTimer: null, botTimer: null, nextTimer: null, emptyTimer: null,
    currentDealerSeat: null, lastResult: null, leftPlayers: [],
    turnSeq: 0, _timerActor: null, _timerSeq: null, _afterDoneSeq: null, _afterRunning: false
  };
  const seat = makeSeat(displayName, false, params.startChips, client.guestId);
  seat.client = client; seat.connected = true;
  room.seats[0] = seat;
  rooms.set(code, room);
  client.roomCode = code; client.nickname = displayName;
  chipLog(code, client.guestId, params.startChips, 'start');
  log('建房', code, '邀请码', code, displayName);
  wsSend(client, buildRoomState(room, client.nickname));
}
function doJoinRoom(client, msg) {
  if (client.roomCode && rooms.has(client.roomCode)) {
    const cur = rooms.get(client.roomCode);
    if (cur && msg.code === cur.code) {
      const f = findSeatByGuestId(cur, client.guestId);
      if (f) { f.seat.client = client; f.seat.connected = true; client.nickname = f.seat.nickname; cancelEmptyDestroy(cur); touchRoom(cur); pushToClientInRoom(cur, client.nickname); return; }
    }
    sendError(client, '已在房间中，请先离开'); return;
  }
  const code = typeof msg.code === 'string' ? msg.code.trim() : '';
  if (!/^\d{6}$/.test(code)) { sendError(client, '邀请码不合法'); return; }
  const room = rooms.get(code);
  if (!room) { sendError(client, '邀请码错误，房间不存在'); return; }
  const existing = findSeatByGuestId(room, client.guestId);
  if (existing) {
    existing.seat.client = client; existing.seat.connected = true; client.roomCode = code; client.nickname = existing.seat.nickname;
    cancelEmptyDestroy(room); touchRoom(room);
    pushToClientInRoom(room, client.nickname);
    return;
  }
  const emptyIdx = room.seats.findIndex(s => !s);
  if (emptyIdx === -1) { sendError(client, '房间已满'); return; }
  const displayName = nextDisplayName(room);
  const seat = makeSeat(displayName, false, room.startChips, client.guestId);
  seat.client = client; seat.connected = true;
  room.seats[emptyIdx] = seat;
  client.roomCode = code; client.nickname = displayName;
  cancelEmptyDestroy(room); touchRoom(room);
  if (room.leftPlayers) room.leftPlayers = room.leftPlayers.filter(x => x.guestId !== client.guestId);
  chipLog(code, client.guestId, room.startChips, 'start');
  log('加入房间', code, '邀请码', code, client.nickname, 'seat', emptyIdx);
  sendNoticeRoom(room, client.nickname + ' 加入房间并等额上桌 ' + room.startChips + '（坐' + emptyIdx + '号位）');
  pushRoomState(room);
}
function handleAction(client, room, me, msg) {
  const action = msg.action;
  const allowed = ['fold','check','call','raise','allin'];
  if (!allowed.includes(action)) { sendError(client, '行动不合法'); return; }
  let amount = msg.amount;
  if (amount !== undefined && amount !== null && !isInt(amount)) { sendError(client, '下注金额必须为整数'); return; }
  if (action === 'raise' && !isInt(amount)) { sendError(client, '下注金额必须为整数'); return; }
  if (!room.handActive || !room.handState) { sendError(client, '当前没有进行中的牌局'); return; }
  if (msg.turnSeq !== undefined && msg.turnSeq !== null) {
    const seq = Number(msg.turnSeq);
    if (!Number.isInteger(seq) || seq !== (room.turnSeq || 0)) { sendError(client, '过期行动，请等待最新回合'); return; }
  }
  if (actorNickname(room) !== client.nickname) { sendError(client, '还没轮到你行动'); return; }
  let legal = null;
  try { legal = legalActions(room.handState, client.nickname); } catch (e) { sendError(client, errMsg(e)); return; }
  if (!legal) { sendError(client, '现在不能行动'); return; }
  if (action === 'raise') {
    if (!legal.canRaise) { sendError(client, '无法加注'); return; }
    if (amount < legal.minRaiseTo || amount > legal.maxRaiseTo) { sendError(client, '加注金额不合法'); return; }
  }
  if (action === 'check' && !legal.canCheck) { sendError(client, '无法过牌'); return; }
  if (action === 'fold' && !legal.canFold) { sendError(client, '无法弃牌'); return; }
  if (action === 'call' && legal.callAmount === 0 && legal.canCheck) { sendError(client, '无需跟注'); return; }
  try {
    doAction(room, client.nickname, action, amount);
  } catch (e) { sendError(client, errMsg(e)); return; }
  afterAction(room);
}
let shuttingDown = false;
function gracefulShutdown(reason, exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;
  const code = typeof exitCode === 'number' ? exitCode : 0;
  try { log('服务关闭 ' + reason); } catch (e) {}
  setTimeout(() => { process.exit(code); }, 1000);
  try {
    if (typeof rooms !== 'undefined' && rooms) {
      const roomIds = rooms instanceof Map ? [...rooms.keys()] : Object.keys(rooms);
      for (const roomId of roomIds) { try { destroyRoom(roomId, 'shutdown'); } catch (e) {} }
    }
  } catch (e) {}
  try {
    if (typeof clients !== 'undefined' && clients) {
      for (const c of [...clients.values()]) {
        try { closeClient(c, 1001); } catch (e) {}
        try { if (c && c.socket && !c.socket.destroyed) c.socket.destroy(); } catch (e) {}
      }
    }
  } catch (e) {}
  try {
    if (typeof server !== 'undefined' && server) {
      server.close(() => { try { if (typeof db !== 'undefined' && db && typeof db.close === 'function') db.close(); } catch (e) {} process.exit(code); });
    } else {
      try { if (typeof db !== 'undefined' && db && typeof db.close === 'function') db.close(); } catch (e) {}
      process.exit(code);
    }
  } catch (e) { process.exit(code); }
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM', 0));
process.on('SIGINT', () => gracefulShutdown('SIGINT', 0));
process.on('uncaughtException', (e) => { try { logError('uncaughtException', e); } catch (_) {} gracefulShutdown('uncaughtException', 1); });
process.on('unhandledRejection', (e) => { try { logError('unhandledRejection', e); } catch (_) {} gracefulShutdown('unhandledRejection', 1); });
server.listen(PORT, () => { log('服务启动 PORT=' + PORT + ' DB=' + DB_PATH); });
