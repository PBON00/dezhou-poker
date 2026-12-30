'use strict';
const fs = require('node:fs');
const path = require('node:path');
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function near(a, b, tol) { return Math.abs(a - b) <= tol; }
const SUFFIX = '(?:(?:\\.|#|:){1,2}[\\w-]+(?:\\([^)]*\\))?|\\[[^\\]]*\\])*';
function ruleBodies(html, selectorRe) {
  const bodies = []; let flags = selectorRe.flags || '';
  if (!flags.includes('g')) flags += 'g'; flags = flags.replace('y', '');
  const re = new RegExp(selectorRe.source + SUFFIX + '\\s*\\{([^}]*)\\}', flags);
  let m; while ((m = re.exec(html)) !== null) bodies.push(m[1]);
  return bodies;
}
function firstRuleBody(html, selectorRe) { const b = ruleBodies(html, selectorRe); return b.length ? b[0] : null; }
function mediaBlocks(html, queryRe) {
  const out = []; const re = new RegExp(queryRe.source, 'g'); let m;
  while ((m = re.exec(html)) !== null) {
    let i = html.indexOf('{', m.index); if (i < 0) continue;
    let depth = 0; const start = i;
    for (; i < html.length; i++) {
      if (html[i] === '{') depth++;
      else if (html[i] === '}') { depth--; if (depth === 0) { out.push(html.slice(start + 1, i)); break; } }
    }
  }
  return out;
}
function fontSizeOf(body) { if (!body) return null; const m = /font-size\s*:\s*([0-9]*\.?[0-9]+)px/.exec(body); return m ? Number(m[1]) : null; }
function allRules(html) {
  const out = []; const re = /([^{}]+)\{([^}]*)\}/g; let m;
  while ((m = re.exec(html)) !== null) out.push({ selector: m[1].trim(), body: m[2] });
  return out;
}
function resolveVarColor(html, name) {
  const re = new RegExp('--' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:\\s*(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\\b');
  const m = re.exec(html); return m ? m[1] : null;
}
function colorTokenInDecl(html, declText) {
  if (!declText) return null;
  const hexM = /#([0-9a-fA-F]{6}\b|[0-9a-fA-F]{3}\b)/.exec(declText);
  const varM = /var\(\s*(--[\w-]+)\s*\)/.exec(declText);
  if (varM) { const r = resolveVarColor(html, varM[1].slice(2)); if (r) return r; }
  return hexM ? '#' + hexM[1] : null;
}
function hexToRgb(token) {
  let h = token.slice(1); if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), hex: h };
}
function extractFnBody(html, defRe) {
  const def = defRe.exec(html); assert(def, 'function definition not found: ' + defRe);
  const brace = html.indexOf('{', def.index + def[0].length); assert(brace >= 0, 'function body not found');
  let depth = 0, quote = null;
  for (let i = brace; i < html.length; i++) {
    const ch = html[i];
    if (quote) { if (ch === quote && html[i - 1] !== '\\') quote = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return html.slice(brace + 1, i); }
  }
  throw new Error('function body not closed');
}
function main() {
  const htmlPath = path.join(__dirname, '..', 'public', 'index.html');
  assert(fs.existsSync(htmlPath), 'index.html not found: ' + htmlPath);
  const html = fs.readFileSync(htmlPath, 'utf8');
  // --- 防回归：重复 id + $("id") 引用必须全部存在于 HTML（防 stPot2 类登录卡死） ---
  const staticIds = [];
  for (const m of html.matchAll(/\bid\s*=\s*"([^"]+)"/g)) staticIds.push(m[1]);
  for (const m of html.matchAll(/\bid\s*=\s*'([^']+)'/g)) staticIds.push(m[1]);
  const seenId = new Set(), dupIds = [];
  for (const id of staticIds) { if (seenId.has(id)) dupIds.push(id); seenId.add(id); }
  assert(dupIds.length === 0, 'duplicate id(s) in HTML: ' + dupIds.join(','));
  const dynamicIds = new Set();
  for (const m of html.matchAll(/\.id\s*=\s*["']([\w-]+)["']/g)) dynamicIds.add(m[1]);
  const idSet = new Set([...staticIds, ...dynamicIds]);
  const dollarRefs = new Set();
  for (const m of html.matchAll(/\$\(\s*["']([A-Za-z][\w-]*)["']\s*\)/g)) dollarRefs.add(m[1]);
  assert(dollarRefs.size > 20, 'too few literal $("id") refs found: ' + dollarRefs.size);
  for (const ref of dollarRefs) assert(idSet.has(ref), '$("' + ref + '") references missing id (not in HTML ids)');
  assert(idSet.has('stPot2'), 'stPot2 id must exist');
  const _defaultsHtml = typeof html !== 'undefined' ? html : fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const _inputHasValue = (id, value) => {
    const reIdFirst = new RegExp(`<input[^>]*\\bid=["']${id}["'][^>]*\\bvalue=["']${value}["'][^>]*>`);
    const reValueFirst = new RegExp(`<input[^>]*\\bvalue=["']${value}["'][^>]*\\bid=["']${id}["'][^>]*>`);
    return reIdFirst.test(_defaultsHtml) || reValueFirst.test(_defaultsHtml);
  };
  assert(_inputHasValue('smallBlind', '2500'), 'smallBlind default value must be 2500');
  assert(_inputHasValue('bigBlind', '5000'), 'bigBlind default value must be 5000');
  assert(_inputHasValue('startChips', '500000'), 'startChips default value must be 500000');
  assert(_defaultsHtml.includes('||2500'), 'createRoom fallback must include ||2500');
  assert(_defaultsHtml.includes('||5000'), 'createRoom fallback must include ||5000');
  assert(_defaultsHtml.includes('||500000'), 'createRoom fallback must include ||500000');
  assert(_defaultsHtml.includes('2,500'), 'tutorial must include 2,500');
  assert(_defaultsHtml.includes('500,000'), 'tutorial must include 500,000');
assert(_defaultsHtml.includes('preFoldBtn'), 'tutorial must include preFoldBtn');
assert(_defaultsHtml.includes('preCallBtn'), 'tutorial must include preCallBtn');
assert(_defaultsHtml.includes('emojiRow'), 'tutorial must include emojiRow');
assert(/data-emoji|emojiRow|emoji-btn|表情/.test(_defaultsHtml), 'tutorial must include emoji button');
assert(/playBeep|playSettlement|playSettle|settleSound|settlementSound|playWinSound|playSound/.test(_defaultsHtml), 'tutorial must include settlement sound function');
const _animHtml89 = (typeof html === 'string' ? html : '') + (typeof _defaultsHtml === 'string' ? _defaultsHtml : '');
assert(_animHtml89.includes('dealIn'), 'html must include dealIn animation');
assert(_animHtml89.includes('flipIn'), 'html must include flipIn animation');
assert(_animHtml89.includes('winnerGlow'), 'html must include winnerGlow animation');
assert(_animHtml89.includes('flyChip'), 'html must include flyChip');
assert(_animHtml89.includes('animToggleBtn'), 'html must include animToggleBtn');
assert(_animHtml89.includes('px_anim'), 'html must include px_anim');
assert(_animHtml89.includes('spawnFlyChip'), 'html must include spawnFlyChip');
assert(/animOff/.test(_animHtml89), 'body.animOff / animOff must exist');
  // --- 一屏无滚动 / 主网格 / actionBar 非 fixed / banner fixed ---
  const tableScreenBody = firstRuleBody(html, /#tableScreen/);
  assert(tableScreenBody, '#tableScreen rule not found');
  assert(/height\s*:\s*100dvh/.test(tableScreenBody), '#tableScreen must have height:100dvh');
  assert(/overflow\s*:\s*hidden/.test(tableScreenBody), '#tableScreen must have overflow:hidden (一屏无滚动)');
  assert(/grid-template-columns:[^;}]*280px\s+1fr\s+300px/.test(html), 'main grid must be 280px 1fr 300px');
  assert(html.includes('id="tableScreen"'), 'missing #tableScreen element');
  for (const b of ruleBodies(html, /(?:#actionBar|\.actionBar)/)) assert(!/position\s*:\s*fixed/.test(b), 'actionBar must not be position:fixed');
  assert(html.includes('actionBar'), 'missing actionBar element');
  const resultBannerBodies = ruleBodies(html, /(?:#resultBanner|\.resultBanner|\.banner(?![\w-])(?!\s+(?:[.#:>~+\[*])|\s+[a-zA-Z]))/);
  assert(resultBannerBodies.length, 'resultBanner rule not found');
  assert(resultBannerBodies.some((b) => /position\s*:\s*fixed/.test(b)), 'resultBanner (.banner) must be position:fixed');
  assert(html.includes('resultBanner'), 'missing resultBanner element');
  // --- 手机端：单列 + drawerToggle ---
  const mobileBlocks = mediaBlocks(html, /@media\s*\([^)]*max-width\s*:\s*820px[^)]*\)/);
  assert(mobileBlocks.length, 'missing @media (max-width:820px) block');
  const mobile = mobileBlocks.join('\n');
  const firstMobile = mobileBlocks[0];
  assert(/\.mainGrid\s*\{[^}]*display\s*:\s*flex[^}]*flex-direction\s*:\s*column/.test(mobile) || /grid-template-columns\s*:\s*1fr\b/.test(mobile), 'mobile layout must be single-column');
  const mobileDrawer = firstRuleBody(firstMobile, /(?:#drawerToggle|\.drawerToggle)/);
  assert(mobileDrawer && /display\s*:\s*(block|flex|inline-flex|grid)/.test(mobileDrawer), 'drawerToggle must be shown on mobile');
  const baseHtml = html.split(firstMobile).join('');
  assert(ruleBodies(baseHtml, /(?:#drawerToggle|\.drawerToggle)/).some((b) => /display\s*:\s*none/.test(b)), 'drawerToggle must be display:none on wide screens');
  assert(html.includes('drawerToggle'), 'missing drawerToggle element');
  // --- 字体栈 ---
  const bodyBody = firstRuleBody(html, /\bbody\b/);
  assert(bodyBody, 'body rule not found');
  const fontVarDef = (name) => { const m = new RegExp('--' + name + '\\s*:\\s*([^;}]+)').exec(html); return m ? m[1].trim() : null; };
  assert(fontVarDef('fontClear') && /PingFang\s+SC/.test(fontVarDef('fontClear')) && /Microsoft\s+YaHei/.test(fontVarDef('fontClear')), '--fontClear must include PingFang SC/Microsoft YaHei');
  assert(/font-family\s*:\s*var\(\s*--fontClear\s*\)/.test(html), 'html/body must use var(--fontClear)');
  assert(!/font-weight\s*:\s*900\b/.test(html), 'must not use font-weight:900');
  const lhM = /line-height\s*:\s*([0-9]*\.?[0-9]+)/.exec(html);
  assert(lhM && Number(lhM[1]) >= 1.4 && Number(lhM[1]) <= 1.65, 'body line-height must be 1.4-1.65');
  const titleBodies = [];
  for (const sel of [/\bh1\b/, /\.winTitle(?![\w-])/]) for (const b of ruleBodies(html, sel)) titleBodies.push(b);
  assert(titleBodies.some((b) => /font-family\s*:[^;}]*FusionPixel/.test(b)), 'title must use FusionPixel');
  assert(/@font-face[^}]*FusionPixel/.test(html) && html.includes('fusion-pixel'), 'missing FusionPixel @font-face/source');
  // --- 背景中性深色 + 绿色桌面 ---
  const bgToken = colorTokenInDecl(html, (/background(?:-color)?\s*:\s*([^;}]+)/.exec(bodyBody) || [])[1]);
  assert(bgToken, 'body background not found');
  const bgc = hexToRgb(bgToken);
  assert(Math.max(bgc.r, bgc.g, bgc.b) - Math.min(bgc.r, bgc.g, bgc.b) <= 24 && Math.max(bgc.r, bgc.g, bgc.b) < 80, 'outer background must be neutral dark');
  assert(!html.includes('3px 3px 0 #000'), 'must not contain hard shadow 3px 3px 0 #000');
  assert(!/tableWrap:before/.test(html) || !/border\s*:[^;}]*dashed/.test(html), 'dashed tableWrap:before must be removed');
  let greenFelt = false;
  for (const m of html.matchAll(/--table\s*:\s*(#[0-9a-fA-F]{6})\b/g)) { const c = hexToRgb(m[1]); if (c.g > c.r && c.g >= c.b) greenFelt = true; }
  assert(greenFelt, 'green felt must be retained');
  // --- 主题成套 ---
  const themeByBg = new Map();
  for (const rule of allRules(html)) {
    const parts = rule.selector.split(',').map((s) => s.trim());
    if (!parts.some((p) => p.includes('[data-theme') || /(^|\s):root\b/.test(p) || p === ':root')) continue;
    const getVar = (n) => { const vm = new RegExp('--' + n + '\\s*:\\s*(#[0-9a-fA-F]{6})\\b').exec(rule.body); return vm ? vm[1] : null; };
    const tBg = getVar('bg'), tPanel = getVar('panel'), tTable = getVar('table');
    if (!tBg || !tTable) continue;
    const key = hexToRgb(tBg).hex.toLowerCase();
    if (!themeByBg.has(key)) themeByBg.set(key, { bg: tBg, panel: tPanel, table: tTable, selector: rule.selector });
  }
  const themeList = [...themeByBg.values()];
  assert(themeList.length >= 4, 'themes >=4 (actual=' + themeList.length + ')');
  assert(new Set(themeList.map((t) => hexToRgb(t.bg).hex.toLowerCase())).size === themeList.length, 'theme --bg must differ');
  assert(new Set(themeList.map((t) => hexToRgb(t.table).hex.toLowerCase())).size === themeList.length, 'theme --table must differ');
  for (const t of themeList) { assert(t.panel, 'theme must define --panel'); const c = hexToRgb(t.bg); assert(!(c.r <= 35 && c.g <= 35 && c.b <= 35), 'theme --bg must not be near-pure-black'); }
  assert(/THEMES\s*=\s*\[[^\]]*"green"[^\]]*"blue"[^\]]*"red"[^\]]*"purple"/.test(html), 'THEMES must include green/blue/red/purple');
  const cycleSeg = html.slice(html.search(/function\s+cycleTheme/), html.search(/function\s+cycleTheme/) + 600);
  assert(cycleSeg.includes('THEMES.length') && !/%\s*3(?![0-9])/.test(cycleSeg), 'cycleTheme must use THEMES.length');
  assert(html.includes('theme-color'), 'missing meta theme-color sync');
  // --- 筹码徽章 ---
  const chipBodies = ruleBodies(html, /(?:\.chipBadge|\.chip(?![\w-]))/);
  assert(chipBodies.length && chipBodies.some((b) => /border-radius\s*:\s*50%/.test(b)), 'chip must be circular');
  for (const b of chipBodies) assert(!/#fde047/i.test(b), 'chip must not be yellow');
  // --- 座位（新紧凑设计）：118 / 手机92，自己小名牌 meSeat，下注胶囊 betCapsule，数字不省略 ---
  const seatBody = ruleBodies(html, /\.seat(?![\w.-])/).find((b) => b.includes('width:')) || '';
  assert(seatBody, '.seat rule not found');
  assert(/width\s*:\s*118px/.test(seatBody), '.seat width must be 118px (actual body=' + seatBody + ')');
  assert(/max-width\s*:\s*118px/.test(seatBody), '.seat max-width must be 118px');
  assert(!/height\s*:\s*[0-9]+\s*px/.test(seatBody), '.seat height must be auto, not fixed px');
  assert(!/overflow\s*:\s*hidden/.test(seatBody), '.seat must not have overflow:hidden');
  const seatRadiusM = /border-radius\s*:\s*([0-9]*\.?[0-9]+)px/.exec(seatBody);
  assert(seatRadiusM && Number(seatRadiusM[1]) >= 10, '.seat border-radius >=10px');
  assert(/box-shadow\s*:\s*[^;}]*rgba\s*\(/.test(seatBody), '.seat must have soft rgba box-shadow');
  assert(!/box-shadow\s*:\s*[^;}]*3px\s+3px\s+0\b/.test(seatBody), '.seat must not have hard shadow');
  const seatBorderM = /(?:^|[;\n])\s*border\s*:\s*([^;}]+)/.exec(seatBody);
  assert(seatBorderM && Number((/([0-9]*\.?[0-9]+)px/.exec(seatBorderM[1]) || [0, 1])[1]) <= 2, '.seat border must be thin <=2px');
  assert(/\.seat\.meSeat\s*\{[^}]*width\s*:\s*auto/.test(html) && /\.seat\.meSeat/.test(html), 'own seat must be compact meSeat (width:auto/nameplate)');
  assert(/meSeat/.test(html) && html.includes('meSeat'), 'missing meSeat own-seat nameplate');
  assert(/\.betCapsule\s*\{/.test(html) && html.includes('betCapsule'), 'missing betCapsule bet capsule');
  assert(/\.betCapsule\s+\.bet\s*\{[^}]*white-space\s*:\s*nowrap/.test(html), '.betCapsule .bet must be nowrap (number not clipped)');
  const infoBarBodies = allRules(html).filter(r=>/\.seatInfoBar\s+\.stackTxt/.test(r.selector)).map(r=>r.body);
  assert(infoBarBodies.length, '.seatInfoBar .stackTxt rule not found');
  for (const b of infoBarBodies) assert(!/text-overflow\s*:\s*ellipsis/.test(b), 'seat stack/net numbers must not use ellipsis');
  assert(infoBarBodies.some((b) => /text-overflow\s*:\s*clip/.test(b) && /white-space\s*:\s*nowrap/.test(b)), 'seat numbers must be nowrap+clip (not ellipsis)');
  assert(/\.seatInfoBar\s*\{[^}]*overflow\s*:\s*visible/.test(html), '.seatInfoBar must be overflow:visible (long numbers not clipped)');
  assert(/numLong/.test(html), 'long numbers must use numLong tier class');
  assert(/avatar/.test(html) && allRules(html).some((r) => /avatar/i.test(r.selector) && /border-radius\s*:\s*50%/.test(r.body)), 'avatar must be circular');
  const actorBodies = allRules(html).filter((r) => /\.seat\.actor\b/.test(r.selector) || /\.seat\s+\.actor\b/.test(r.selector)).map((r) => r.body);
  const actorAllBodies = actorBodies.length ? actorBodies : ruleBodies(html, /\.seat\.actor(?![\w-])/);
  assert(actorAllBodies.length, '.seat.actor rule not found');
  assert(actorAllBodies.some((b) => /var\(\s*--acc(?:ent)?\s*\)/.test(b) && /(border|outline|box-shadow)/.test(b)), '.seat.actor must highlight with var(--acc)');
  assert(actorAllBodies.some((b) => /animation\s*:/.test(b)), '.seat.actor must have animation');
  assert(/@keyframes\s+actorPulse/.test(html), 'actorPulse @keyframes must exist');
  assert(/\.actorTag/.test(html) && html.includes('行动中'), 'actorTag/行动中 must exist');
  assert(/\.tags/.test(html) && /\.tag(?![\w-])/.test(html), 'seat status tags must exist');
  assert(html.includes('chip') || html.includes('stackTxt'), 'seat chip/stack display must exist');
  assert(html.includes('sessionNet') && /\.net\b/.test(html), 'seat net display must exist');
  const mobileSeatBody = firstRuleBody(mobile, /\.seat(?![\w.-])/);
  assert(mobileSeatBody, 'mobile .seat rule not found');
  assert(/width\s*:\s*92px/.test(mobileSeatBody), 'mobile .seat width must be 92px (actual=' + mobileSeatBody + ')');
  assert(/max-width\s*:\s*92px/.test(mobileSeatBody), 'mobile .seat max-width must be 92px');
  assert(!/height\s*:\s*[0-9]+\s*px/.test(mobileSeatBody), 'mobile .seat height must be auto');
  let stackFs = null, netFs = null;
  for (const r of allRules(html)) {
    if (/\.stackTxt/.test(r.selector) && stackFs === null) stackFs = fontSizeOf(r.body);
    if (/\.net(?![\w-])/.test(r.selector) && netFs === null) netFs = fontSizeOf(r.body);
  }
  assert(stackFs !== null && netFs !== null && near(stackFs, netFs, 0.01), '.stackTxt/.net font-size must be equal (stack=' + stackFs + ',net=' + netFs + ')');
  // --- 座位位置（新值）+ 几何不裁切/不重叠 ---
  const expectedDesktop = { 0: { left: 50, top: 93 }, 1: { left: 16, top: 82 }, 2: { left: 10, top: 54 }, 3: { left: 16, top: 19 }, 4: { left: 50, top: 15.5 }, 5: { left: 84, top: 19 }, 6: { left: 90, top: 54 }, 7: { left: 84, top: 82 } };
  const expectedMobile = { 0: { left: 50, top: 93 }, 1: { left: 17, top: 83 }, 2: { left: 13, top: 54 }, 3: { left: 20, top: 16 }, 4: { left: 50, top: 13.5 }, 5: { left: 80, top: 16 }, 6: { left: 87, top: 54 }, 7: { left: 83, top: 83 } };
  function collectPos(scope, label) {
    const pos = {};
    for (let i = 0; i < 8; i++) {
      const b = firstRuleBody(scope, new RegExp('\\.pos' + i + '(?![\\w-])'));
      assert(b, label + ' .pos' + i + ' rule not found');
      const lm = /left\s*:\s*([0-9]*\.?[0-9]+)\s*%/.exec(b), tm = /top\s*:\s*([0-9]*\.?[0-9]+)\s*%/.exec(b);
      assert(lm && tm, label + ' .pos' + i + ' left%/top% not found');
      pos[i] = { left: Number(lm[1]), top: Number(tm[1]) };
    }
    return pos;
  }
  const positions = collectPos(html, 'desktop');
  for (let i = 0; i < 8; i++) assert(near(positions[i].left, expectedDesktop[i].left, 0.01) && near(positions[i].top, expectedDesktop[i].top, 0.01), '.pos' + i + ' mismatch expected=' + JSON.stringify(expectedDesktop[i]) + ' actual=' + JSON.stringify(positions[i]));
  const posMobile = collectPos(mobile, 'mobile');
  for (let i = 0; i < 8; i++) assert(near(posMobile[i].left, expectedMobile[i].left, 0.01) && near(posMobile[i].top, expectedMobile[i].top, 0.01), 'mobile .pos' + i + ' mismatch expected=' + JSON.stringify(expectedMobile[i]) + ' actual=' + JSON.stringify(posMobile[i]));
  assert(near(positions[0].left, 50, 0.01) && positions[0].top > 80, 'pos0 self centered bottom');
  assert(near(positions[4].left, 50, 0.01) && positions[4].top < 20, 'pos4 opposite centered top');
  const EPS = 1e-9;
  function checkGeometry(label, pos, tableW, tableH, seatW, seatH, ownW, ownH) {
    const rects = [];
    for (let i = 0; i < 8; i++) {
      const w = i === 0 ? ownW : seatW, h = i === 0 ? ownH : seatH;
      const cx = pos[i].left / 100 * tableW, cy = pos[i].top / 100 * tableH;
      const rect = { seat: i, left: cx - w / 2, right: cx + w / 2, top: cy - h / 2, bottom: cy + h / 2, w, h };
      rects.push(rect);
      assert(rect.left >= -EPS && rect.top >= -EPS && rect.right <= tableW + EPS && rect.bottom <= tableH + EPS, label + ' .pos' + i + ' rect out of table ' + JSON.stringify(rect) + ' table=' + tableW + 'x' + tableH);
    }
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      const ox = a.left < b.right - EPS && b.left < a.right - EPS;
      const oy = a.top < b.bottom - EPS && b.top < a.bottom - EPS;
      assert(!(ox && oy), label + ' seats ' + i + ' and ' + j + ' overlap ' + JSON.stringify(a) + ' ' + JSON.stringify(b));
    }
    return rects;
  }
  // own seat is meSeat nameplate: short height, not full seat height
  checkGeometry('desktop 980x620', positions, 980, 620, 118, 110, 160, 36);
  checkGeometry('mobile 390x560', posMobile, 390, 560, 92, 100, 160, 36);
  checkGeometry('mobile 414x560', posMobile, 414, 560, 92, 100, 160, 36);
  for (let i = 0; i < 8; i++) assert(posMobile[i].left >= 8 && posMobile[i].left <= 92 && posMobile[i].top >= 8 && posMobile[i].top <= 94, '390 .pos' + i + ' must be in safe range');
  // --- 牌面 SVG 花色 ---
  assert(html.includes('cardEl'), 'missing cardEl');
  assert(/['"]tl['"]/.test(html) && /['"]br['"]/.test(html), 'cardEl must contain tl/br corners');
  assert(/<svg[\s>]/.test(html), 'suit must be SVG');
  assert(/<path[\s>]/.test(html), 'suit SVG must contain <path>');
  assert(/suitSVG|SUIT_PATHS|suitIcon/.test(html), 'suitSVG/SUIT_PATHS/suitIcon must exist');
  assert(/viewBox\s*=/.test(html), 'suit SVG must declare viewBox');
  assert(/currentColor/.test(html), 'suit SVG must use currentColor');
  for (const ch of ['♠', '♥', '♦', '♣']) assert(html.includes(ch), 'missing suit char ' + ch);
  const cardElBody = extractFnBody(html, /(?:function\s+cardEl\b|(?:const|let|var)\s+cardEl\s*=)/);
  assert(!/\.textContent\s*=\s*[A-Za-z_$][\w$]*\.suit\b/.test(cardElBody), 'cardEl must not render suit via textContent=suit');
  const suitSizeRules = allRules(html).filter((r) => /(suit|pip)/i.test(r.selector) && /(width|height)\s*:\s*[0-9.]+px/.test(r.body));
  assert(suitSizeRules.length, 'central suit SVG size rule must exist');
  assert(!/(back|牌背)[\s\S]{0,300}★|★[\s\S]{0,300}(back|牌背)/i.test(html), 'card back must not contain ★');
  // --- 教程 ---
  assert(html.includes('tutorialBtn') && html.includes('tutorialModal'), 'missing tutorial button/modal');
  const ranking = ['皇家同花顺', '同花顺', '四条', '葫芦', '同花', '顺子', '三条', '两对', '一对', '高牌'];
  for (const n of ranking) assert(html.includes(n), 'tutorial missing ' + n);
  const iR = html.indexOf('皇家同花顺'), iSF = html.indexOf('同花顺', iR + 1), iF = html.indexOf('四条', iSF + 1);
  assert(iR >= 0 && iSF > iR && iF > iSF, 'tutorial ranking order wrong');
  assert(/(弃牌|输光|坐出)[\s\S]{0,120}看不到/.test(html), 'tutorial must state folded/busted/sat-out spectators cannot see others hole cards');
  assert(html.includes('每人只看自己底牌') && html.includes('仍在局、未弃牌时') && html.includes('看不到别人的底牌') && html.includes('弃牌/输光/坐出旁观也看不到他人') && html.includes('未摊牌结束时不亮赢家底牌') && !html.includes('也能实时看到每个仍在局玩家'), 'tutorial must state each player sees only own cards, folded/sat-out also secret, unfinished showdown hides winner');
  assert(html.includes('emptyIcon') && html.includes('空位') && (html.includes('!s.nickname') || html.includes('!s || !s.nickname')), 'empty seat must exist');
  assert(html.includes('myTimerBar') && html.includes('resetBtn') && html.includes('potText'), 'missing myTimerBar/resetBtn/potText');
  assert(html.includes('id="potText"'), 'potText id must exist');
  assert(html.includes('净输赢'), 'must show 净输赢');
  assert(html.includes('sessionNet') || html.includes('class="net'), 'net display must exist');
  assert(html.includes('actionSeconds') && !html.includes('const total=60000'), 'actionSeconds must be used, no hardcoded 60000');
  // --- 结算横幅：一页无滚动可关，10秒自动下一手 ---
  assert(html.includes('@keyframes popIn') && /scale\(\.85\)[\s\S]{0,400}scale\(1\.03\)[\s\S]{0,400}scale\(1\)/.test(html), 'popIn must animate .85->1.03->1');
  assert(html.includes('offsetWidth'), 'popIn must be retriggered via offsetWidth');
  let bannerWidthOk = false;
  for (const b of resultBannerBodies) { const wm = /width\s*:\s*min\(\s*96vw\s*,\s*([0-9]*\.?[0-9]+)px\s*\)/.exec(b); if (wm && Number(wm[1]) >= 820) bannerWidthOk = true; }
  assert(bannerWidthOk, 'banner width must be min(96vw,>=820px)');
  assert(resultBannerBodies.some((b) => /max-height\s*:[^;}]*100dvh/.test(b)), 'banner max-height must contain 100dvh');
  assert(resultBannerBodies.some((b) => /overflow\s*:\s*hidden/.test(b)), 'banner must overflow:hidden');
  for (const b of resultBannerBodies) assert(!/overflow-y\s*:\s*auto/.test(b), 'banner must not overflow-y:auto');
  for (const b of ruleBodies(mobile, /\.banner(?![\w-])(?!\s+(?:[.#:>~+\[*])|\s+[a-zA-Z])/)) assert(!/overflow-y\s*:\s*auto/.test(b), 'mobile banner must not overflow-y:auto');
  assert(resultBannerBodies.some((b) => /left\s*:\s*50%/.test(b) && /translate\(\s*-50%\s*,\s*-50%\s*\)/.test(b)), 'banner must be centered');
  assert(resultBannerBodies.some((b) => /pointer-events\s*:\s*auto/.test(b)), 'banner must pointer-events:auto');
  assert(/\.banner\s+button\s*\{[^}]*min-height\s*:\s*48px/.test(html), 'banner buttons must min-height>=48px (closable/tappable)');
  assert(html.includes('createElement("details")') && html.includes('详情（边池/公共牌/公平验证）'), 'result details must be collapsed <details> with correct summary');
  assert(!/createElement\("details"\)[\s\S]{0,120}\.open\s*=/.test(html), 'details must be collapsed by default');
  assert(html.includes('nextHandBtn') && /nextHandBtn[\s\S]{0,300}下一手/.test(html), 'nextHandBtn must be labelled 下一手');
  assert(/\.banner\s+\.nextHandBig\{[^}]*min-height\s*:\s*(?:4[89]|[5-9][0-9])px/.test(html), '.nextHandBig min-height>=48px');
  assert(html.includes('10秒后自动下一手'), 'banner must show 10秒后自动下一手');
  assert(html.includes('hideResult(true),12000'), 'banner auto-hide must be 12000 (10s text + settle)');
  assert(!html.includes('15秒后自动下一手') && !html.includes('hideResult(true),15000'), 'banner must not still use old 15s/15000');
  assert(/\.banner\s+\.winTitle\{[^}]*font-size\s*:\s*(?:2[4-9]|[3-9][0-9])px/.test(html), 'winner title >=24px');
  assert(html.includes('🏆 ') && html.includes('获胜') && html.includes('winHand'), 'winner title/hand must exist');
  assert(/\.banner\s+\.winHand\{[^}]*font-size\s*:\s*(?:1[89]|[2-9][0-9])px/.test(html), 'winHand >=18px');
  assert(!html.includes('补码总额'), 'must not contain 补码总额 column');
  assert(/potBig/.test(html) && /textContent\s*=\s*"底池\s*"/.test(html), 'banner must show 底池 amount via potBig');
  assert(/\.banner\s+\.potBig\{[^}]*font-size\s*:\s*(?:2[2-9]|[3-9][0-9])px/.test(html), 'potBig >=22px');
  assert(/\.banner\s+\.pNet\{[^}]*font-size\s*:[^;}]*clamp\([^,]+,[^,]+,\s*(?:2[2-9]|[3-9][0-9])px\s*\)/.test(html), 'pNet clamp上限>=22px');
  assert(/\.banner\s+\.pRow\.me\s+\.pNet\{[^}]*font-size\s*:[^;}]*clamp\([^,]+,[^,]+,\s*(?:2[8-9]|[3-9][0-9])px\s*\)/.test(html), 'me pNet clamp上限>=28px');
  assert(html.includes('dismissedResultKey') && /dismissedResultKey[\s\S]{0,300}(showResult|resultBanner|hideResult)/.test(html), 'dismissedResultKey must guard banner reopen');
  // --- 结算排行：showdown + holeCardsByPlayer 底牌小图 + bestFive ---
  assert(html.includes('showdownCards'), 'result must reference showdownCards');
  assert(html.includes('holeCardsByPlayer'), 'result must reference holeCardsByPlayer (底牌小图)');
  assert(html.includes('rankNum') && /\.banner\s+\.rankNum\s*\{/.test(html), 'rankNum must exist');
  assert(html.includes('rankList'), 'rankList must exist');
  const rankListBodies = ruleBodies(html, /\.rankList(?![\w-])/);
  assert(rankListBodies.some((b) => /display\s*:\s*grid/.test(b) && /grid-template-columns\s*:[^;}]*1fr\s+1fr/.test(b)), '.rankList must be 2-column grid');
  const pRowBodies = ruleBodies(html, /\.pRow(?![\w-])(?!\s+\.pNet|\s+\.me)/);
  assert(pRowBodies.length && pRowBodies.some((b) => /flex-wrap\s*:\s*nowrap/.test(b) && /min-height\s*:\s*[0-9.]+px/.test(b) && /max-width\s*:\s*100%/.test(b)), '.pRow must be nowrap compact (flex-wrap:nowrap, CSS is .banner .pRow{flex-wrap:nowrap}, not white-space)');
  assert(html.includes('bestFive') && /\.banner\s+\.bestFive\s*\{/.test(html), 'bestFive must exist');
  assert(html.includes('bestCards') && html.includes('effSetOf') && /\.banner\s+\.eff\s*\{/.test(html), 'bestCards/eff highlighting must exist');
  assert(/effSetOf[\s\S]{0,600}category/.test(html), 'effSetOf must consider category');
  assert(html.includes('dimCard') && /\.banner\s+\.dimCard\s*\{[^}]*grayscale/.test(html), '.dimCard must grayscale kicker cards');
  assert(html.includes('pHole') && html.includes('已弃牌') && html.includes('未摊牌'), 'ranking must include pHole/已弃牌/未摊牌');
  assert(/\.banner\s+\.pHole\s+\.card\.mini/.test(html), 'pHole mini cards must exist (holeCardsByPlayer rendered as mini)');
  assert(/\.banner\s+\.pHole[\s\S]{0,200}holeCardsByPlayer|holeCardsByPlayer[\s\S]{0,600}pHole/.test(html), 'holeCardsByPlayer must render into pHole');
  assert(mobile && /\.banner\s+\.bestFive\s+\.card\s*\{/.test(mobile), 'mobile bestFive cards must shrink');
  assert(mobile && /\.banner\s+\.pHole\s+\.card\.mini\s*\{/.test(mobile), 'mobile pHole mini cards must be smaller');
  // --- 邀请码：只复制6位 ---
  assert(html.includes('id="copyInviteBtn"') && html.includes('复制邀请码') && html.includes('点击复制邀请码'), 'copy invite UI must exist');
  assert(html.includes('输入邀请码') && html.includes('邀请码已复制'), 'missing 输入邀请码/邀请码已复制');
  assert(/只复制[^。\n]{0,16}6\s*位\s*数字\s*邀请码/.test(html), 'tutorial must state 只复制6位数字邀请码');
  const copyInviteBody = extractFnBody(html, /function\s+copyInvite\b/);
  for (const f of ['location.origin', 'http', '德州扑克开局啦', '打开链接', '直接进房']) assert(!copyInviteBody.includes(f), 'copyInvite must not contain "' + f + '" (只复制6位)');
  assert(copyInviteBody.includes('邀请码已复制'), 'copyInvite toast must be 邀请码已复制');
  assert(/copyText\(\s*code\s*,/.test(copyInviteBody), 'copyInvite must copyText(code,...) only the code variable');
  assert(!/copyText\([^)]*\+/.test(copyInviteBody), 'copyInvite copyText arg must have no concatenation');
  assert(/\\d\{6\}/.test(copyInviteBody), 'copyInvite must validate 6-digit code');
  assert(!html.includes('createPw') && !html.includes('joinPw') && !html.includes('房间密码'), 'old password room must be removed');
  assert(!html.includes('玩法说明') && html.includes('教程 / 牌型'), '玩法说明已随登录页删除且教程入口存在');
  const topbarCodeBody = firstRuleBody(html, /\.topbar\s+\.code/);
  assert(topbarCodeBody && /font-size\s*:\s*(?:1[89]|2[0-9]|[3-9][0-9])px/.test(topbarCodeBody), 'topbar code large');
  assert(/joinRoom[\s\S]{0,120}code/.test(html) && !/joinRoom[\s\S]{0,160}password/.test(html) && !/createRoom[\s\S]{0,200}password/.test(html), 'join/createRoom must use code not password');
  // --- 房主开始浮层 ---
  assert(html.includes('id="startBtnOverlay"'), 'missing startBtnOverlay element');
  const overlayBody = firstRuleBody(html, /#startBtnOverlay/);
  assert(overlayBody && /position\s*:\s*absolute/.test(overlayBody) && /z-index\s*:\s*20\b/.test(overlayBody), '#startBtnOverlay absolute z20');
  assert(html.includes('等待玩家加入（当前') && html.includes('可开局人数不足（有人坐出/输光）'), 'missing overlay texts');
  assert(html.includes('正在开始牌局') && html.includes('未连接，正在重连，请稍后再点开始'), 'missing start feedback toasts');
  assert(html.includes('you.isHost'), 'missing you.isHost');
  assert(/startBtnOverlay[\s\S]{0,400}startHand/.test(html) || /doStartHand[\s\S]{0,400}startHand/.test(html), 'overlay must send startHand');
  // --- 行动提示 / 公共牌层级 / 倒计时 / 提示音 ---
  assert(html.includes('轮到你行动') && /等待[\s\S]{0,60}行动/.test(html), 'turn hint texts must exist');
  assert(html.includes('turnHint'), 'turnHint element must exist');
  const myTurnRules = allRules(html).filter((r) => /myTurn/.test(r.selector));
  assert(myTurnRules.length && myTurnRules.some((r) => /(background|border|outline|box-shadow|color)\s*:/.test(r.body)), 'actionBar.myTurn must be highlighted');
  assert(/\.turnHint\.myTurn/.test(html), '.turnHint.myTurn must be prominent');
  // centerArea z-index > seat z-index (核心：公共牌高于座位)
  const centerBody = firstRuleBody(html, /\.centerArea/);
  assert(centerBody, '.centerArea rule not found');
  const centerZ = (/z-index\s*:\s*(-?[0-9]+)/.exec(centerBody) || [])[1];
  const seatZ = (/z-index\s*:\s*(-?[0-9]+)/.exec(seatBody) || [])[1];
  assert(centerZ !== null && seatZ !== null && Number(centerZ) > Number(seatZ), '.centerArea z-index (' + centerZ + ') must be > seat z-index (' + seatZ + ')');
  assert(Number(centerZ) >= 10, '.centerArea z-index >=10');
  assert(/pointer-events\s*:\s*none/.test(centerBody), '.centerArea must pointer-events:none');
  assert(html.includes('id="board"') || html.includes('class="board"'), 'board element must exist');
  assert(ruleBodies(html, /\.board(?![\w-])/).some((b) => /flex-wrap\s*:\s*nowrap/.test(b)), 'board must be nowrap');
  let boardCardMax = 0;
  for (const r of allRules(html)) if (/board/.test(r.selector) && /card/.test(r.selector)) { const wm = /width\s*:\s*([0-9.]+)px/.exec(r.body); if (wm) boardCardMax = Math.max(boardCardMax, Number(wm[1])); }
  assert(boardCardMax >= 54, 'desktop board card width >=54 (actual=' + boardCardMax + ')');
  let mobileBoardMax = 0;
  for (const r of allRules(mobile)) if (/board/.test(r.selector) && /card/.test(r.selector)) { const wm = /width\s*:\s*([0-9.]+)px/.exec(r.body); if (wm) mobileBoardMax = Math.max(mobileBoardMax, Number(wm[1])); }
  assert(mobileBoardMax >= 38, 'mobile board card width >=38 (actual=' + mobileBoardMax + ')');
  // toast 药丸 fit-content
  const toastBody = firstRuleBody(html, /\.toast(?![\w-])/);
  assert(toastBody && /width\s*:\s*fit-content/.test(toastBody), '.toast must width:fit-content (药丸)');
  const toastsBody = firstRuleBody(html, /#toasts/);
  assert(toastsBody && /width\s*:\s*auto/.test(toastsBody), '#toasts width:auto');
  // 倒计时
  assert(/\.myTimerOuter\s*\{[^}]*height\s*:\s*(?:1[2-9]|[2-9][0-9])px/.test(html), 'myTimerOuter height>=12px');
  assert(/#myTimerText\s*\{[^}]*font-size\s*:\s*(?:2[2-9]|[3-9][0-9])px/.test(html), '#myTimerText >=22px');
  assert(html.includes('px_sound') && /(?:getItem|setItem|lsGet|lsSet)\s*\(\s*['"]px_sound['"]/.test(html), 'px_sound localStorage toggle must exist');
  assert(/AudioContext/.test(html) && /createOscillator/.test(html), 'prompt sound must use WebAudio');
  // --- 全下按钮：传 legal.maxRaiseTo，且不含 Number(legal.maxRaiseTo>0) 旧误用 ---
  assert(!html.includes('Number(legal.maxRaiseTo>0)'), 'must not contain Number(legal.maxRaiseTo>0) (全下回归)');
  const allInHandlerIdx = html.indexOf('$("allInBtn").addEventListener');
  assert(allInHandlerIdx >= 0, 'allInBtn handler not found');
  const allInSnippet = html.slice(allInHandlerIdx, allInHandlerIdx + 300);
  assert(allInSnippet.includes('legal.maxRaiseTo'), 'allInBtn handler must pass legal.maxRaiseTo (actual=' + allInSnippet + ')');
  assert(/doAction\(\s*["']raise["']\s*,\s*Number\(\s*legal\.maxRaiseTo/.test(allInSnippet), 'allIn must doAction raise with Number(legal.maxRaiseTo)');
  // --- 390 手机：myArea 紧凑、净额自适应、自有底牌 ---
  const myAreaMobile = allRules(mobile).filter((r) => /myArea/.test(r.selector));
  assert(myAreaMobile.length, 'mobile myArea rule must exist');
  assert(myAreaMobile.some((r) => { const pm = /padding[^;}]*([0-9.]+)px/.exec(r.body); const gm = /gap\s*:\s*([0-9.]+)px/.exec(r.body); return (pm && Number(pm[1]) <= 8) || (gm && Number(gm[1]) <= 8) || /font-size/.test(r.body); }), 'mobile myArea must be compact');
  assert(/numLenClass|numLong/.test(html) && /\.stackTxt\.numLong|\.numLong/.test(html), 'net/stack must use numLong length-tier (adaptive, no overflow)');
  assert(/pSz2|pSz3|pSz4/.test(html), 'banner pNet must use size tiers pSz2-4 (adaptive)');
  assert(html.includes('you.holeCards'), 'own hole cards must render from you.holeCards');
  assert(/you\.holeCards[\s\S]{0,300}(cardEl|myHole|appendChild)/.test(html) || /myHole[\s\S]{0,300}you\.holeCards/.test(html), 'you.holeCards must be used to render own cards');
  // --- v3.3 性能回归 ---
  const serverSrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert(!html.includes('backdrop-filter'), 'no backdrop-filter (perf)');
  assert(!html.includes('fusion-pixel-12px-latin'), 'single font file only (perf)');
  assert(html.includes('queueRender') && html.includes('requestAnimationFrame'), 'rAF coalesced render');
  assert(!html.includes('setInterval(updateTimers,100)'), 'timer interval not 100ms');
  assert(html.includes('scaleX(') && !html.includes('bar.style.width=pct'), 'timer bars use transform scaleX');
  const pulse = /@keyframes actorPulse\{[^}]*\}/.exec(html);
  assert(pulse && !pulse[0].includes('box-shadow'), 'actorPulse must not animate box-shadow');
  assert(serverSrc.includes('gzip') && serverSrc.includes('Cache-Control') && serverSrc.includes('queueMicrotask'), 'server gzip/cache/broadcast coalesce');
  assert(html.includes('children.length>80'), 'chat cap 80');
assert(html.includes('roomClosed'), 'roomClosed handling');
assert(html.includes('online'), 'online handling');
assert(html.includes('visibilitychange'), 'visibilitychange handling');
assert(html.includes('px_guest_token'), 'px_guest_token handling');
assert(html.includes('guest'), 'guest protocol handling');
assert(serverSrc.includes('ROOM_IDLE_TTL_MS'), 'ROOM_IDLE_TTL_MS on server');
assert(serverSrc.includes('destroyedCodes'), 'destroyedCodes on server');
assert(serverSrc.includes('transferHostIfNeeded'), 'transferHostIfNeeded on server');
assert(serverSrc.includes('DB_RETENTION_DAYS'), 'DB_RETENTION_DAYS on server');
assert(serverSrc.includes('doGuest'), 'doGuest on server');
assert(serverSrc.includes('setNoDelay') || html.includes('setNoDelay'), 'setNoDelay handling');
assert(serverSrc.includes('SIGTERM'), 'SIGTERM on server');
assert(serverSrc.includes('writableLength'), 'writableLength on server');
assert(html.includes('panelClose'), 'drawer panelClose button');
assert(!html.includes('id="nickname"'), 'no nickname input');
assert(!html.includes('id="pin"'), 'no pin input');
assert(!html.includes('id="loginBtn"'), 'no loginBtn');
assert(!html.includes('id="logoutBtn"'), 'no logoutBtn');
assert(!html.includes('id="panel-rank"'), 'no panel-rank');
assert(!html.includes('排行榜'), 'no ranking');
assert(html.includes('pointer:coarse'), 'pointer:coarse hides chat');
assert(!serverSrc.includes('doLogin'), 'no doLogin on server');
assert(!serverSrc.includes('pinLock'), 'no pinLock on server');
assert(/@media\(max-height:500px\) and \(orientation:landscape\)/.test(html), 'landscape short layout');
assert(html.includes('isWideLayout'), 'isWideLayout drawer logic');
assert(/rel="icon"/.test(html), 'inline favicon');
assert(html.includes('#toasts{top:64px}'), 'toast below topbar');
  console.log('LAYOUT_ALL_PASS');
}
try { main(); } catch (err) { console.error('LAYOUT_FAIL: ' + (err && err.message ? err.message : err)); throw err; }
