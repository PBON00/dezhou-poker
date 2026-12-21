'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { evaluate, shuffleDeck, createHand, legalActions, applyAction } = require('../poker.js');

const rankMap = { '2':0,'3':1,'4':2,'5':3,'6':4,'7':5,'8':6,'9':7,'T':8,'J':9,'Q':10,'K':11,'A':12 };
const suitMap = { 's':0,'h':1,'c':2,'d':3 };
function C(s){ return suitMap[s.slice(-1)]*13 + rankMap[s.slice(0,-1)]; }
function cards(arr){ return arr.map(C); }

function deckFor(holesBySeat, board, dealerIndex){
  const n = holesBySeat.length;
  const sb = n===2 ? dealerIndex : (dealerIndex+1)%n;
  const deck=[];
  for(let r=0;r<2;r++){
    for(let k=0;k<n;k++){
      const idx=(sb+k)%n;
      deck.push(C(holesBySeat[idx][r]));
    }
  }
  for(const b of board) deck.push(C(b));
  const used=new Set(deck);
  for(let c=0;c<52 && deck.length<52;c++) if(!used.has(c)) deck.push(c);
  return deck;
}
function mkPlayers(ids, stacks){
  return ids.map((id,i)=>({id, stack: stacks[i]}));
}

test('牌型判定顺序与细节', () => {
  const sf = evaluate(cards(['As','Ks','Qs','Js','Ts','2c','3d']));
  const quads = evaluate(cards(['Ac','Ad','Ah','As','Kd','2c','3d']));
  const full = evaluate(cards(['Ac','Ad','Ah','Ks','Kd','2c','3d']));
  const flush = evaluate(cards(['As','Ks','9s','6s','3s','2c','3d']));
  const straight = evaluate(cards(['Ac','Kd','Qh','Js','Ts','2c','3d']));
  const trips = evaluate(cards(['Ac','Ad','Ah','Ks','Qd','2c','3d']));
  const twoPair = evaluate(cards(['Ac','Ad','Kh','Ks','Qd','2c','3d']));
  const pair = evaluate(cards(['Ac','Ad','Kh','Qs','9d','2c','3d']));
  const high = evaluate(cards(['Ac','Kd','Qh','Js','9s','2c','3d']));
  assert.ok(sf.score > quads.score && quads.score > full.score && full.score > flush.score && flush.score > straight.score && straight.score > trips.score && trips.score > twoPair.score && twoPair.score > pair.score && pair.score > high.score);
  assert.strictEqual(sf.category,8); assert.strictEqual(quads.category,7); assert.strictEqual(full.category,6);
  assert.strictEqual(flush.category,5); assert.strictEqual(straight.category,4); assert.strictEqual(trips.category,3);
  assert.strictEqual(twoPair.category,2); assert.strictEqual(pair.category,1); assert.strictEqual(high.category,0);
  assert.strictEqual(sf.name,'皇家同花顺');
  assert.strictEqual(quads.name,'四条A');
  assert.strictEqual(full.name,'葫芦：三条A 一对K');
  assert.strictEqual(flush.name,'同花A高');
  assert.strictEqual(straight.name,'顺子10到A');
  assert.strictEqual(trips.name,'三条A');
  assert.strictEqual(twoPair.name,'一对A 一对K');
  assert.strictEqual(pair.name,'一对A');
  assert.strictEqual(high.name,'高牌A');

  assert.strictEqual(evaluate(cards(['Ac','2d','3h','4s','5c','9h','Kd'])).name,'顺子A到5');
  assert.strictEqual(evaluate(cards(['5c','6d','7h','8s','9c','Kd','2h'])).name,'顺子5到9');
  assert.strictEqual(evaluate(cards(['Ac','2c','3c','4c','5c','9d','Kh'])).name,'同花顺A到5');
  assert.strictEqual(evaluate(cards(['9s','Ts','Js','Qs','Ks','2d','3h'])).name,'同花顺9到K');
  const wheel = evaluate(cards(['Ac','2d','3h','4s','5c','Kd','Qd']));
  const six = evaluate(cards(['6c','2d','3h','4s','5c','Kd','Qd']));
  assert.strictEqual(wheel.category,4); assert.strictEqual(six.category,4);
  assert.ok(six.score > wheel.score);

  const fullA = evaluate(cards(['Ac','Ad','Ah','2s','2d','9c','8d']));
  const fullK = evaluate(cards(['Kc','Kd','Kh','As','Ad','9c','8d']));
  assert.ok(fullA.score > fullK.score);

  const tpKickerQ = evaluate(cards(['Ac','Ad','Kh','Ks','Qd','2c','3d']));
  const tpKickerJ = evaluate(cards(['Ac','Ad','Kh','Ks','Jd','2c','3d']));
  assert.ok(tpKickerQ.score > tpKickerJ.score);

  const flushA = evaluate(cards(['As','Ks','9s','6s','3s','2c','3d']));
  const flushB = evaluate(cards(['As','Qs','9s','6s','3s','2c','3d']));
  assert.ok(flushA.score > flushB.score);

  const tie1 = evaluate(cards(['Ac','Kd','Qh','Js','9s','2c','3d']));
  const tie2 = evaluate(cards(['Ad','Kh','Qs','Jc','9d','2s','3h']));
  assert.strictEqual(tie1.score, tie2.score);
});

test('shuffleDeck determinism', () => {
  const a = shuffleDeck('hello');
  const b = shuffleDeck('hello');
  assert.deepStrictEqual(a,b);
  assert.strictEqual(new Set(a).size,52);
  assert.notDeepStrictEqual(a, shuffleDeck('other'));
});

test('单挑盲注与行动顺序 + 3人位置 + 大盲 option', () => {
  const deck = deckFor([['2c','3d'],['4c','5d']], ['6c','7d','8h','9s','2h'], 0);
  let st = createHand({players: mkPlayers(['A','B'],[1000,1000]), dealerIndex:0, smallBlind:10, bigBlind:20, deck});
  assert.strictEqual(st.players[0].bet,10);
  assert.strictEqual(st.players[1].bet,20);
  assert.strictEqual(st.actorIndex,0);
  applyAction(st,'A','call');
  assert.strictEqual(st.actorIndex,1);
  const la = legalActions(st,'B');
  assert.strictEqual(la.canCheck,true);
  assert.strictEqual(la.canRaise,true);
  applyAction(st,'B','check');
  assert.strictEqual(st.phase,'flop');
  assert.strictEqual(st.actorIndex,1);
  applyAction(st,'B','check');
  applyAction(st,'A','check');
  assert.strictEqual(st.phase,'turn');
  assert.strictEqual(st.actorIndex,1);

  const deck3 = deckFor([['2c','3d'],['4c','5d'],['6c','7d']], ['8h','9s','Th','2h','3h'], 0);
  st = createHand({players: mkPlayers(['P0','P1','P2'],[1000,1000,1000]), dealerIndex:0, smallBlind:10, bigBlind:20, deck:deck3});
  assert.strictEqual(st.players[1].bet,10);
  assert.strictEqual(st.players[2].bet,20);
  assert.strictEqual(st.actorIndex,0);
});

test('最小加注与非法加注不变状态', () => {
  const deck = deckFor([['2c','3d'],['4c','5d'],['6c','7d']], ['8h','9s','Th','2h','3h'], 0);
  const st = createHand({players: mkPlayers(['P0','P1','P2'],[1000,1000,1000]), dealerIndex:0, smallBlind:10, bigBlind:20, deck});
  applyAction(st,'P0','raise',60);
  let la = legalActions(st,'P1');
  assert.strictEqual(la.minRaiseTo,100);
  assert.strictEqual(la.maxRaiseTo,1000);
  const snap = JSON.stringify({players:st.players,pot:st.pot,currentBet:st.currentBet,actorIndex:st.actorIndex,board:st.board});
  assert.throws(()=>applyAction(st,'P1','raise',80));
  const snap2 = JSON.stringify({players:st.players,pot:st.pot,currentBet:st.currentBet,actorIndex:st.actorIndex,board:st.board});
  assert.strictEqual(snap,snap2);
  applyAction(st,'P1','raise',100);
  la = legalActions(st,'P2');
  assert.strictEqual(la.minRaiseTo,140);
});

test('短码全下不重开加注', () => {
  function build(){
    const holes=[['2c','3d'],['4c','5d'],['6h','7d'],['8c','9d']];
    const deck = deckFor(holes, ['Th','Jh','Qh','2h','3h'], 0);
    const st = createHand({players: mkPlayers(['P0','P1','P2','P3'],[1000,80,1000,1000]), dealerIndex:0, smallBlind:10, bigBlind:20, deck});
    applyAction(st,'P3','raise',60);
    applyAction(st,'P0','call');
    applyAction(st,'P1','allin');
    return st;
  }
  let st = build();
  assert.strictEqual(st.players[1].bet,80);
  assert.strictEqual(st.actorIndex,2);
  let la = legalActions(st,'P2');
  assert.strictEqual(la.canRaise,true);
  applyAction(st,'P2','call');
  assert.strictEqual(st.actorIndex,3);
  la = legalActions(st,'P3');
  assert.strictEqual(la.canRaise,false);
  assert.strictEqual(la.callAmount,20);
  assert.throws(()=>applyAction(st,'P3','raise',200));
});

test('边池与退款分层', () => {
  const holes=[['Tc','3d'],['Ah','3s'],['Kd','4c']];
  const board=['As','Kh','Qc','Jd','2s'];
  const deck = deckFor(holes, board, 0);
  const st = createHand({players: mkPlayers(['P0','P1','P2'],[100,300,500]), dealerIndex:0, smallBlind:10, bigBlind:20, deck});
  applyAction(st,'P0','allin');
  applyAction(st,'P1','allin');
  applyAction(st,'P2','allin');
  assert.strictEqual(st.phase,'done');
  assert.strictEqual(st.result.showdown,true);
  assert.strictEqual(st.board.length,5);
  assert.strictEqual(st.result.payouts['P0'],300);
  assert.strictEqual(st.result.payouts['P1'],400);
  assert.strictEqual(st.result.refunds['P2'],200);
  assert.deepStrictEqual(st.players.map(p=>p.stack),[300,400,200]);
  assert.strictEqual(st.players.reduce((s,p)=>s+p.stack,0),900);
  assert.ok(st.result.hands['P0'] && st.result.hands['P1'] && st.result.hands['P2']);
});

test('分池奇数筹码给庄家左手第一位赢家', () => {
  const holes=[['2c','3d'],['2d','4h'],['4c','5d']];
  const board=['Ts','Jh','Qc','Kd','As'];
  const deck = deckFor(holes, board, 0);
  const st = createHand({players: mkPlayers(['P0','P1','P2'],[1000,1000,1000]), dealerIndex:0, smallBlind:5, bigBlind:15, deck});
  applyAction(st,'P0','raise',30);
  applyAction(st,'P1','call');
  applyAction(st,'P2','fold');
  while(st.phase!=='done'){
    const actor = st.players[st.actorIndex];
    const la = legalActions(st, actor.id);
    assert.ok(la, 'expected legal actions');
    if(la.canCheck) applyAction(st, actor.id, 'check');
    else applyAction(st, actor.id, 'call');
  }
  assert.strictEqual(st.result.showdown,true);
  assert.strictEqual(st.result.payouts['P0'] + st.result.payouts['P1'],75);
  assert.strictEqual(st.result.payouts['P1'],38);
  assert.strictEqual(st.result.payouts['P0'],37);
  assert.strictEqual(st.players.reduce((s,p)=>s+p.stack,0),3000);
});

test('未被跟注退回', () => {
  const deck = deckFor([['2c','3d'],['4c','5d']], ['6c','7d','8h','9s','2h'], 0);
  const st = createHand({players: mkPlayers(['A','B'],[1000,1000]), dealerIndex:0, smallBlind:10, bigBlind:20, deck});
  applyAction(st,'A','allin');
  applyAction(st,'B','fold');
  assert.strictEqual(st.phase,'done');
  assert.strictEqual(st.result.showdown,false);
  assert.deepStrictEqual(st.result.hands,{});
  assert.strictEqual(st.result.payouts['A'],40);
  assert.strictEqual(st.result.refunds['A'],980);
  assert.strictEqual(st.players[0].stack,1020);
  assert.strictEqual(st.players[1].stack,980);
});

test('全下自动发完与只剩一人不摊牌', () => {
  const deck = deckFor([['Ac','Kd'],['2c','3d']], ['6c','7d','8h','9s','Th'], 0);
  const st = createHand({players: mkPlayers(['A','B'],[200,200]), dealerIndex:0, smallBlind:10, bigBlind:20, deck});
  applyAction(st,'A','allin');
  applyAction(st,'B','allin');
  assert.strictEqual(st.phase,'done');
  assert.strictEqual(st.result.showdown,true);
  assert.strictEqual(st.board.length,5);
  assert.strictEqual(st.players.reduce((s,p)=>s+p.stack,0),400);
});

test('随机模拟守恒 2000手', () => {
  let rngState = 0x12345678;
  const rand = () => {
    rngState |= 0; rngState = (rngState + 0x6D2B79F5) | 0;
    let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const ri = (n) => Math.floor(rand()*n);
  for(let hand=0; hand<2000; hand++){
    const n = 2 + ri(7);
    const stacks = Array.from({length:n}, () => 50 + ri(950));
    const total = stacks.reduce((s,v)=>s+v,0);
    const players = stacks.map((stack,i)=>({id:'P'+i, stack}));
    const dealerIndex = ri(n);
    const smallBlind = rand()<0.5?5:10;
    const bigBlind = smallBlind*2;
    const st = createHand({players, dealerIndex, smallBlind, bigBlind, seed:'hand-'+hand});
    let guard=0;
    while(st.phase!=='done' && guard++<10000){
      const actor = st.players[st.actorIndex];
      assert.ok(actor, 'actor exists hand '+hand);
      const la = legalActions(st, actor.id);
      assert.ok(la, 'legal actions hand '+hand);
      const opts=[];
      if(la.canCheck) opts.push('check');
      if(!la.canCheck) opts.push('call');
      opts.push('fold');
      if(la.canRaise) { opts.push('raise'); opts.push('allin'); }
      let choice = opts[ri(opts.length)];
      if(choice==='fold' && la.canCheck) choice='check';
      if(choice==='check') applyAction(st, actor.id, 'check');
      else if(choice==='call') applyAction(st, actor.id, 'call');
      else if(choice==='fold') applyAction(st, actor.id, 'fold');
      else if(choice==='allin') applyAction(st, actor.id, 'allin');
      else if(choice==='raise'){
        const amt = la.minRaiseTo + ri(Math.max(1, la.maxRaiseTo - la.minRaiseTo + 1));
        applyAction(st, actor.id, 'raise', amt);
      }
    }
    assert.strictEqual(st.phase,'done', 'hand '+hand+' done');
    assert.ok(st.board.length>=0 && st.board.length<=5);
    if(st.result && st.result.showdown) assert.strictEqual(st.board.length,5);
    assert.strictEqual(st.players.reduce((s,p)=>s+p.stack,0), total, 'conservation hand '+hand);
    for(const p of st.players) assert.ok(p.stack>=0, 'non-negative stack hand '+hand);
  }
});
