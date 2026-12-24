/* BEC Vantage Studio — 单页应用逻辑（无依赖，纯浏览器运行） */
(function () {
  'use strict';

  var D = window.BEC_DATA;
  var SKEY = 'becVantage.v1';
  var app = document.getElementById('app');
  var tabsEl = document.getElementById('tabs');

  var TABS = [
    ['home', '总览'],
    ['exam', '考试地图'],
    ['route', '学习路线'],
    ['vocab', '词库'],
    ['writing', '写作工坊'],
    ['speaking', '口语工坊'],
    ['reading', '阅读训练'],
    ['listening', '听力模拟']
  ];

  /* 记忆模型：每个词答对一次升一级；第 1/2/3 次复习分别安排在 1/3/7 天后；
     第 4 次答对（lvl = 4）才算掌握；任何一次答错回到 lvl 0，当组重考。 */
  var DAY = 86400000;
  var REVIEW_DAYS = [1, 3, 7];
  var MASTER_LVL = 4;

  var ui = {
    tab: 'home',
    paper: 'reading',
    wsub: 'tpl',
    ssub: 'p1',
    vcat: 'all',
    vtopic: '',
    vtheme: '',
    vq: '',
    vonly: false,
    vmode: 'list',
    vlimit: 200,
    flash: null,
    quiz: null,
    spell: null,
    vdet: '',
    dstack: [],
    wpick: D.writing.prompts[0].id,
    wfull: false,
    rpart: 'p1',
    rset: 0,
    lpart: 'p1',
    lset: 0,
    lshow: false,
    lrate: 1,
    rguide: false,
    rgloss: false,
    lgloss: false,
    rres: true,
    lres: true,
    rbsel: 'p2:0',
    prepHi: -1,
    ioMsg: ''
  };

  var timer = { total: 45 * 60, left: 45 * 60, id: null, deadline: 0 };
  var spTimer = { total: 60, left: 60, id: null, deadline: 0 };
  /* 阅读整卷（60 分钟）与听力整套（40 分钟）计时：按截止时间算，切页签不丢 */
  var examTimers = {
    rd: { total: 60 * 60, left: 60 * 60, id: null, deadline: 0, el: 'rdTimer', name: '阅读计时', msg: '阅读 60 分钟到，停笔对答案' },
    ls: { total: 40 * 60, left: 40 * 60, id: null, deadline: 0, el: 'lsTimer', name: '听力计时', msg: '听力 40 分钟到（约 30 分钟录音 + 10 分钟转涂）' }
  };

  /* ---------------- state ---------------- */
  function normVocab(v) {
    var out = {};
    if (v && typeof v === 'object') {
      for (var k in v) {
        var r = v[k];
        if (typeof r === 'number') out[k] = { lvl: MASTER_LVL, due: 0 }; // 旧版「已掌握」直接保留为已掌握
        else if (r && typeof r === 'object' && r.lvl != null) {
          out[k] = { lvl: Math.min(MASTER_LVL, Math.max(0, r.lvl | 0)), due: r.due || 0 };
          if (r.w) out[k].w = 1; // 错词标记（答错过且尚未掌握）
        }
      }
    }
    return out;
  }
  function normDays(d) {
    var out = {};
    if (d && typeof d === 'object') {
      for (var k in d) if (/^\d{4}-\d{2}-\d{2}$/.test(k) && d[k] > 0) out[k] = d[k] | 0;
    }
    return out;
  }
  /* 每日新词上限（8 / 12 / 20）：给「背完整个词库」算出来的配额封顶，避免每天几十个做不完 */
  function normDailyCap(v) { return (v === 8 || v === 12 || v === 20) ? v : 12; }
  function dailyCap() { return normDailyCap(state.settings && state.settings.dailyCap); }
  /* 阅读进度：{ sets: { r1: { parts: { p1: { ans: {n: 选项}, checked: true } } } } }
     旧版只有 { parts: { p1: … } }，自动归到第一套 r1，不丢进度 */
  function normReading(r) {
    var out = { sets: {} };
    if (!r || typeof r !== 'object') return out;
    var src = null;
    if (r.sets && typeof r.sets === 'object') src = r.sets;
    else if (r.parts && typeof r.parts === 'object') src = { r1: { parts: r.parts } };
    if (!src) return out;
    for (var sid in src) {
      var sv = src[sid];
      if (!sv || typeof sv !== 'object') continue;
      var parts = {};
      var sp = (sv.parts && typeof sv.parts === 'object') ? sv.parts : {};
      for (var k in sp) {
        var v = sp[k];
        if (v && typeof v === 'object') parts[k] = { ans: (v.ans && typeof v.ans === 'object') ? v.ans : {}, checked: !!v.checked };
      }
      out.sets[sid] = { parts: parts };
    }
    return out;
  }
  /* 错题本：{ reading: { 'r1|p3|15': { ans: '1', ts: 0 } }, listening: { 's1|p2|13': { ans: 'B', ts: 0 } } } */
  function normWrong(w) {
    var out = { reading: {}, listening: {} };
    if (w && typeof w === 'object') {
      ['reading', 'listening'].forEach(function (k) {
        var src = w[k];
        if (!src || typeof src !== 'object') return;
        for (var key in src) {
          var v = src[key];
          if (v && typeof v === 'object') out[k][key] = { ans: v.ans == null ? '' : String(v.ans), ts: v.ts || 0 };
        }
      });
    }
    return out;
  }
  /* 成绩记录：{ reading: [{ ts, set, part, score, total }], listening: [...] }，最多留最近 120 次 */
  function normScores(sc) {
    var out = { reading: [], listening: [] };
    if (sc && typeof sc === 'object') {
      ['reading', 'listening'].forEach(function (k) {
        var arr = sc[k];
        if (!Array.isArray(arr)) return;
        arr.forEach(function (x) {
          if (x && typeof x === 'object' && x.total > 0) out[k].push({ ts: x.ts || 0, set: String(x.set || ''), part: String(x.part || ''), score: x.score | 0, total: x.total | 0 });
        });
        if (out[k].length > 120) out[k] = out[k].slice(-120);
      });
    }
    return out;
  }
  /* 听力进度：{ sets: { s1: { done: 0|1, parts: { p1: { ans: {n: 值}, checked: true } } } } } */
  function normListening(l) {
    var out = { sets: {} };
    if (l && l.sets && typeof l.sets === 'object') {
      for (var k in l.sets) {
        var v = l.sets[k];
        if (v && typeof v === 'object') {
          var parts = {};
          if (v.parts && typeof v.parts === 'object') {
            for (var p in v.parts) {
              var pv = v.parts[p];
              if (pv && typeof pv === 'object') parts[p] = { ans: (pv.ans && typeof pv.ans === 'object') ? pv.ans : {}, checked: !!pv.checked };
            }
          }
          out.sets[k] = { done: v.done ? 1 : 0, parts: parts };
        }
      }
    }
    return out;
  }
  function normalize(s) {
    s = s && typeof s === 'object' ? s : {};
    var daily = s.daily && s.daily.date === todayStr() ? s.daily : { date: todayStr(), newDone: 0, revDone: 0 };
    return {
      examDate: s.examDate || '2027-05-22',
      vocab: normVocab(s.vocab),
      route: s.route || {},
      routeQuiz: (function (q) {
        var out = {};
        if (q && typeof q === 'object' && !Array.isArray(q)) {
          for (var k in q) {
            var n = parseInt(q[k], 10);
            if (/^[^:]+:\d+$/.test(k) && n >= 0 && n <= 9) out[k] = n;
          }
        }
        return out;
      })(s.routeQuiz),
      writing: s.writing || {},
      speaking: s.speaking || {},
      rubric: s.rubric || {},
      rubricBy: (s.rubricBy && typeof s.rubricBy === 'object' && !Array.isArray(s.rubricBy)) ? s.rubricBy : {},
      prep: (s.prep && typeof s.prep === 'object' && !Array.isArray(s.prep)) ? s.prep : {},
      reading: normReading(s.reading),
      listening: normListening(s.listening),
      wrong: normWrong(s.wrong),
      scores: normScores(s.scores),
      daily: daily,
      days: normDays(s.days),
      settings: {
        speak: !(s.settings && s.settings.speak === false),
        voice: (s.settings && typeof s.settings.voice === 'string') ? s.settings.voice : '',
        sound: !(s.settings && s.settings.sound === false),
        dailyCap: normDailyCap(s.settings && s.settings.dailyCap)
      }
    };
  }
  function loadState() {
    var s = null;
    try {
      var raw = localStorage.getItem(SKEY);
      if (raw) s = JSON.parse(raw);
    } catch (e) { s = null; }
    return normalize(s);
  }
  function save() {
    try { localStorage.setItem(SKEY, JSON.stringify(state)); } catch (e) { /* file:// 或隐私模式忽略 */ }
  }
  var state = loadState();

  function ensureDaily() {
    if (!state.daily || state.daily.date !== todayStr()) state.daily = { date: todayStr(), newDone: 0, revDone: 0 };
    return state.daily;
  }

  /* ---------------- helpers ---------------- */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function pct(a, b) { return b ? Math.round(a / b * 100) : 0; }
  function wc(text) {
    var m = String(text || '').match(/[A-Za-z0-9][A-Za-z0-9'\u2019\-]*/g);
    return m ? m.length : 0;
  }
  function countObj(o) { var n = 0; for (var k in o) if (o[k]) n++; return n; }
  function $(id) { return document.getElementById(id); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dayKey(ts) {
    var d = new Date(ts == null ? Date.now() : ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function todayStr() { return dayKey(Date.now()); }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('on'); }, 1800);
  }

  /* 多标签页：另一个标签写了 localStorage，这个标签会收到 storage 事件。
     没有这一步的话，两个标签各存各的，后保存的会把另一个页面的新进度冲掉。 */
  function adoptExternal(raw) {
    var obj;
    try { obj = JSON.parse(raw); } catch (e) { return; }
    if (!obj || typeof obj !== 'object') return;
    var ta = $('wdraft');
    var keepDraft = (ta && ui.tab === 'writing' && ta.value) ? ta.value : null;
    clearTimeout(draftTimer); draftTimer = null; // 别让旧的防抖保存盖掉刚同步进来的进度
    state = normalize(obj);
    render();
    if (keepDraft != null) { // 正在写的草稿保留在本页，不因同步被清掉
      var ta2 = $('wdraft');
      if (ta2) {
        ta2.value = keepDraft;
        var rec = state.writing[ui.wpick] || { text: '', checks: {} };
        rec.text = keepDraft;
        state.writing[ui.wpick] = rec;
      }
    }
    toast('另一窗口改了进度，已同步过来');
  }

  /* ---------------- 提示音（Web Audio 现场合成，不依赖音频文件） ---------------- */
  var audioCtx = null;
  function audioCtxGet() {
    if (state.settings && state.settings.sound === false) return null;
    try {
      if (!audioCtx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        audioCtx = new AC();
      }
      if (audioCtx.state === 'suspended' && audioCtx.resume) audioCtx.resume();
      return audioCtx;
    } catch (e) { return null; }
  }
  function tone(c, freq, at, dur, type, vol) {
    try {
      var o = c.createOscillator(), g = c.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, at);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(vol || 0.07, at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      o.connect(g); g.connect(c.destination);
      o.start(at); o.stop(at + dur + 0.02);
    } catch (e) { /* ignore */ }
  }
  /* 答对：上行两音；答错：低音一声；模糊：中音一声；计时到：三连音 */
  function beep(kind) {
    var c = audioCtxGet();
    if (!c) return;
    var t = (c.currentTime || 0) + 0.01;
    if (kind === 'ok') { tone(c, 784, t, 0.09, 'sine', 0.07); tone(c, 1175, t + 0.09, 0.11, 'sine', 0.07); }
    else if (kind === 'no') { tone(c, 233, t, 0.2, 'triangle', 0.08); }
    else if (kind === 'mid') { tone(c, 523, t, 0.1, 'sine', 0.05); }
    else if (kind === 'done') { tone(c, 587, t, 0.12, 'sine', 0.08); tone(c, 784, t + 0.14, 0.12, 'sine', 0.08); tone(c, 1047, t + 0.28, 0.22, 'sine', 0.08); }
  }

  /* ---------------- 屏幕常亮（计时期间）+ 标签页标题倒计时 ---------------- */
  var wakeLock = null;
  function wakeOn() {
    try {
      if (!navigator.wakeLock || !navigator.wakeLock.request) return;
      if (wakeLock && !wakeLock.released) return;
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(function (s) {
        wakeLock = s;
        try { s.addEventListener('release', function () { if (wakeLock === s) wakeLock = null; }); } catch (e) { /* ignore */ }
      }).catch(function () { /* 被拒或省电模式：不影响计时 */ });
    } catch (e) { /* ignore */ }
  }
  function wakeOff() {
    try { if (wakeLock) { var s = wakeLock; wakeLock = null; if (s.release) s.release(); } } catch (e) { /* ignore */ }
  }
  function anyTimer() { return !!(timer.id || spTimer.id || examTimers.rd.id || examTimers.ls.id); }
  function fmtMS(sec) { sec = Math.max(0, sec); return pad(Math.floor(sec / 60)) + ':' + pad(sec % 60); }
  function baseTitle() { return (ui.tab === 'home' ? '' : tabLabel(ui.tab) + ' · ') + 'BEC 中级备考工作台'; }
  /* 计时进行中把剩余时间写进标签页标题：切到别的窗口 / 标签也能看到还剩多久 */
  function applyTitle() {
    var pre = '';
    if (timer.id) pre = fmtMS(timer.left) + ' · 写作计时';
    else if (spTimer.id) pre = fmtMS(spTimer.left) + ' · 口语计时';
    else if (examTimers.rd.id) pre = fmtMS(examTimers.rd.left) + ' · 阅读计时';
    else if (examTimers.ls.id) pre = fmtMS(examTimers.ls.left) + ' · 听力计时';
    var t = pre ? pre + ' · ' + baseTitle() : baseTitle();
    if (document.title !== t) document.title = t;
  }

  var NET_TIP = '当前离线：页面本体和你的进度照常可用。英语音色来自 Edge 在线语音（需要联网），断网时英文朗读可能无声，联网后自动恢复。';
  function isOffline() { return navigator.onLine === false; }
  function syncNetUI() {
    var el = $('netNote');
    if (el) el.classList.toggle('hide', !isOffline());
    var bar = $('netBar');
    if (bar) bar.classList.toggle('hide', !isOffline());
  }

  function tabFromHash() {
    var h = String(location.hash || '').replace(/^#/, '');
    for (var i = 0; i < TABS.length; i++) if (TABS[i][0] === h) return h;
    return 'home';
  }
  function tabLabel(id) {
    for (var i = 0; i < TABS.length; i++) if (TABS[i][0] === id) return TABS[i][1];
    return '';
  }
  function syncHash() {
    try {
      var base = location.href.split('#')[0];
      if (location.hash !== '#' + ui.tab) history.replaceState(null, '', base + '#' + ui.tab);
    } catch (e) { /* file:// 或旧浏览器忽略 */ }
  }

  function daysLeft() {
    var t = Date.parse(state.examDate + 'T00:00:00');
    if (isNaN(t)) return null;
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return Math.round((t - today) / DAY);
  }

  function vocabCounts() {
    var now = Date.now(), mastered = 0, reviewing = 0, due = 0, unseen = 0;
    for (var i = 0; i < D.vocab.length; i++) {
      var r = state.vocab[D.vocab[i].id];
      if (!r) { unseen++; continue; }
      if (r.lvl >= MASTER_LVL) mastered++;
      else { reviewing++; if (r.due <= now) due++; }
    }
    return { mastered: mastered, reviewing: reviewing, due: due, unseen: unseen };
  }
  function newQuota(vc) {
    if (!vc.unseen) return 0;
    var d = daysLeft();
    var need = (d === null || d <= 0) ? dailyCap() : Math.ceil(vc.unseen / d);
    return Math.min(vc.unseen, dailyCap(), Math.max(5, need));
  }
  /* 今日新词配额说明（首页「今日学习」卡） */
  function quotaText(s) {
    var cap = dailyCap(), d = daysLeft();
    var rule = '每个词按 1 → 3 → 7 天间隔复习，连续 4 次答对算掌握；答错回到第 1 步，选「模糊」不升级、1 天后再来。';
    if (!s.unseen) return '所有词都学过了，剩 ' + s.reviewing + ' 个在复习中，到期照着复习即可。' + rule;
    if (d === null || d <= 0) return '考试日期已到或已过：每天按上限 ' + cap + ' 个新词安排（最少 5 个）。' + rule;
    var need = Math.ceil(s.unseen / d);
    var q = newQuota({ unseen: s.unseen });
    var out = '今日新词配额 ' + q + ' 个 = min(每日上限 ' + cap + ', 未学 ' + s.unseen + ' ÷ 剩余 ' + d + ' 天' + (need < 5 && s.unseen >= 5 ? '，最少 5 个' : '') + ')。';
    if (cap * d >= s.unseen) out += '按每天 ' + cap + ' 个，约 ' + Math.ceil(s.unseen / cap) + ' 天背完，考前能过完一遍。';
    else out += '按每天 ' + cap + ' 个，到考前（' + d + ' 天）能学约 ' + (cap * d) + ' 个，还剩约 ' + (s.unseen - cap * d) + ' 个未学；想多背可切「冲刺 20」或在词库加练。';
    return out + rule;
  }
  /* 首页「今日学习」卡的一行摘要；完整公式收进折叠说明 */
  function quotaBrief(s) {
    var cap = dailyCap(), d = daysLeft();
    if (!s.unseen) return '所有词都已学过，剩 ' + s.reviewing + ' 个在复习中，按到期复习即可。';
    if (d === null || d <= 0) return '考试日期已到或已过：每天按上限 ' + cap + ' 个新词安排（最少 5 个）。';
    var q = newQuota({ unseen: s.unseen });
    var out = '今日新词 ' + q + ' 个（每日上限 ' + cap + ' 个）· 按每天 ' + cap + ' 个约 ' + Math.ceil(s.unseen / cap) + ' 天背完未学 ' + s.unseen + ' 词';
    if (cap * d >= s.unseen) out += '，考前能过完一遍。';
    else out += '，到考前还剩约 ' + (s.unseen - cap * d) + ' 个未学（可切「冲刺 20」）。';
    return out;
  }
  function isReviewDue(it) {
    var r = state.vocab[it.id];
    return !!(r && r.lvl < MASTER_LVL && r.due <= Date.now());
  }
  function isMastered(it) {
    var r = state.vocab[it.id];
    return !!(r && r.lvl >= MASTER_LVL);
  }
  function isWrong(it) {
    var r = state.vocab[it.id];
    return !!(r && r.w && r.lvl < MASTER_LVL);
  }
  function wrongCount() {
    var n = 0;
    for (var i = 0; i < D.vocab.length; i++) if (isWrong(D.vocab[i])) n++;
    return n;
  }

  /* 统一的评分落库：ok 升级并排下次复习；mid（模糊）不升级、1 天后再来；
     no（不认识/答错）回到 0 并进错词本。答对到掌握时清掉错词标记。 */
  function markAnswer(it, grade) {
    var r = state.vocab[it.id] || { lvl: 0, due: 0 };
    var lvl = r.lvl || 0;
    var keepW = r.w ? 1 : 0;
    if (grade === 'ok') {
      var nl = Math.min(MASTER_LVL, lvl + 1);
      var rec = { lvl: nl, due: nl >= MASTER_LVL ? 0 : Date.now() + REVIEW_DAYS[nl - 1] * DAY };
      if (keepW && nl < MASTER_LVL) rec.w = 1;
      state.vocab[it.id] = rec;
    } else if (grade === 'mid') {
      var rm = { lvl: lvl, due: Date.now() + DAY };
      if (keepW) rm.w = 1;
      state.vocab[it.id] = rm;
    } else {
      state.vocab[it.id] = { lvl: 0, due: Date.now(), w: 1 };
    }
  }

  /* 每个词在一次练习里只计一次日配额 + 打卡天数（首次作答时调用） */
  function countOnce(f, it, mode) {
    if (f.counted[it.id]) return;
    f.counted[it.id] = 1;
    var dl = ensureDaily();
    if (mode === 'review') dl.revDone = (dl.revDone || 0) + 1; else dl.newDone = (dl.newDone || 0) + 1;
    state.days[todayStr()] = (state.days[todayStr()] || 0) + 1;
  }

  function streakInfo() {
    var t0 = new Date(); t0.setHours(0, 0, 0, 0);
    t0 = t0.getTime();
    var cur = 0;
    var start = state.days[dayKey(t0)] ? t0 : t0 - DAY;
    while (state.days[dayKey(start)]) { cur++; start -= DAY; }
    var keys = Object.keys(state.days).sort();
    var best = 0, run = 0, prev = null;
    for (var i = 0; i < keys.length; i++) {
      var t = Date.parse(keys[i] + 'T00:00:00');
      run = (prev !== null && Math.round((t - prev) / DAY) === 1) ? run + 1 : 1;
      if (run > best) best = run;
      prev = t;
    }
    var total = 0, days30 = 0, active = 0;
    for (var k in state.days) {
      total += state.days[k];
      active++;
      if (Date.parse(k + 'T00:00:00') > t0 - 29 * DAY) days30++;
    }
    return { cur: cur, best: best, total: total, days30: days30, active: active, today: !!state.days[dayKey()] };
  }

  /* 近 13 周打卡热力图（周一为每列第一格，最后一列是本周） */
  function heatmapHTML() {
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var endT = today.getTime();
    var dow = (today.getDay() + 6) % 7; // 周一=0
    var startT = endT - (dow + 12 * 7) * DAY; // 本周 + 往前 12 周 = 正好 13 列
    var cells = [];
    for (var t = startT; t <= endT; t += DAY) {
      var k = dayKey(t);
      var n = state.days[k] || 0;
      var lv = n === 0 ? 0 : (n < 10 ? 1 : (n < 25 ? 2 : (n < 50 ? 3 : 4)));
      var tip = k + (n ? ' · 答 ' + n + ' 次' : ' · 未打卡') + (k === dayKey() ? '（今天）' : '');
      cells.push('<span class="hm-c hm-l' + lv + '" title="' + esc(tip) + '"></span>');
    }
    return '<div class="hm" role="img" aria-label="近 13 周打卡热力图">' + cells.join('') + '</div>' +
      '<div class="hm-legend small muted">少 <span class="hm-c hm-l0"></span><span class="hm-c hm-l1"></span><span class="hm-c hm-l2"></span><span class="hm-c hm-l3"></span><span class="hm-c hm-l4"></span> 多</div>';
  }

  /* ---------------- 朗读（浏览器内置 TTS） ----------------
     Edge 自带多套神经网络英语音色（en-GB：Sonia / Ryan / Libby / Maisie / Thomas），
     音色列表由 speechSynthesis.getVoices() 异步加载，voiceschanged 后再刷新下拉框。
     Edge 的英语音色都是在线的，实测本机只预装中文本地音色、没有本地英语音色，
     断网时英文朗读可能无声（联网恢复）；再点一次同一个按钮 = 停止。 */
  var voiceList = [];
  var voiceLoaded = false;
  var spkToken = 0;
  var spkText = '';
  var spkKeep = [];
  var spkRunning = false;
  function loadVoices() {
    try {
      if (!window.speechSynthesis) return;
      var vs = window.speechSynthesis.getVoices();
      if (vs && vs.length) { voiceList = vs; voiceLoaded = true; syncVoiceUI(); }
    } catch (e) { /* ignore */ }
  }
  function voiceLangCN(lang) {
    if (/^en[-_]GB/i.test(lang)) return '英式';
    if (/^en[-_]US/i.test(lang)) return '美式';
    if (/^en[-_]AU/i.test(lang)) return '澳式';
    if (/^en[-_]CA/i.test(lang)) return '加式';
    if (/^en[-_]IE/i.test(lang)) return '爱尔兰';
    if (/^en[-_]NZ/i.test(lang)) return '新西兰';
    if (/^en[-_]IN/i.test(lang)) return '印度';
    return lang || '英语';
  }
  function voiceShort(v) { return v.name.replace(/^Microsoft\s+/, '').split(' - ')[0]; }
  function voiceLabel(v) {
    return voiceShort(v) + ' · ' + voiceLangCN(v.lang) + ' · ' + (/Natural/i.test(v.name) ? '神经网络' : '标准') + '（' + (v.localService ? '本地' : '在线') + '）';
  }
  function enVoices() {
    var gb = [], other = [];
    for (var i = 0; i < voiceList.length; i++) {
      var v = voiceList[i];
      if (!/^en([-_]|$)/i.test(v.lang || '')) continue;
      if (/^en[-_]GB/i.test(v.lang)) gb.push(v); else other.push(v);
    }
    function score(v) { return (/Natural/i.test(v.name) ? 0 : 2) + (v.lang === 'en-GB' ? 0 : 0); }
    gb.sort(function (a, b) { return score(a) - score(b); });
    other.sort(function (a, b) { return score(a) - score(b); });
    return gb.concat(other);
  }
  function autoVoice() {
    if (!voiceList.length) loadVoices();
    var ev = enVoices(), i;
    for (i = 0; i < ev.length; i++) if (/^en[-_]GB/i.test(ev[i].lang) && /Natural/i.test(ev[i].name)) return ev[i];
    for (i = 0; i < ev.length; i++) if (/^en[-_]GB/i.test(ev[i].lang)) return ev[i];
    return ev[0] || null;
  }
  function pickVoice() {
    var want = state.settings && state.settings.voice;
    if (want) for (var i = 0; i < voiceList.length; i++) if (voiceList[i].name === want) return voiceList[i];
    return autoVoice();
  }
  function voiceOptionsHTML() {
    var ev = enVoices();
    var cur = (state.settings && state.settings.voice) || '';
    if (!ev.length) return '<option value="">' + (voiceLoaded ? '本机没有英语音色' : '音色加载中…') + '</option>';
    var html = '<option value="">自动（优先英式神经网络音色）</option>';
    html += ev.map(function (v) {
      return '<option value="' + esc(v.name) + '"' + (v.name === cur ? ' selected' : '') + '>' + esc(voiceLabel(v)) + '</option>';
    }).join('');
    if (cur && !ev.some(function (v) { return v.name === cur; })) {
      html += '<option value="' + esc(cur) + '" selected>' + esc(cur) + '（本机没有，已回退自动）</option>';
    }
    return html;
  }
  function voiceNowText() {
    if (!voiceLoaded) return '正在加载音色列表…';
    var v = pickVoice();
    if (!v) return '本机没有可用的英语音色，朗读会使用浏览器默认语音（发音可能不准）';
    return '当前使用：' + voiceLabel(v);
  }
  function syncVoiceUI() {
    var sel = $('voiceSel');
    if (sel) sel.innerHTML = voiceOptionsHTML();
    var el = $('voiceNow');
    if (el) el.textContent = voiceNowText();
  }
  /* 长句拆成短句再排队朗读：Chromium 对超长 utterance 会中途停读，
     写作范文这种 100+ 词的整段必须拆开。 */
  function splitSpeech(s) {
    s = String(s).replace(/\s+/g, ' ').trim();
    if (!s) return [];
    if (s.length <= 150) return [s];
    var raw = s.match(/[^.!?;]+[.!?;]+["')\]]*\s*|[^.!?;]+$/g) || [s];
    var out = [], cur = '';
    for (var i = 0; i < raw.length; i++) {
      var p = raw[i].replace(/\s+$/, '');
      if (!p) continue;
      if (p.length > 180) {
        if (cur) { out.push(cur); cur = ''; }
        var words = p.split(' '), line = '';
        for (var w = 0; w < words.length; w++) {
          if (line && (line.length + 1 + words[w].length) > 150) { out.push(line); line = ''; }
          line = line ? line + ' ' + words[w] : words[w];
        }
        if (line) cur = line;
        continue;
      }
      if (cur && (cur.length + 1 + p.length) > 150) { out.push(cur); cur = ''; }
      cur = cur ? cur + ' ' + p : p;
    }
    if (cur) out.push(cur);
    return out;
  }

  /* ---------------- 逐句朗读高亮（.sp-seg） ----------------
     把范文 / 听力原文的英文切成句子 span：朗读时当前句高亮；
     单句朗读时用 utterance 的 boundary 事件再高亮当前词（CSS Custom Highlight API，
     浏览器 / 音色不支持 boundary 时自动退化为只高亮整句）。 */
  function splitSentences(text) {
    var s = String(text == null ? '' : text);
    if (!s) return [];
    var out = [], start = 0, i = 0, n = s.length;
    var abbr = /^(mr|mrs|ms|dr|prof|st|no|vs|etc|e\.g|i\.e|a\.m|p\.m)$/i;
    function boundary(end) {
      while (end < n && /\s/.test(s.charAt(end))) end++; // 边界后的空白并进本段，保证拼回原文一字不差
      if (end > start) out.push(s.slice(start, end));
      start = end; i = end;
    }
    while (i < n) {
      var ch = s.charAt(i);
      if (ch === '\n') { boundary(i + 1); continue; }
      if (ch === '.' || ch === '!' || ch === '?') {
        var j = i + 1;
        while (j < n && /["')\]\u201d]/.test(s.charAt(j))) j++;
        if (j >= n || /\s/.test(s.charAt(j))) {
          var m = s.slice(start, i).match(/([A-Za-z][A-Za-z.]*)$/);
          var w = m ? m[1].replace(/\.$/, '') : '';
          if (!(ch === '.' && abbr.test(w))) { boundary(j); continue; }
        }
      }
      i++;
    }
    if (start < n) out.push(s.slice(start));
    return out;
  }
  /* 单段超过 150 字符时在逗号 / 分号 / 冒号或空格处再切，避免 Chromium 对超长 utterance 中途停读 */
  function splitLongPiece(p) {
    if (p.replace(/\s+/g, ' ').trim().length <= 150) return [p];
    var res = [], rest = p;
    while (rest.replace(/\s+/g, ' ').trim().length > 150) {
      var lim = Math.min(rest.length - 1, 148), cut = -1, k;
      for (k = lim; k >= 40; k--) {
        var c = rest.charAt(k);
        if (c === ',' || c === ';' || c === ':' || c === '\u2014') { cut = k + 1; break; }
      }
      if (cut < 0) {
        for (k = lim; k >= 40; k--) if (/\s/.test(rest.charAt(k))) { cut = k + 1; break; }
      }
      if (cut < 0) cut = Math.min(rest.length, 150);
      res.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (rest) res.push(rest);
    return res;
  }
  function segHTML(text) {
    var raw = [], pieces = splitSentences(text);
    for (var i = 0; i < pieces.length; i++) {
      var ps = splitLongPiece(pieces[i]);
      for (var k = 0; k < ps.length; k++) raw.push(ps[k]);
    }
    var segs = [];
    for (var j = 0; j < raw.length; j++) {
      var p = raw[j];
      if (!p) continue;
      if (!p.replace(/\s+/g, '')) { // 纯空白并入相邻句，避免出现空白 span
        if (j + 1 < raw.length) { raw[j + 1] = p + raw[j + 1]; continue; }
        if (segs.length) { segs[segs.length - 1] += p; continue; }
      }
      segs.push(p);
    }
    return segs.map(function (t, si) {
      return '<span class="sp-seg" data-sp="' + si + '">' + esc(t) + '</span>';
    }).join('');
  }
  function clearWordHl() {
    try { if (window.CSS && CSS.highlights) CSS.highlights.delete('bec-word'); } catch (e) { /* ignore */ }
  }
  function clearSpHl() {
    try {
      var els = app.querySelectorAll('.sp-now');
      for (var i = 0; i < els.length; i++) els[i].classList.remove('sp-now');
    } catch (e) { /* ignore */ }
    clearWordHl();
  }
  function markSeg(seg) {
    clearSpHl();
    if (seg) seg.classList.add('sp-now');
  }
  /* 把规范化文本（空白折叠 / trim）的下标映射回 span 内文本节点的原始下标 */
  function segRawOffset(segEl, normIdx) {
    var node = segEl.firstChild;
    if (!node || node.nodeType !== 3) return -1;
    var raw = node.nodeValue, r = 0, n = 0;
    while (r < raw.length && /\s/.test(raw.charAt(r))) r++;
    while (n < normIdx && r < raw.length) {
      if (/\s/.test(raw.charAt(r))) {
        while (r < raw.length && /\s/.test(raw.charAt(r))) r++;
        n++;
      } else { r++; n++; }
    }
    return r;
  }
  function hlSegWord(seg, txt, ev) {
    clearWordHl();
    if (!seg || !ev || ev.name !== 'word') return;
    if (!(window.CSS && CSS.highlights && typeof Highlight !== 'undefined')) return;
    var node = seg.firstChild;
    if (!node || node.nodeType !== 3) return;
    var isW = function (ch) { return /[A-Za-z0-9'\u2019\-]/.test(ch || ''); };
    var ci = Math.max(0, Math.min(txt.length, ev.charIndex == null ? 0 : ev.charIndex | 0));
    if (ci < txt.length && !isW(txt.charAt(ci))) {
      while (ci < txt.length && !isW(txt.charAt(ci))) ci++;
      if (ci >= txt.length) return;
    }
    var a = ci, b = ci;
    while (a > 0 && isW(txt.charAt(a - 1))) a--;
    while (b < txt.length && isW(txt.charAt(b))) b++;
    var r0 = segRawOffset(seg, a), r1 = segRawOffset(seg, b);
    if (r0 < 0 || r1 <= r0 || r1 > node.nodeValue.length) return;
    try {
      var range = document.createRange();
      range.setStart(node, r0);
      range.setEnd(node, r1);
      CSS.highlights.set('bec-word', new Highlight(range));
    } catch (e) { /* ignore */ }
  }
  /* 听力播放中按行高亮原文对照（lids 与 playListen 的 lines 一一对应） */
  function markListenLines(lids) {
    clearSpHl();
    if (!lids || !lids.length) return;
    var want = {};
    for (var i = 0; i < lids.length; i++) want[lids[i]] = 1;
    var lines = app.querySelectorAll('.ls-line');
    for (var j = 0; j < lines.length; j++) {
      if (want[lines[j].getAttribute('data-lid')]) {
        var tx = lines[j].querySelector('.ls-tx');
        if (tx) tx.classList.add('sp-now');
      }
    }
  }
  /* 逐句朗读：每句一个 utterance，句级高亮不依赖 boundary；
     boundary 可用时再给当前词加 Highlight。label 用于「朗读范文」按钮再次点击停止。 */
  function speakSegs(container, fromIdx, label) {
    if (!container) return;
    var segs = [].slice.call(container.querySelectorAll('.sp-seg'));
    if (!segs.length) {
      var fb = (container.textContent || '').replace(/\s+/g, ' ').trim();
      if (fb) speak(fb);
      return;
    }
    if (!window.speechSynthesis || typeof window.SpeechSynthesisUtterance === 'undefined') { toast('当前浏览器不支持朗读'); return; }
    var s = String(label == null ? '' : label).replace(/\s+/g, ' ').trim();
    var synth = window.speechSynthesis;
    if (fromIdx === 0 && s && spkRunning && spkText === s) { stopSpeak(); return; }
    try {
      if (isOffline() && !hasLocalEnVoice()) {
        var warnAt = Date.now();
        if (warnAt - (speakSegs._warnAt || 0) > 8000) { speakSegs._warnAt = warnAt; toast('当前离线，英文朗读可能无声（联网后恢复）'); }
      }
      stopSpeak();
      var v = pickVoice();
      var token = spkToken;
      spkRunning = true;
      spkText = fromIdx === 0 ? s : '';
      refreshSayBtns();
      var list = segs.slice(Math.max(0, fromIdx || 0));
      var i = 0;
      var finish = function () {
        if (token !== spkToken) return;
        spkRunning = false;
        spkText = '';
        spkKeep = [];
        clearSpHl();
        refreshSayBtns();
      };
      var next = function () {
        if (token !== spkToken) return;
        if (i >= list.length) { finish(); return; }
        var seg = list[i++];
        var txt = String(seg.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt) { next(); return; }
        var u = new SpeechSynthesisUtterance(txt);
        u.lang = v && v.lang ? v.lang : 'en-GB';
        u.rate = 0.92;
        if (v) u.voice = v;
        u.onstart = function () { if (token === spkToken) markSeg(seg); };
        u.onboundary = function (ev) { if (token === spkToken) hlSegWord(seg, txt, ev); };
        var ended = false;
        var advance = function () {
          if (ended) return;
          ended = true;
          if (token !== spkToken) return;
          clearWordHl();
          if (i < list.length) next(); else finish();
        };
        u.onend = advance;
        u.onerror = advance;
        spkKeep.push(u);
        synth.speak(u);
      };
      next();
    } catch (e) { spkRunning = false; spkText = ''; }
  }
  function refreshSayBtns() {
    var btns = document.querySelectorAll('.say[data-act="speak"]');
    for (var i = 0; i < btns.length; i++) {
      var on = !!spkText && btns[i].getAttribute('data-v') === spkText;
      btns[i].textContent = on ? '⏹' : '🔊';
      btns[i].classList.toggle('on', on);
      btns[i].title = on ? '停止朗读' : '朗读（英式发音）';
    }
    // 大按钮（朗读短文 / 朗读整段 / 朗读范文等）：播放中显示「⏹ 停止」，停后恢复原文案
    var bigs = document.querySelectorAll('.btn[data-act="speak"], .btn[data-act="speak-el"]');
    for (var j = 0; j < bigs.length; j++) {
      var b = bigs[j];
      var orig = b.getAttribute('data-lab0');
      if (orig == null) { orig = b.textContent; b.setAttribute('data-lab0', orig); }
      var actJ = b.getAttribute('data-act'), isOn;
      if (actJ === 'speak-el') {
        var hostJ = $(b.getAttribute('data-v'));
        var lab = (b.getAttribute('data-txt') || (hostJ ? hostJ.textContent : '') || '').replace(/\s+/g, ' ').trim();
        isOn = !!(spkRunning && spkText && lab && spkText === lab);
      } else {
        isOn = !!spkText && (b.getAttribute('data-v') || '').replace(/\s+/g, ' ').trim() === spkText;
      }
      b.textContent = isOn ? '⏹ 停止' : orig;
      b.classList.toggle('on', isOn);
    }
  }
  function setLNow(txt) {
    var el = document.getElementById('lNow');
    if (el) el.textContent = txt || '';
  }
  function stopSpeak() {
    spkToken++;
    spkText = '';
    spkKeep = [];
    spkRunning = false;
    clearSpHl();
    setLNow('');
    if (lPlay) { lPlay = ''; syncListenBtns(); }
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
    refreshSayBtns();
  }
  function hasLocalEnVoice() {
    for (var i = 0; i < voiceList.length; i++) {
      var v = voiceList[i];
      if (v && v.localService && /^en/i.test(v.lang || '')) return true;
    }
    return false;
  }
  function speak(text) {
    var s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!s) return;
    if (!window.speechSynthesis || typeof window.SpeechSynthesisUtterance === 'undefined') {
      toast('当前浏览器不支持朗读');
      return;
    }
    try {
      var synth = window.speechSynthesis;
      if (spkText === s && (synth.speaking || synth.pending)) { stopSpeak(); return; }
      if (isOffline() && !hasLocalEnVoice()) {
        var warnAt = Date.now();
        if (warnAt - (speak._warnAt || 0) > 8000) { speak._warnAt = warnAt; toast('当前离线，英文朗读可能无声（联网后恢复）'); }
      }
      stopSpeak();
      var chunks = splitSpeech(s);
      if (!chunks.length) return;
      var v = pickVoice();
      var token = spkToken;
      spkText = s;
      refreshSayBtns();
      var done = function () {
        if (token !== spkToken) return;
        spkRunning = false;
        spkText = '';
        spkKeep = [];
        refreshSayBtns();
      };
      for (var i = 0; i < chunks.length; i++) {
        var u = new SpeechSynthesisUtterance(chunks[i]);
        u.lang = v && v.lang ? v.lang : 'en-GB';
        u.rate = 0.92;
        if (v) u.voice = v;
        if (i === chunks.length - 1) { u.onend = done; u.onerror = done; }
        spkKeep.push(u);
        synth.speak(u);
      }
    } catch (e) { /* 朗读不可用不影响其它功能 */ }
  }
  function autoSpeak(text) {
    if (state.settings && state.settings.speak !== false) speak(text);
  }

  /* ---------------- 划词查词（只用本机词库，不联网） ----------------
     阅读原文 / 听力原文里选中或双击英文词 → 浮层给释义、朗读、加入错词本、打开学习解析。
     词形还原只做常见变化（所有格 / 复数 / -ed / -ing / -ly），短语按整条匹配。 */
  var GIDX = null;
  function glossIndex() {
    if (GIDX) return GIDX;
    GIDX = {};
    for (var i = 0; i < D.vocab.length; i++) {
      var it = D.vocab[i], k = String(it.en || '').toLowerCase().replace(/\s+/g, ' ').trim();
      if (k && !GIDX[k]) GIDX[k] = it;
    }
    return GIDX;
  }
  function lookupGloss(raw) {
    var w = String(raw || '').replace(/[\u2019\u2018]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
    if (!w) return null;
    var idx = glossIndex();
    if (idx[w]) return { it: idx[w], note: '' };
    var cands = [];
    var add = function (c) { if (c && c.length > 1 && cands.indexOf(c) < 0) cands.push(c); };
    if (/'s$/.test(w)) add(w.slice(0, -2));
    if (/s'$/.test(w)) add(w.slice(0, -1));
    if (!/\s/.test(w)) {
      var s = w;
      if (/ies$/.test(s)) add(s.replace(/ies$/, 'y'));
      if (/ied$/.test(s)) add(s.replace(/ied$/, 'y'));
      if (/es$/.test(s)) add(s.slice(0, -2));
      if (/s$/.test(s) && !/ss$/.test(s)) add(s.slice(0, -1));
      if (/ed$/.test(s)) {
        add(s.slice(0, -2));
        add(s.slice(0, -1));
        if (/([pbmtsdgnrlz])\1ed$/.test(s)) add(s.slice(0, -3));
      }
      if (/ing$/.test(s)) {
        add(s.slice(0, -3));
        add(s.slice(0, -3) + 'e');
        if (/([pbmtsdgnrlz])\1ing$/.test(s)) add(s.slice(0, -4));
      }
      if (/ily$/.test(s)) add(s.slice(0, -3) + 'y');
      else if (/ly$/.test(s)) add(s.slice(0, -2));
    }
    for (var i = 0; i < cands.length; i++) {
      if (idx[cands[i]]) return { it: idx[cands[i]], note: '词形还原：' + w + ' → ' + cands[i] };
    }
    return null;
  }
  function closeGloss() {
    var p = $('glossPop');
    if (p && p.parentNode) p.parentNode.removeChild(p);
  }
  function glossPopHTML(raw, hit) {
    if (!hit) {
      return '<div class="gp-head"><b class="gp-en" lang="en-GB">' + esc(raw) + '</b>' +
        '<button class="gp-x" data-act="gloss-close" title="关闭" aria-label="关闭">✕</button></div>' +
        '<div class="gp-zh gp-miss">未收录在本站词库（' + D.vocab.length + ' 条）中。' +
        (/\s/.test(raw) ? '短语要整条收录；可只选其中一个词试试。' : '只还原常见词形（-s / -ed / -ing / 所有格），不规则变化请到词库搜索原形。') + '</div>';
    }
    var it = hit.it, wrong = isWrong(it);
    return '<div class="gp-head"><b class="gp-en" lang="en-GB">' + esc(it.en) + '</b>' + posTag(it) +
      '<button class="say sm" data-act="speak" data-v="' + esc(it.en) + '" title="朗读" aria-label="朗读">🔊</button>' +
      '<button class="gp-x" data-act="gloss-close" title="关闭" aria-label="关闭">✕</button></div>' +
      '<div class="gp-zh">' + esc(it.zh) + '</div>' +
      '<div class="gp-meta">' + esc(srcLabel(it) || '本站词库') + (hit.note ? ' · ' + esc(hit.note) : '') + '</div>' +
      '<div class="gp-act">' +
        (wrong ? '<span class="gp-in small muted">✓ 已在错词本</span>'
               : '<button class="btn ghost sm" data-act="gloss-add" data-v="' + esc(it.id) + '">加入错词本</button>') +
        '<button class="btn ghost sm" data-act="gloss-detail" data-v="' + esc(it.id) + '">学习解析</button>' +
        '<span class="gp-tip small muted">本机词库 · 不联网</span>' +
      '</div>';
  }
  function showGloss(raw, rect) {
    if (spkRunning) stopSpeak(); // 正在点句朗读时先停，避免与查词打架
    closeGloss();
    var pop = document.createElement('div');
    pop.className = 'gloss-pop';
    pop.id = 'glossPop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '划词查词');
    pop.innerHTML = glossPopHTML(raw, lookupGloss(raw));
    app.appendChild(pop);
    var vw = window.innerWidth || document.documentElement.clientWidth || 1024;
    var vh = window.innerHeight || document.documentElement.clientHeight || 768;
    var w = pop.offsetWidth || 300, h = pop.offsetHeight || 130;
    var left = Math.min(Math.max(8, rect.left), Math.max(8, vw - w - 8));
    var top = rect.bottom + 8;
    if (top + h > vh - 8) top = Math.max(8, rect.top - h - 8);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }
  function onGlossSelect(e) {
    var t = e.target;
    if (t && t.closest && t.closest('.gloss-pop, input, textarea, select, button, a, summary')) return;
    var sel = window.getSelection ? window.getSelection() : null;
    if (!sel || !sel.rangeCount || sel.isCollapsed) return;
    var txt = String(sel.toString() || '').replace(/[\u2019\u2018]/g, "'").replace(/\s+/g, ' ').trim();
    if (!txt || txt.length > 60) return;
    var node = sel.anchorNode;
    var host = node && node.nodeType === 3 ? node.parentNode : node;
    if (!host || !host.closest || !host.closest('[data-gloss]')) return;
    if (!/[A-Za-z]/.test(txt) || /[\u4e00-\u9fff]/.test(txt)) return;
    txt = txt.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    if (!txt) return;
    var rect = null;
    try {
      var r = sel.getRangeAt(0).getBoundingClientRect();
      if (r && (r.width || r.height)) rect = { left: r.left, top: r.top, bottom: r.bottom };
    } catch (err) { /* ignore */ }
    if (!rect && typeof e.clientX === 'number') rect = { left: e.clientX, top: e.clientY, bottom: e.clientY };
    if (!rect) return;
    setTimeout(function () {
      var s2 = window.getSelection ? window.getSelection() : null;
      if (!s2 || s2.isCollapsed) return; // 只是单击、选区已折叠
      showGloss(txt, rect);
    }, 0);
  }

  /* ---------------- 听力模拟：按角色分配音色、顺序播放 ---------------- */
  var lPlay = ''; // 正在播放的听力条目标识（setIdx|partKey|recIdx）
  /* 同性别也要「一人一音色」：把英语音色按女声 / 男声各列成一队，
     第 slot 位同性别角色取该队第 slot 个（不够长就循环）。 */
  function pickSpkVoice(gender, slot) {
    var ev = enVoices(), i, v;
    var fem = /sonia|libby|maisie|hazel|susan|serena|kate|charlotte|female|emma|aria|jenny|michelle|samantha|victoria|karen|moira|tessa/i;
    var mal = /ryan|thomas|george|daniel|oliver|arthur|male[^a-z]|david|mark|guy|james|eric|brian|alex/i;
    var fems = [], mals = [];
    for (i = 0; i < ev.length; i++) {
      v = ev[i];
      if (fem.test(v.name)) fems.push(v);
      else if (mal.test(v.name)) mals.push(v);
    }
    var idx = Math.max(0, slot || 0);
    if (gender === 'F' && fems.length) return fems[idx % fems.length];
    if (gender === 'M' && mals.length) return mals[idx % mals.length];
    // 没有明显性别标识的音色池：按可用音色轮流分配，保证不同角色声音不同
    var gb = [];
    for (i = 0; i < ev.length; i++) if (/^en[-_]GB/i.test(ev[i].lang)) gb.push(ev[i]);
    var pool = gb.length >= 2 ? gb : ev;
    if (!pool.length) return pickVoice();
    var off = gender === 'F' ? 0 : 1;
    return pool[(idx + off) % pool.length];
  }
  function syncListenBtns() {
    var btns = document.querySelectorAll('[data-act="l-play"]');
    for (var i = 0; i < btns.length; i++) {
      var on = !!lPlay && btns[i].getAttribute('data-k') === lPlay;
      btns[i].textContent = on ? '⏹ 停止' : (btns[i].getAttribute('data-lab') || '▶ 播放');
      btns[i].classList.toggle('on', on);
    }
  }
  function stopListen() {
    if (!lPlay) return;
    lPlay = '';
    stopSpeak();
    syncListenBtns();
  }
  /* lines: [['F', '文本'], ...]（Part 2 里说话人标记是 A–E）；
     cast（可选）：{ 说话人标记: { g: 'F'|'M', name: '说话人 A' } }，用来确定性别与界面显示名。
     lids（可选）：与 lines 一一对应的原文行标识（<span class="ls-line" data-lid="…">），播放时高亮当前行。
     同一段内相邻同角色台词合并成一条 utterance，减少停顿。 */
  function playListen(key, lines, rate, cast, lids) {
    if (lPlay === key) { stopListen(); return; }
    if (!window.speechSynthesis || typeof window.SpeechSynthesisUtterance === 'undefined') { toast('当前浏览器不支持朗读'); return; }
    try {
      var synth = window.speechSynthesis;
      if (isOffline() && !hasLocalEnVoice()) {
        var warnAt = Date.now();
        if (warnAt - (playListen._warnAt || 0) > 8000) { playListen._warnAt = warnAt; toast('当前离线，英文朗读可能无声（联网后恢复）'); }
      }
      stopSpeak();
      var token = spkToken;
      lPlay = key;
      var chunks = [], cur = null, spkSlot = {}, spkCnt = { F: 0, M: 0 };
      for (var i = 0; i < lines.length; i++) {
        var spk = lines[i][0], txt = String(lines[i][1] || '').trim();
        if (!txt) continue;
        if (!(spk in spkSlot)) {
          var info = cast && cast[spk] ? cast[spk] : { g: spk === 'M' ? 'M' : 'F', name: spk === 'M' ? '男声' : '女声' };
          var g = info.g === 'M' ? 'M' : 'F';
          spkSlot[spk] = spkCnt[g]++;
          spkSlot['#' + spk] = info.name || spk;
        }
        if (cur && cur.spk === spk && (cur.text.length + txt.length) < 220) { cur.text += ' ' + txt; cur.to = i; }
        else { cur = { spk: spk, text: txt, g: cast && cast[spk] ? (cast[spk].g === 'M' ? 'M' : 'F') : (spk === 'M' ? 'M' : 'F'), slot: spkSlot[spk], name: spkSlot['#' + spk], from: i, to: i }; chunks.push(cur); }
      }
      var last = chunks.length - 1;
      for (var c = 0; c < chunks.length; c++) {
        var u = new SpeechSynthesisUtterance(chunks[c].text);
        var v = pickSpkVoice(chunks[c].g, chunks[c].slot);
        u.lang = v && v.lang ? v.lang : 'en-GB';
        u.rate = rate || 1;
        if (v) u.voice = v;
        setLNow('▶ 正在播放：' + chunks[c].name);
        u.onstart = (function (nm, f, t) {
          return function () {
            if (token !== spkToken) return;
            setLNow('▶ 正在播放：' + nm);
            if (lids && lids.length) markListenLines(lids.slice(f, t + 1));
          };
        })(chunks[c].name, chunks[c].from, chunks[c].to);
        if (c === last) {
          u.onend = u.onerror = function () {
            if (token !== spkToken) return;
            lPlay = ''; spkKeep = []; setLNow(''); clearSpHl(); syncListenBtns();
          };
        }
        spkKeep.push(u);
        synth.speak(u);
      }
      syncListenBtns();
    } catch (e) { lPlay = ''; setLNow(''); syncListenBtns(); }
  }
  if (window.speechSynthesis) {
    loadVoices();
    try { window.speechSynthesis.addEventListener('voiceschanged', loadVoices); } catch (e) { /* 老浏览器用 onvoiceschanged */ }
    try { window.speechSynthesis.onvoiceschanged = loadVoices; } catch (e) { /* ignore */ }
  }

  function stats() {
    var vc = vocabCounts();
    var routeDone = 0;
    for (var r = 0; r < D.route.lessons.length; r++) if (state.route[D.route.lessons[r].key]) routeDone++;
    var writingDone = 0;
    D.writing.prompts.forEach(function (p) { if (state.writing[p.id] && state.writing[p.id].done) writingDone++; });
    var spDone = 0;
    for (var j = 0; j < D.speaking.part2.length; j++) if (state.speaking['t' + j]) spDone++;
    var rSets = (state.reading && state.reading.sets) || {};
    var readingDone = 0, readingTotal = 0;
    D.reading.sets.forEach(function (st) {
      var sp = (rSets[st.id] && rSets[st.id].parts) || {};
      readingTotal += st.parts.length;
      st.parts.forEach(function (p) { if (sp[p.key] && sp[p.key].checked) readingDone++; });
    });
    var lSets = (state.listening && state.listening.sets) || {};
    var listenDone = 0;
    D.listening.sets.forEach(function (s) { if (lSets[s.id] && lSets[s.id].done) listenDone++; });
    return {
      mastered: vc.mastered, reviewing: vc.reviewing, due: vc.due, unseen: vc.unseen,
      vocabTotal: D.vocab.length,
      newQuota: newQuota(vc),
      dailyNew: ensureDaily().newDone || 0, dailyRev: ensureDaily().revDone || 0,
      routeDone: routeDone, routeTotal: D.route.lessons.length,
      writingDone: writingDone, writingTotal: D.writing.prompts.length,
      spDone: spDone, spTotal: D.speaking.part2.length,
      readingDone: readingDone, readingTotal: readingTotal,
      listenDone: listenDone, listenTotal: D.listening.sets.length
    };
  }

  /* ---------------- tabs ---------------- */
  function scrollTabIntoView() {
    var on = tabsEl.querySelector('button.on');
    if (!on) return;
    var a = on.getBoundingClientRect(), b = tabsEl.getBoundingClientRect();
    if (a.left < b.left) tabsEl.scrollLeft -= (b.left - a.left) + 8;
    else if (a.right > b.right) tabsEl.scrollLeft += (a.right - b.right) + 8;
  }
  function renderTabs() {
    tabsEl.innerHTML = TABS.map(function (t) {
      return '<button data-act="tab" data-v="' + t[0] + '" class="' + (ui.tab === t[0] ? 'on' : '') + '">' + t[1] + '</button>';
    }).join('');
    scrollTabIntoView();
  }
  /* 窄屏下横向滚动的 chip 行 / 分段控件：把当前选中项滚进可视区（否则「评分标准」「错词本」等最后一个会被裁掉） */
  function scrollActiveChips() {
    var boxes = app.querySelectorAll('.paper-tabs, .chips-row, .seg');
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i], on = box.querySelector('.chip.on');
      if (!on || box.scrollWidth <= box.clientWidth + 2) continue;
      var a = on.getBoundingClientRect(), b = box.getBoundingClientRect();
      if (a.left < b.left) box.scrollLeft -= (b.left - a.left) + 10;
      else if (a.right > b.right) box.scrollLeft += (a.right - b.right) + 10;
    }
  }

  /* ---------------- views ---------------- */
  var views = {};

  views.home = function () {
    var s = stats();
    var stk = streakInfo();
    var d = daysLeft();
    var cd = d === null ? '—' : (d >= 0 ? d : '已过 ' + Math.abs(d));
    var wkTxt = (d === null) ? '日期待定' : (d < 0 ? '考试日期已过' : '约 ' + Math.max(0, Math.round(d / 7)) + ' 周');
    var cap = dailyCap();
    var extras = [];
    var nextLesson = null;
    for (var i = 0; i < D.route.lessons.length; i++) {
      if (!state.route[D.route.lessons[i].key]) { nextLesson = D.route.lessons[i]; break; }
    }
    if (nextLesson) extras.push(['route', '学习路线 · 第 ' + nextLesson.idx + ' 课', nextLesson.title + (nextLesson.en ? '（' + nextLesson.en + '）' : '')]);
    for (var w = 0; w < D.writing.prompts.length; w++) {
      var p = D.writing.prompts[w];
      if (!(state.writing[p.id] && state.writing[p.id].done)) {
        extras.push(['writing', '写作练习 · Part ' + p.part + ' ' + p.kind, p.scene]);
        break;
      }
    }
    for (var k = 0; k < D.speaking.part2.length; k++) {
      if (!state.speaking['t' + k]) {
        extras.push(['speaking', '口语 Part 2 · 1 分钟陈述', D.speaking.part2[k][0]]);
        break;
      }
    }
    var nextRd = null;
    for (var rsi = 0; rsi < D.reading.sets.length && !nextRd; rsi++) {
      var rset0 = D.reading.sets[rsi];
      var rsp0 = (state.reading.sets[rset0.id] && state.reading.sets[rset0.id].parts) || {};
      for (var rp = 0; rp < rset0.parts.length; rp++) {
        if (!(rsp0[rset0.parts[rp].key] && rsp0[rset0.parts[rp].key].checked)) { nextRd = { si: rsi, set: rset0, part: rset0.parts[rp] }; break; }
      }
    }
    if (nextRd) extras.push(['reading', '阅读训练 · ' + nextRd.set.title.replace('阅读模拟 · ', '') + ' ' + nextRd.part.label + ' ' + nextRd.part.name, '已完成 ' + s.readingDone + ' / ' + s.readingTotal + ' 个部分，接着做 ' + nextRd.part.label, nextRd.si, nextRd.part.key]);
    if (s.listenDone < s.listenTotal) extras.push(['listening', '听力模拟 · 已练 ' + s.listenDone + ' / ' + s.listenTotal + ' 套', '三部分 30 题，用浏览器语音播放，做完对答案']);
    if (!extras.length) extras.push(['exam', '全部模块都练过一遍了', '回到考试地图，按薄弱部分二刷']);

    /* 今日任务 = 3 件事：复习到期 → 背新词 → 1 个按星期轮换的模块；其余模块收进折叠（选做），做不完不欠账 */
    var ROT = ['route', 'writing', 'speaking', 'reading', 'listening'];
    var EXT_MIN = { route: 5, writing: 12, speaking: 5, reading: 8, listening: 15, exam: 5 };
    var wd = (new Date().getDay() + 6) % 7; // 周一 = 0
    var pick = null;
    for (var ri = 0; ri < ROT.length && !pick; ri++) {
      var want = ROT[(wd + ri) % ROT.length];
      for (var rj = 0; rj < extras.length; rj++) if (extras[rj][0] === want) { pick = extras[rj]; break; }
    }
    if (!pick) pick = extras[0];

    var revDone = s.due > 0 && s.dailyRev >= s.due;
    var newDone = s.unseen > 0 && s.dailyNew >= s.newQuota;
    var remRev = Math.max(0, s.due - s.dailyRev);
    var remNew = Math.max(0, s.newQuota - s.dailyNew);
    /* 估算：新词约 20 秒一个、复习约 8 秒一个，模块按下表的经验分钟数 */
    var estMin = Math.round((remRev * 8 + remNew * 20) / 60) + (EXT_MIN[pick[0]] || 5);
    var jobs = [];
    if (s.due > 0) jobs.push({ tab: 'vocab', title: '复习到期词 ' + s.due + ' 个', desc: '今日已复习 ' + s.dailyRev + ' / ' + s.due + ' · 按 1 / 3 / 7 天间隔到期，先复习再背新词', fmode: 'review', btn: revDone ? '再复习一组' : '开始复习', tag: revDone ? '已完成' : '必做', done: revDone });
    if (s.unseen > 0) jobs.push({ tab: 'vocab', title: '背新词 ' + s.newQuota + ' 个', desc: '今日已学 ' + s.dailyNew + ' / ' + s.newQuota + ' · 每天上限 ' + cap + ' 个，一组正好按剩余配额出题', fmode: 'new', btn: newDone ? '加练 10 张' : '开始背词', tag: newDone ? '已完成' : '必做', done: newDone });
    jobs.push({ tab: pick[0], title: pick[1], desc: pick[2] + ' · 按星期轮换，今天轮到它（选做）', btn: '去练', tag: '选做', done: false, rset: pick[3], rpart: pick[4] });
    var leadText;
    if (s.due > 0 || s.unseen > 0) {
      var flow = [];
      if (s.due > 0) flow.push('复习');
      if (s.unseen > 0) flow.push('背新词');
      leadText = '今天 ' + jobs.length + ' 件事：' + flow.join(' → ') + ' → 1 个轮换模块（按星期轮换，已完成自动跳过），约 ' + estMin + ' 分钟。时间紧就先做词库；模块做不完明天也会轮到，不用补。';
    } else {
      leadText = '词库今天没有新词和复习了，只剩 1 个轮换模块（按星期轮换），约 ' + estMin + ' 分钟；其他模块在下面的折叠里，想加练再点。';
    }
    var rest = extras.filter(function (t) { return t !== pick; });
    function jobHTML(j) {
      return '<div class="todo-item' + (j.done ? ' done' : '') + '"><span class="dot"></span>' +
        '<div class="grow"><b>' + esc(j.title) + '</b> <span class="pill ' + (j.done ? 'ok' : (j.tag === '选做' ? 'gray' : 'warn')) + '">' + esc(j.tag) + '</span>' +
        '<div class="small muted">' + esc(j.desc) + '</div></div>' +
        '<button class="btn ' + (j.done ? 'ghost ' : '') + 'sm" data-act="tab" data-v="' + j.tab + '"' + (j.fmode ? ' data-fmode="' + j.fmode + '"' : '') + (j.rset != null ? ' data-rset="' + j.rset + '" data-rpart="' + esc(j.rpart || '') + '"' : '') + '>' + esc(j.btn) + '</button></div>';
    }

    return '' +
      '<div class="grid g2">' +
        '<div class="card countdown">' +
          '<div class="lbl muted small">距离考试（可改日期）</div>' +
          '<div class="num">' + esc(cd) + ' <span class="small muted" style="font-weight:400">天</span></div>' +
          '<div class="count-date">' +
            '<label class="small muted" for="examDate">目标日期</label>' +
            '<input type="date" id="examDate" value="' + esc(state.examDate) + '">' +
            '<span class="small muted note-inline">2027 年官方日期尚未公布，默认按往年 5 月下旬预填。</span>' +
          '</div>' +
          '<div class="count-facts">' +
            '<span class="count-weeks">' + esc(wkTxt) + '</span>' +
            '<span class="small muted">考试每年 5 月举行一次（自 2025 年起）；官方日期公布后在上方改日期，配额与估算会自动重算。</span>' +
          '</div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="lbl muted small">今日学习 · ' + esc(todayStr()) + '</div>' +
          '<div class="today-grid">' +
            '<div class="today-stat"><div class="num">' + s.dailyNew + ' <span>/ ' + s.newQuota + '</span></div>' +
            '<div class="small muted lbl">今日新词（已学 / 配额）</div></div>' +
            '<div class="today-stat"><div class="num">' + s.dailyRev + ' <span>/ ' + s.due + '</span></div>' +
            '<div class="small muted lbl">今日复习（已复习 / 当前到期）</div></div>' +
          '</div>' +
          '<div class="today-cap">' +
            '<span class="small muted">每天新词量</span>' +
            [8, 12, 20].map(function (n) {
              return '<button class="chip' + (cap === n ? ' on' : '') + '" data-act="cap" data-v="' + n + '">' + (n === 8 ? '轻量 8' : (n === 12 ? '标准 12' : '冲刺 20')) + '</button>';
            }).join('') +
            '<span class="small muted">每日上限，点了立即生效；觉得多就切「轻量」</span>' +
          '</div>' +
          '<div class="today-brief">' + esc(quotaBrief(s)) + '</div>' +
          '<details class="fold-help"><summary>配额怎么算 · 复习节奏与词库刷题入口</summary>' +
            '<div class="small muted" style="margin-top:6px">' + esc(quotaText(s)) + '也可以在词库切「选择题」「拼写」刷题，答错自动进错词本。词库里点任意词条可看学习解析：音标、构词拆解 / 逐词释义、形近易混词与例句。</div>' +
          '</details>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="margin-top:16px">' +
        '<div class="hm-head"><div>' +
          '<h2 class="sec" style="margin:0 0 2px">今日任务</h2>' +
          '<div class="small muted">' + esc(leadText) + '</div>' +
        '</div></div>' +
        jobs.map(jobHTML).join('') +
        (rest.length ? '<details class="acc" style="margin-top:10px"><summary>其他模块（选做，还有 ' + rest.length + ' 项）</summary><div style="padding:6px 0 0">' +
          rest.map(function (t) {
            return '<div class="todo-item"><span class="dot" style="background:var(--muted)"></span><div class="grow"><b>' + esc(t[1]) + '</b><div class="small muted">' + esc(t[2]) + '</div></div>' +
              '<button class="btn ghost sm" data-act="tab" data-v="' + t[0] + '"' + (t[3] != null ? ' data-rset="' + t[3] + '" data-rpart="' + esc(t[4] || '') + '"' : '') + '>去练</button></div>';
          }).join('') + '</div></details>' : '') +
      '</div>' +

      '<div class="grid g3 stat-grid" style="margin-top:16px">' +
        statCard('词库掌握', s.mastered + ' / ' + s.vocabTotal, pct(s.mastered, s.vocabTotal), 'vocab', '复习中 ' + s.reviewing + ' · 未学 ' + s.unseen) +
        statCard('阅读训练', s.readingDone + ' / ' + s.readingTotal + ' 部分', pct(s.readingDone, s.readingTotal), 'reading', D.reading.setCount + ' 套 · 每套 45 题') +
        statCard('写作练习', s.writingDone + ' / ' + s.writingTotal + ' 篇', pct(s.writingDone, s.writingTotal), 'writing', 'Part 1 + Part 2') +
        statCard('口语话题', s.spDone + ' / ' + s.spTotal + ' 个', pct(s.spDone, s.spTotal), 'speaking', 'Part 2 话题卡') +
        statCard('听力模拟', s.listenDone + ' / ' + s.listenTotal + ' 套', pct(s.listenDone, s.listenTotal), 'listening', '3 个部分 · 30 题') +
        statCard('学习路线', s.routeDone + ' / ' + s.routeTotal + ' 课', pct(s.routeDone, s.routeTotal), 'route', '18 课自编讲义') +
      '</div>' +

      '<div class="card" style="margin-top:16px">' +
        '<div class="hm-head">' +
          '<div><h2 class="sec" style="margin:0 0 2px">打卡</h2>' +
          '<div class="small muted">' + (stk.today ? '今天已打卡' : '今天还没打卡，背几个词就算') + ' · 在词库每练一个新词记 1 次（同一组里不重复计），近 13 周记录</div></div>' +
          '<div class="hm-stats">' +
            '<div class="hm-stat"><b>' + stk.cur + '</b><span>连续打卡（天）</span></div>' +
            '<div class="hm-stat"><b>' + stk.best + '</b><span>最长连续</span></div>' +
            '<div class="hm-stat"><b>' + stk.days30 + '</b><span>近 30 天打卡</span></div>' +
            '<div class="hm-stat"><b>' + stk.total + '</b><span>累计学习（词次）</span></div>' +
          '</div>' +
        '</div>' +
        '<div class="hm-scroll">' + heatmapHTML() + '</div>' +
      '</div>' +

      '<div class="card" style="margin-top:16px">' +
        '<h2 class="sec">朗读与提示音</h2>' +
        '<p class="small muted" style="margin-top:0">用浏览器自带语音朗读单词和英文句子。Edge 的英语音色都是「在线」神经网络音色（需要联网）；本机若没有装本地英语音色，断网时英文朗读可能无声，联网后恢复。单词卡片、选择题、拼写、口语题、写作范文上的 🔊 都可以点，再点一次停止。</p>' +
        '<div class="set-row">' +
          '<label class="small muted" for="voiceSel">英语音色</label>' +
          '<select id="voiceSel" aria-label="英语音色">' + voiceOptionsHTML() + '</select>' +
          '<button class="btn ghost sm" data-act="voice-test">试听</button>' +
        '</div>' +
        '<div class="small muted" id="voiceNow" style="margin-top:6px">' + esc(voiceNowText()) + '</div>' +
        '<div class="net-note' + (isOffline() ? '' : ' hide') + '" id="netNote">' + esc(NET_TIP) + '</div>' +
        '<div class="set-checks">' +
          '<label class="chk"><input type="checkbox" id="spkAutoSet" ' + (state.settings && state.settings.speak !== false ? 'checked' : '') + '> 卡片自测时自动朗读英文</label>' +
          '<label class="chk"><input type="checkbox" id="sndOn" ' + (state.settings && state.settings.sound !== false ? 'checked' : '') + '> 答对 / 答错 / 计时结束的提示音</label>' +
          '<button class="btn ghost sm" data-act="sound-test" title="试听提示音">试听提示音</button>' +
        '</div>' +
      '</div>' +

      '<div class="note" style="margin-top:16px">' +
        '<b>怎么用：</b>公司电脑直接打开 GitHub Pages 就能用，所有内容都在页面里，不依赖本机文件或外部服务（只有朗读/听力播放用浏览器自带语音，需要联网才有音色）。' +
        '进度存在本机浏览器（localStorage），换电脑不会同步；可用下面的按钮导出 / 导入进度文件。' +
        '用 Edge 打开后还可以点地址栏右侧的安装图标，把本页装成桌面应用：有独立窗口和图标，断网也能打开（页面本体缓存在本机，学习进度照常保存）。' +
        '<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
          '<button class="btn ghost sm" data-act="export">导出进度（JSON）</button>' +
          '<button class="btn ghost sm" data-act="import">导入进度</button>' +
          '<input type="file" id="ioFile" accept=".json,application/json" style="display:none">' +
          '<span class="small" id="ioMsg">' + esc(ui.ioMsg || '') + '</span>' +
        '</div>' +
      '</div>';
  };

  function statCard(label, val, p, tab, sub) {
    return '<div class="card stat" data-act="tab" data-v="' + tab + '" role="button" tabindex="0">' +
      '<div class="lbl">' + esc(label) + '</div>' +
      '<div class="num">' + esc(val) + '</div>' +
      '<div class="bar"><i style="width:' + p + '%"></i></div>' +
      (sub ? '<div class="tiny muted" style="margin-top:6px">' + esc(sub) + '</div>' : '') +
      '</div>';
  }

  function partMeta(paper, it) {
    if (paper.id === 'reading' || paper.id === 'listening') return it.q + ' 题 · ' + it.tip;
    return it.q + ' · ' + it.tip;
  }

  views.exam = function () {
    var m = D.meta;
    var paper = D.papers.filter(function (p) { return p.id === ui.paper; })[0] || D.papers[0];
    var parts = paper.items.map(function (it) {
      return '<div class="part">' +
        '<div class="part-head"><span class="part-no">Part ' + it.no + '</span>' +
        '<span class="part-title">' + esc(it.title) + '</span>' +
        '<span class="part-q">' + esc(partMeta(paper, it)) + '</span></div>' +
        (it.type ? '<div class="type">' + esc(it.type) + '</div>' : '') +
        '<div class="kv"><div class="k">考查</div><div>' + esc(it.focus) + '</div>' +
        '<div class="k">步骤</div><div><ul>' + it.steps.map(function (s2) { return '<li>' + esc(s2) + '</li>'; }).join('') + '</ul></div></div>' +
        '<div class="traps"><b>陷阱</b><ul>' + it.traps.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul></div>' +
        '</div>';
    }).join('');

    function schedulePast(y) {
      var exam = null;
      (y.items || []).forEach(function (kv) {
        if (kv[0] === '笔试' && !exam) {
          var mm = String(kv[1]).match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
          if (mm) exam = new Date(parseInt(y.year, 10), parseInt(mm[1], 10) - 1, parseInt(mm[2], 10));
        }
      });
      var now = new Date();
      var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      if (exam) return exam < today;
      return parseInt(y.year, 10) < now.getFullYear();
    }

    return '' +
      '<div class="card">' +
        '<h2 class="sec">' + esc(m.name) + '</h2>' +
        '<p class="lead">' + esc(m.frequency) + '。' + esc(m.weight) + '。' + esc(m.duration) + '。' + esc(m.fee) + '。</p>' +
        '<div class="grid g4">' +
          pillBox('CEFR 等级', m.cefr) +
          pillBox('分数区间', m.scale) +
          pillBox('通过线', '160 分（A/B/C）') +
          pillBox('考试形式', m.format) +
        '</div>' +
      '</div>' +

      '<div class="card">' +
        '<h2 class="sec">四卷 · 13 个部分</h2>' +
        '<p class="lead">' + esc(m.passLine) + '。单卷失利仍可能通过，但每卷都值 25%，不能放弃任何一卷。</p>' +
        '<div class="paper-tabs">' + D.papers.map(function (p) {
          return '<button class="chip ' + (p.id === ui.paper ? 'on' : '') + '" data-act="paper" data-v="' + p.id + '">' +
            esc(p.name) + ' · ' + p.share + '%</button>';
        }).join('') + '</div>' +
        '<div class="grid g4" style="margin-bottom:6px">' +
          pillBox('时间', paper.minutes + ' 分钟') +
          pillBox('题量', paper.parts + ' 部分 / ' + paper.questions + ' 题') +
          pillBox('权重', paper.share + '%') +
          pillBox('建议用时', paper.timeHint || paper.tips[0]) +
        '</div>' +
        '<p style="font-size:13.5px;color:var(--ink-2)">' + esc(paper.summary) + '</p>' +
        '<div class="callout tips-box"><b>通用策略</b><ol class="tips-list">' + paper.tips.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ol></div>' +
        parts +
      '</div>' +

      '<div class="card">' +
        '<h2 class="sec">报名与考试时间</h2>' +
        '<p class="lead">自 2025 年起每年只有一次考试（5 月），错过报名要再等一年。</p>' +
        '<div class="grid g2">' + D.schedule.map(function (y) {
          var past = schedulePast(y);
          var pill = y.official
            ? (past ? '<span class="pill gray">已结束 · 官方安排供参考</span>' : '<span class="pill ok">已公布</span>')
            : '<span class="pill warn">待官方公布 · 参考</span>';
          return '<div class="tpl"><h3 class="sub">' + esc(y.year) + ' 年 ' + pill + '</h3>' +
            '<table class="tbl">' + y.items.map(function (kv) {
              return '<tr><td class="muted nowrap" style="width:96px">' + esc(kv[0]) + '</td><td>' + esc(kv[1]) + '</td></tr>';
            }).join('') + '</table></div>';
        }).join('') + '</div>' +
        '<p style="margin:14px 0 6px"><b>官方入口</b></p>' +
        '<div class="small">' + D.links.map(function (l) {
          return '<a href="' + esc(l[1]) + '" target="_blank" rel="noopener">' + esc(l[0]) + '</a>';
        }).join(' ｜ ') + '</div>' +
      '</div>';
  };

  function pillBox(k, v) {
    return '<div class="tpl"><div class="tiny muted">' + esc(k) + '</div><div style="font-weight:600;font-size:13.5px">' + esc(v) + '</div></div>';
  }

  views.route = function () {
    var r = D.route;
    var s = stats();
    var firstOpen = '';
    for (var i = 0; i < r.lessons.length; i++) if (!state.route[r.lessons[i].key]) { firstOpen = r.lessons[i].key; break; }
    var tlab = {};
    (D.vocabThemes || []).forEach(function (t) { tlab[t.key] = t.label; });
    function rqWhyHTML(q, chosen) {
      var ok = chosen === q.a;
      return (ok ? '<span class="pill ok">正确</span> ' : '<span class="pill bad">不对</span> ') +
        '正确答案：' + esc(q.opts[q.a]) + ' · ' + esc(q.why);
    }
    function quizHTML(l, qi) {
      var q = l.quiz[qi];
      var key = l.key + ':' + qi;
      var chosen = state.routeQuiz[key];
      var done = chosen != null;
      return '<div class="rq" data-rq="' + esc(key) + '" style="margin:8px 0"' + (done ? ' data-done="1"' : '') + '>' +
        '<div class="small" style="margin-bottom:4px"><b>' + (qi + 1) + '.</b> ' + esc(q.q) + '</div>' +
        q.opts.map(function (o, oi) {
          var cls = 'btn ghost sm rq-opt';
          if (done) { if (oi === q.a) cls += ' on'; else if (oi === chosen) cls += ' danger'; }
          return '<button class="' + cls + '" style="margin:2px 6px 2px 0" data-act="rqpick" data-k="' + esc(l.key) + '" data-i="' + qi + '" data-v="' + oi + '"' + (done ? ' disabled' : '') + '>' + esc(o) + '</button>';
        }).join('') +
        '<div class="small muted rq-why" style="margin-top:4px' + (done ? '' : ';display:none') + '">' + (done ? rqWhyHTML(q, chosen) : '') + '</div></div>';
    }
    return '' +
      '<div class="card">' +
        '<h2 class="sec">学习路线 · ' + r.lessons.length + ' 课</h2>' +
        '<p class="lead">按商务场景编排的 ' + r.lessons.length + ' 课自编讲义：每课一段导读、6 个核心表达、2 个例句和 3 道小练，对应到考试的各个部分。已学完 <b id="routeDoneN">' + s.routeDone + '</b> / ' + s.routeTotal + ' 课；点开一课就能学，小练选完即判分并保存作答，练完勾选「已学完」。</p>' +
      '</div>' +
      '<div style="margin-top:14px">' +
      r.lessons.map(function (l) {
        var done = !!state.route[l.key];
        var open = l.key === firstOpen;
        return '<details class="acc lesson"' + (open ? ' open' : '') + ' style="margin-bottom:10px">' +
          '<summary><b>' + l.idx + ' · ' + esc(l.title) + '</b> <span class="small muted" lang="en-GB">' + esc(l.en) + '</span> <span class="pill ok lesson-done-pill' + (done ? '' : ' hide') + '">已学完</span></summary>' +
          '<div style="padding:10px 2px 2px">' +
            '<div class="u-meta">' +
              '<span class="pill">' + esc(l.focus) + '</span>' +
              (l.theme ? '<button class="btn ghost sm" data-act="goto-vocab" data-v="' + esc(l.theme) + '">看相关词汇' + (tlab[l.theme] ? ' · ' + esc(tlab[l.theme]) : '') + ' →</button>' : '') +
            '</div>' +
            '<p class="small" style="margin:8px 0">' + esc(l.summary) + '</p>' +
            '<div class="grid g2">' +
              '<div class="tpl"><b>核心表达</b><table class="tbl" lang="en-GB">' + l.exprs.map(function (e) {
                return '<tr><td><b>' + esc(e[0]) + '</b> ' + sayBtn(e[0]) + '</td><td>' + esc(e[1]) + '</td></tr>';
              }).join('') + '</table></div>' +
              '<div class="tpl"><b>例句</b>' + l.examples.map(function (e) {
                return '<div style="margin-bottom:8px"><div lang="en-GB">' + esc(e[0]) + ' ' + sayBtn(e[0]) + '</div><div class="small muted">' + esc(e[1]) + '</div></div>';
              }).join('') + '</div>' +
            '</div>' +
            '<div class="tpl" style="margin-top:10px"><b>小练 · ' + l.quiz.length + ' 题</b>' +
              l.quiz.map(function (q, qi) { return quizHTML(l, qi); }).join('') +
            '</div>' +
            '<label class="chk lesson-foot"><input type="checkbox" data-act="route-done" data-v="' + esc(l.key) + '" ' + (done ? 'checked' : '') + '> 已学完这一课</label>' +
          '</div>' +
        '</details>';
      }).join('') +
      '</div>';
  };

  views.vocab = function () {
    var order = ['core_n', 'core_v', 'phrase', 'dept', 'topic', 'exam', 'theme'];
    var cats = [['all', '全部 ' + D.vocab.length]];
    order.forEach(function (k) {
      if (D.groups && D.groups[k]) cats.push([k, D.groups[k].label + ' ' + D.groups[k].count]);
    });
    cats.push(['wrong', '错词本 ' + wrongCount()]);
    var s = stats();
    var lc = D.learningMeta || { ipa: 0, brk: 0, near: 0, syn: 0 };
    ensureLearning(); // 词库页打开后在后台预取学习解析（assets/learning.js），点词条时不必等
    var topicRow = ui.vcat === 'topic' ? '<div class="vocab-bar chips-row" style="margin-top:-4px">' +
      '<button class="chip ' + (!ui.vtopic ? 'on' : '') + '" data-act="vtopic" data-v="">全部主题</button>' +
      (D.vocabTopics || []).map(function (t) {
        return '<button class="chip ' + (ui.vtopic === t.key ? 'on' : '') + '" data-act="vtopic" data-v="' + esc(t.key) + '">' + esc(t.label) + ' ' + t.count + '</button>';
      }).join('') + '</div>' : '';
    var themeRow = ui.vcat === 'theme' ? '<div class="vocab-bar chips-row" style="margin-top:-4px">' +
      '<button class="chip ' + (!ui.vtheme ? 'on' : '') + '" data-act="vtheme" data-v="">全部 14 个主题</button>' +
      (D.vocabThemes || []).map(function (t) {
        return '<button class="chip ' + (ui.vtheme === t.key ? 'on' : '') + '" data-act="vtheme" data-v="' + esc(t.key) + '">' + esc(t.label) + ' ' + t.count + '</button>';
      }).join('') + '</div>' : '';

    return '' +
      '<div class="card vocab-head">' +
        '<h2 class="sec">词库</h2>' +
        '<div class="vocab-stats small muted">共 ' + D.vocab.length + ' 条 · 已掌握 <b id="vStatM">' + s.mastered + '</b> · 复习中 <b id="vStatR">' + s.reviewing + '</b> · 未学 <b id="vStatU">' + s.unseen + '</b></div>' +
        '<details class="fold-help"><summary>词库构成与学习解析说明</summary>' +
          '<div class="small muted" style="margin-top:6px">核心名词 ' + D.groups.core_n.count + '、核心动词 ' + D.groups.core_v.count + '、常用短语 ' + D.groups.phrase.count + '、部门与职位 ' + D.groups.dept.count + '、阅读主题词汇 ' + D.groups.topic.count + '、高频短语 ' + D.groups.exam.count + '，再加按 14 个商务主题归类的商务主题词 ' + D.groups.theme.count + ' 条，合计 ' + D.vocab.length + ' 条。全部词条为本站自编释义（原创）。</div>' +
          '<div class="small muted" style="margin-top:4px">每条词条都带<b>学习解析</b>：' + lc.ipa + ' 条英式音标、' + (lc.ex || D.vocab.length) + ' 条例句（含译文与出处），其中 ' + lc.brk + ' 条有构词拆解或短语逐词释义、' + lc.syn + ' 条列有近义词、' + lc.near + ' 条列有形近 / 易混词。点词条任意位置即可打开。</div>' +
        '</details>' +
        '<div class="vocab-bar chips-row" style="margin:10px 0 8px">' + cats.map(function (c) {
          return '<button class="chip ' + (ui.vcat === c[0] ? 'on' : '') + '" data-act="vcat" data-v="' + c[0] + '">' + esc(c[1]) + '</button>';
        }).join('') + '</div>' +
        topicRow + themeRow +
        '<div class="vocab-modes"><span class="small muted">练法</span><div class="seg" role="group" aria-label="练习方式">' +
          '<button class="chip ' + (ui.vmode === 'list' ? 'on' : '') + '" data-act="vmode" data-v="list">列表</button>' +
          '<button class="chip ' + (ui.vmode === 'card' ? 'on' : '') + '" data-act="vmode" data-v="card">卡片自测</button>' +
          '<button class="chip ' + (ui.vmode === 'quiz' ? 'on' : '') + '" data-act="vmode" data-v="quiz">选择题</button>' +
          '<button class="chip ' + (ui.vmode === 'spell' ? 'on' : '') + '" data-act="vmode" data-v="spell">拼写</button>' +
        '</div></div>' +
      '</div>' +
      '<div id="vocabBody" style="margin-top:14px"></div>';
  };

  function filteredVocab() {
    var q = ui.vq.trim().toLowerCase();
    return D.vocab.filter(function (it) {
      if (ui.vcat === 'core_n') { if (!(it.cat === 'core' && it.kind === 'n')) return false; }
      else if (ui.vcat === 'core_v') { if (!(it.cat === 'core' && it.kind === 'v')) return false; }
      else if (ui.vcat === 'topic') { if (it.cat !== 'topic') return false; if (ui.vtopic && it.topic !== ui.vtopic) return false; }
      else if (ui.vcat === 'theme') { if (it.cat !== 'theme') return false; if (ui.vtheme && it.topic !== ui.vtheme) return false; }
      else if (ui.vcat === 'dept') { if (!(it.cat === 'dept' || it.cat === 'job')) return false; }
      else if (ui.vcat === 'wrong') { if (!isWrong(it)) return false; }
      else if (ui.vcat !== 'all') { if (it.cat !== ui.vcat) return false; }
      if (ui.vonly && isMastered(it)) return false;
      if (q && (it.en + ' ' + it.zh).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  function posTag(it) {
    var p = it.pos || (it.cat === 'core' ? it.kind : '');
    if (!p) return '';
    return '<span class="pos-tag">' + esc(p) + '</span>';
  }

  function srcLabel(it) {
    return it.src || '';
  }

  function listShellHTML() {
    return '<div class="card vcard" style="padding:10px 14px">' +
      '<div class="vocab-bar" style="margin-bottom:6px">' +
        '<input type="text" id="vsearch" placeholder="搜英文或中文（如 refund / 退款），按 / 聚焦" value="' + esc(ui.vq) + '" autocomplete="off" spellcheck="false">' +
        '<label class="chk"><input type="checkbox" id="vonly" ' + (ui.vonly ? 'checked' : '') + '> 只看未掌握</label>' +
        '<span class="small muted" id="vcount"></span>' +
      '</div>' +
      '<div id="vlistWrap"></div>' +
    '</div>';
  }

  function listRowsHTML(list) {
    var shown = list.slice(0, ui.vlimit);
    var rows = shown.map(function (it) {
      var known = isMastered(it);
      var r = state.vocab[it.id];
      var stage = '';
      if (r && !known) stage = r.lvl > 0 ? ' <span class="pill gray">复习 ' + r.lvl + '/3</span>' : ' <span class="pill warn">待重学</span>';
      return '<tr class="vrow' + (known ? ' known' : '') + '" data-act="vdetail" data-v="' + it.id + '">' +
        '<td><button class="star ' + (known ? 'on' : '') + '" data-act="star" data-v="' + it.id + '" title="直接标为已掌握（跳过复习）" aria-label="标为已掌握">' + (known ? '★' : '☆') + '</button></td>' +
        '<td class="en"><button class="ven" data-act="vdetail" data-v="' + it.id + '" title="查看学习解析：音标 · 构词 · 近义词 · 形近词 · 例句" aria-label="查看 ' + esc(it.en) + ' 的学习解析"><span class="ven-t" lang="en-GB">' + esc(it.en) + '</span>' + (posTag(it) ? ' ' + posTag(it) : '') + '<span class="ven-i">解析</span></button></td>' +
        '<td class="zh">' + esc(it.zh) + stage + '</td>' +
        '<td class="src">' + esc(srcLabel(it)) + '</td></tr>';
    }).join('');
    var html = '<table class="vlist"><tbody>' + rows + '</tbody></table>';
    if (list.length > shown.length) {
      html += '<div class="center" style="padding:10px"><button class="btn ghost sm" data-act="vmore">再显示 200 条（还剩 ' + (list.length - shown.length) + ' 条）</button></div>';
    }
    return html;
  }

  function renderVocabBody() {
    var host = $('vocabBody');
    if (!host) return;
    if (ui.vmode === 'card') { host.innerHTML = flashHTML(); return; }
    if (ui.vmode === 'quiz') { if (!ui.quiz) quizStart(); host.innerHTML = quizHTML(); return; }
    if (ui.vmode === 'spell') {
      if (!ui.spell) spellStart();
      host.innerHTML = spellHTML();
      var si = $('spellInput');
      if (si && ui.spell && ui.spell.item && !ui.spell.checked) { try { si.focus({ preventScroll: true }); } catch (e2) {} }
      return;
    }
    if (!host.querySelector('#vlistWrap')) host.innerHTML = listShellHTML();
    var list = filteredVocab();
    var shown = Math.min(list.length, ui.vlimit);
    var cnt = $('vcount');
    if (cnt) cnt.textContent = '共 ' + list.length + ' 条' + (list.length > shown ? '，已显示 ' + shown : '');
    var wrap = $('vlistWrap');
    if (wrap) {
      wrap.innerHTML = list.length
        ? listRowsHTML(list)
        : '<div class="empty"><b>没有匹配的词条</b>换个关键词，或清除当前筛选重来' +
          '<div style="margin-top:10px"><button class="btn ghost sm" data-act="vclear">清除筛选</button></div></div>';
    }
  }

  function updateVocabStats() {
    var vc = vocabCounts();
    var m = $('vStatM'), r = $('vStatR'), u = $('vStatU');
    if (m) m.textContent = vc.mastered;
    if (r) r.textContent = vc.reviewing;
    if (u) u.textContent = vc.unseen;
  }

  /* ---------------- 词条学习解析（音标 / 构词拆解 / 形近易混词 / 例句） ---------------- */
  var VBY = null;
  function vocabById(id) {
    if (!VBY) { VBY = {}; for (var i = 0; i < D.vocab.length; i++) VBY[D.vocab[i].id] = D.vocab[i]; }
    return VBY[id] || null;
  }
  /* 学习解析（音标 / 构词 / 形近词 / 例句）不随首屏打包，放在 assets/learning.js（window.BEC_LEARNING），
     进入词库页时预取、点开词条时若还没到就显示加载态，加载完自动重绘当前词条。 */
  var LEARN = (typeof window !== 'undefined' && window.BEC_LEARNING) || null;
  var learnState = 0; // 0 未加载 / 1 加载中 / 2 失败
  var learnQueue = [];
  function ensureLearning(cb) {
    if (LEARN) { if (cb) cb(); return; }
    if (cb) learnQueue.push(cb);
    if (learnState === 1) return;
    learnState = 1;
    var sc = document.createElement('script');
    sc.src = (D.learningMeta && D.learningMeta.file) || 'assets/learning.js';
    sc.async = true;
    sc.onload = function () {
      LEARN = window.BEC_LEARNING || null;
      if (!LEARN) { learnState = 2; learnQueue = []; toast('学习解析加载失败，请检查网络后重试'); return; }
      learnState = 0;
      var q = learnQueue; learnQueue = [];
      q.forEach(function (fn) { try { fn(); } catch (e) {} });
    };
    sc.onerror = function () {
      learnState = 2;
      learnQueue = [];
      toast('学习解析加载失败，请检查网络后重试');
    };
    document.head.appendChild(sc);
  }
  function learnOf(id) { return (LEARN && LEARN[id]) || null; }
  var BRK_LABEL = { pre: '前缀', root: '词根', suf: '后缀', word: '词' };
  function isPhraseEntry(it) { return /[\s/()（）]/.test(it.en); }

  function detailHTML(it) {
    var L = learnOf(it.id) || {};
    var brk = L.brk || [], near = L.near || [], ex = L.ex || [], syn = L.syn || [];
    var phrase = isPhraseEntry(it);
    var allWord = brk.length && brk.every(function (p) { return p[0] === 'word'; });
    var h = '<div class="vdet-head">' +
      '<div class="vdet-top"><span class="vdet-en" lang="en-GB">' + esc(it.en) + '</span>' + sayBtn(it.en) + (posTag(it) ? ' ' + posTag(it) : '') + '</div>' +
      '<div class="vdet-meta">' +
        (L.ipa ? '<button class="ipa" data-act="speak" data-v="' + esc(it.en) + '" title="点击朗读">' + esc(L.ipa) + '</button>' : '') +
        (it.src ? '<span class="vdet-tag">' + esc(it.src) + '</span>' : '') +
      '</div>' +
      '<div class="vdet-zh">' + esc(it.zh) + '</div>' +
      (it.sub ? '<div class="vdet-sub">搭配类型：' + esc(it.sub) + '</div>' : '') +
      '</div>';

    if (brk.length) {
      h += '<div class="dsec"><div class="dsec-t">' + ((phrase && allWord) ? '逐词释义' : '构词拆解') + '</div><div class="brks">';
      brk.forEach(function (p) {
        h += '<span class="brk ' + esc(p[0]) + '"><i>' + esc(BRK_LABEL[p[0]] || p[0]) + '</i><b lang="en-GB">' + esc(p[1]) + '</b><em>' + esc(p[2]) + '</em></span>';
      });
      h += '</div>' + (phrase ? '' : '<div class="dsec-note">按前缀 / 词根 / 后缀拆分，帮助记忆词形；词义以整词释义为准。</div>') + '</div>';
    }
    if (syn.length) {
      h += '<div class="dsec"><div class="dsec-t">近义词<span class="dsec-hint">意思相近，点一下切换查看</span></div><div class="nears syns">';
      syn.forEach(function (n) {
        var t = vocabById(n.id);
        var ne = t ? t.en : n.en;
        h += '<button class="near syn" data-act="vdet-go" data-v="' + esc(n.id) + '" title="查看 ' + esc(ne) + ' 的学习解析"><b lang="en-GB">' + esc(ne) + '</b><span>' + esc(t ? t.zh : '') + '</span><i>近义</i></button>';
      });
      h += '</div></div>';
    }
    if (near.length) {
      h += '<div class="dsec"><div class="dsec-t">形近 / 易混词<span class="dsec-hint">点一下切换查看</span></div><div class="nears">';
      near.forEach(function (n) {
        var t = vocabById(n.id);
        var ne = t ? t.en : n.en;
        h += '<button class="near' + (n.tag === '易混' ? ' conf' : '') + '" data-act="vdet-go" data-v="' + esc(n.id) + '" title="查看 ' + esc(ne) + ' 的学习解析"><b lang="en-GB">' + esc(ne) + '</b><span>' + esc(t ? t.zh : '') + '</span><i>' + esc(n.tag) + '</i></button>';
      });
      h += '</div></div>';
    }
    if (ex.length) {
      h += '<div class="dsec"><div class="dsec-t">例句</div><div class="exs">';
      ex.forEach(function (e) {
        h += '<div class="exs-item"><div class="exs-en" lang="en-GB">' + esc(e.en) + ' ' + sayBtn(e.en, 'sm') + '</div>' +
          (e.zh ? '<div class="exs-zh">' + esc(e.zh) + '</div>' : '') +
          '<div class="exs-src">' + esc(e.src || '') + '</div></div>';
      });
      h += '</div></div>';
    }
    h += '<div class="vdet-act"><button class="btn ghost sm" data-act="vdet-star" data-v="' + esc(it.id) + '">' +
      (isMastered(it) ? '★ 已掌握（点击取消）' : '☆ 标为已掌握') + '</button>' +
      '<span class="small muted">快捷键：Esc 关闭' + (ui.dstack.length ? ' · Backspace 返回上一个' : '') + '</span></div>';
    return h;
  }

  function ensureDetNode() {
    var el = $('vdet');
    if (!el) {
      el = document.createElement('div');
      el.id = 'vdet';
      el.className = 'vdet';
      el.addEventListener('click', onDetClick);
      document.body.appendChild(el);
    }
    return el;
  }

  function openDetail(id) {
    var it = vocabById(id);
    if (!it) return;
    ui.vdet = id;
    var el = ensureDetNode();
    el.innerHTML =
      '<div class="vdet-mask" data-act="vdet-close"></div>' +
      '<div class="vdet-panel" role="dialog" aria-modal="true" aria-label="词条学习解析">' +
        '<div class="vdet-bar">' +
          '<span class="vdet-bar-t">词条解析</span>' +
          (ui.dstack.length ? '<button class="btn ghost sm" data-act="vdet-back">‹ 返回上一个</button>' : '') +
          '<button class="btn ghost sm vdet-x" data-act="vdet-close" aria-label="关闭解析">✕ 关闭</button>' +
        '</div>' +
        '<div class="vdet-body">' + (LEARN ? detailHTML(it) : '<div class="small muted vdet-loading">正在加载学习解析（音标 · 构词拆解 · 近义词 · 形近词 · 例句）…</div>') + '</div>' +
      '</div>';
    el.classList.add('on');
    document.body.classList.add('vdet-on');
    if (!LEARN) ensureLearning(function () { if (ui.vdet) openDetail(ui.vdet); });
    var x = el.querySelector('.vdet-x');
    if (x) { try { x.focus({ preventScroll: true }); } catch (e) {} }
  }

  function closeDetail() {
    ui.vdet = '';
    ui.dstack = [];
    var el = $('vdet');
    if (el) { el.classList.remove('on'); el.innerHTML = ''; }
    document.body.classList.remove('vdet-on');
  }

  function onDetClick(e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act'), v = el.getAttribute('data-v');
    if (act === 'speak') { e.preventDefault(); speak(v); return; }
    if (act === 'vdet-go') { if (ui.vdet) ui.dstack.push(ui.vdet); openDetail(v); return; }
    if (act === 'vdet-back') { var prev = ui.dstack.pop(); if (prev) openDetail(prev); return; }
    if (act === 'vdet-close') { closeDetail(); return; }
    if (act === 'vdet-star') {
      toggleMastery(v);
      toast(isMastered({ id: v }) ? '已标为掌握' : '已取消掌握');
      openDetail(v);
      if (ui.tab === 'vocab') { renderVocabBody(); updateVocabStats(); syncWrongChip(); }
      return;
    }
  }

  function toggleMastery(id) {
    if (isMastered({ id: id })) delete state.vocab[id];
    else state.vocab[id] = { lvl: MASTER_LVL, due: 0 };
    save();
  }

  function flashStartHTML() {
    var s = stats();
    var pool = filteredVocab();
    var poolNew = pool.filter(function (it) { return !state.vocab[it.id]; }).length;
    var poolDue = pool.filter(isReviewDue).length;
    return '<div class="card" style="max-width:640px;margin:0 auto">' +
      '<h3 class="sub">卡片自测 · 选一组开始</h3>' +
      '<p class="small muted">复习节奏：第一次答对 → 1 天后复习 → 答对 → 3 天后 → 答对 → 7 天后 → 答对才算掌握（共 4 次）。答错回到第 1 步，并排到本组末尾再考一次；选「模糊」不升级，1 天后再来。</p>' +
      '<div class="grid g2">' +
        '<div class="tpl"><b>今日复习</b>' +
          '<div style="font-size:24px;font-weight:700;color:var(--blue-d)">' + poolDue + ' <span class="small muted" style="font-weight:400">/ 全部到期 ' + s.due + ' 个</span></div>' +
          '<div class="small muted">当前筛选范围内到期数；今日已复习 ' + s.dailyRev + ' 个；每组最多 40 张，按到期先后</div>' +
          '<div style="margin-top:10px"><button class="btn sm" data-act="flash-start" data-v="review"' + (poolDue ? '' : ' disabled') + '>开始复习</button></div></div>' +
        '<div class="tpl"><b>背新词</b>' +
          '<div style="font-size:24px;font-weight:700;color:var(--blue-d)">' + s.dailyNew + ' <span class="small muted" style="font-weight:400">/ ' + s.newQuota + ' 今日配额</span></div>' +
          '<div class="small muted">当前筛选范围内未学 ' + poolNew + ' 个；一组按今日剩余配额出题' + (s.dailyNew >= s.newQuota ? '，今天的量已完成，再练每组 10 张算加练' : '') + '</div>' +
          '<div style="margin-top:10px"><button class="btn sm" data-act="flash-start" data-v="new"' + (poolNew ? '' : ' disabled') + '>背新词</button></div></div>' +
      '</div>' +
      '<div class="small muted" style="margin-top:10px">想刷得更快可以切到「选择题」（四选一）或「拼写」（看中文写英文），答错的词会自动进「错词本」。</div>' +
      '</div>';
  }

  function sayBtn(text, cls) {
    return '<button class="say' + (cls ? ' ' + cls : '') + '" data-act="speak" data-v="' + esc(text) + '" title="朗读（英式发音）" aria-label="朗读">🔊</button>';
  }

  function flashHTML() {
    if (!ui.flash) return flashStartHTML();
    var f = ui.flash;
    if (!f.item) {
      var msg = f.total === 0
        ? (f.mode === 'review' ? '当前筛选范围内没有到期的复习词' : '当前筛选范围内没有未学新词')
        : (f.mode === 'review' ? '今日复习完成' : '这一组已测完');
      return '<div class="flash"><div class="f-en">' + msg + '</div>' +
        '<div class="f-src">本组 ' + f.total + ' 张 · 认识 ' + f.ok + ' · 模糊 ' + f.mid + ' · 不认识 ' + f.no + '</div>' +
        '<div class="flash-act"><button class="btn" data-act="flash-again">换一组</button>' +
        '<button class="btn ghost" data-act="flash-back">返回词库</button></div></div>';
    }
    var it = f.item;
    var prog = f.queue.length ? Math.min(100, Math.round(f.pos / f.queue.length * 100)) : 0;
    return '<div class="card ex-bar">' +
      '<div class="vocab-bar" style="margin:0">' +
        '<span class="small muted">' + (f.mode === 'review' ? '今日复习' : '背新词') + ' · 第 ' + (f.pos + 1) + ' / ' + f.queue.length + ' 张 · 认识 ' + f.ok + ' · 模糊 ' + f.mid + ' · 不认识 ' + f.no + '</span>' +
        '<span style="flex:1"></span>' +
        '<label class="chk" title="出现新卡时自动朗读英文"><input type="checkbox" id="spkOn" ' + (state.settings && state.settings.speak !== false ? 'checked' : '') + '> 自动发音</label>' +
        '<button class="btn ghost sm" data-act="flash-again">换一组</button>' +
        '<button class="btn ghost sm" data-act="flash-back">返回</button></div></div>' +
      '<div class="flash">' +
        '<div class="flash-prog"><i style="width:' + prog + '%"></i></div>' +
        '<div class="f-en" lang="en-GB">' + esc(it.en) + (posTag(it) ? ' ' + posTag(it) : '') + ' ' + sayBtn(it.en) + '</div>' +
        (f.revealed ? '<div class="f-zh">' + esc(it.zh) + '</div><div class="f-src">' + esc(it.src || '') + '</div>' +
          '<div class="flash-det"><button class="btn ghost sm" data-act="vdetail" data-v="' + esc(it.id) + '">看解析 · 音标 / 构词 / 形近 / 例句</button></div>' : '') +
        '<div class="flash-act">' +
          (f.revealed
            ? '<button class="btn danger" data-act="flash-no">不认识</button>' +
              '<button class="btn ghost" data-act="flash-mid">模糊</button>' +
              '<button class="btn" data-act="flash-ok">认识</button>'
            : '<button class="btn" data-act="flash-show">看释义</button>') +
        '</div>' +
        '<div class="flash-hint">快捷键：空格 / Enter 看释义，揭示后 1 不认识 · 2 模糊 · 3 认识' + (f.combo >= 3 ? ' ｜ 连对 ' + f.combo + ' 个' : '') + '</div>' +
      '</div>';
  }

  function startFlash(mode) {
    stopSpeak();
    var pool = filteredVocab();
    var queue;
    if (mode === 'review') {
      queue = pool.filter(isReviewDue)
        .sort(function (a, b) { return state.vocab[a.id].due - state.vocab[b.id].due; })
        .slice(0, 40);
    } else {
      var left = Math.max(0, newQuota(vocabCounts()) - (ensureDaily().newDone || 0));
      var size = left > 0 ? Math.min(20, left) : 10; // 按今日剩余配额出题；配额用完后再练每组 10 张算加练
      queue = shuffle(pool.filter(function (it) { return !state.vocab[it.id]; })).slice(0, size);
    }
    ui.flash = { mode: mode, queue: queue, pos: 0, ok: 0, mid: 0, no: 0, combo: 0, revealed: false, total: queue.length, item: queue[0] || null, counted: {}, requeued: {} };
    renderVocabBody();
    if (ui.flash.item) autoSpeak(ui.flash.item.en);
  }
  function nextFlash() {
    var f = ui.flash;
    f.pos++;
    f.revealed = false;
    f.item = f.queue[f.pos] || null;
    renderVocabBody();
    if (f.item) autoSpeak(f.item.en);
  }
  function flashOk() {
    var f = ui.flash;
    if (!f || !f.item) return;
    var it = f.item;
    markAnswer(it, 'ok');
    countOnce(f, it, f.mode === 'review' ? 'review' : 'new');
    f.ok++;
    f.combo = (f.combo || 0) + 1;
    beep('ok');
    save();
    updateVocabStats();
    nextFlash();
  }
  function flashNo() {
    var f = ui.flash;
    if (!f || !f.item) return;
    var it = f.item;
    markAnswer(it, 'no');
    countOnce(f, it, f.mode === 'review' ? 'review' : 'new');
    f.no++;
    f.combo = 0;
    f.queue.push(it); // 放回本组末尾再考一次
    beep('no');
    save();
    syncWrongChip();
    updateVocabStats();
    nextFlash();
  }
  function flashMid() {
    var f = ui.flash;
    if (!f || !f.item) return;
    var it = f.item;
    markAnswer(it, 'mid');
    countOnce(f, it, f.mode === 'review' ? 'review' : 'new');
    f.mid++;
    f.combo = 0;
    if (!f.requeued[it.id]) { f.requeued[it.id] = 1; f.queue.push(it); } // 只排回一次，避免无限循环
    beep('mid');
    save();
    updateVocabStats();
    nextFlash();
  }

  /* ---------------- 选择题测验（四选一：看英文选中文） ---------------- */
  function quizOptions(it) {
    var correct = it.zh;
    var pool = D.vocab.filter(function (x) { return x.id !== it.id && x.zh && x.zh !== correct; });
    var myPos = it.pos || (it.cat === 'core' ? it.kind : '');
    var same = pool.filter(function (x) { return (x.pos || (x.cat === 'core' ? x.kind : '')) === myPos; });
    var opts = [correct];
    var guard = 0;
    while (opts.length < 4 && guard < 300) {
      guard++;
      var src = (same.length >= 3 && guard % 3 !== 0) ? same : pool;
      var o = src[Math.floor(Math.random() * src.length)].zh;
      if (opts.indexOf(o) < 0) opts.push(o);
    }
    return shuffle(opts);
  }
  function quizStart() {
    var pool = filteredVocab();
    var un = pool.filter(function (it) { return !isMastered(it); });
    var cand = shuffle(un.length >= 4 ? un : pool.slice()).slice(0, 20);
    ui.quiz = { queue: cand, pos: 0, ok: 0, no: 0, combo: 0, best: 0, picked: -1, options: [], total: cand.length, item: cand[0] || null, wrong: [], counted: {}, timer: null };
    if (ui.quiz.item) ui.quiz.options = quizOptions(ui.quiz.item);
  }
  function quizHTML() {
    var q = ui.quiz;
    if (!q || q.total === 0) {
      return '<div class="card" style="max-width:640px;margin:0 auto"><div class="empty"><b>当前筛选范围内没有可测的词</b>换一个分类，或清除搜索 / 筛选后再试<div style="margin-top:10px"><button class="btn ghost sm" data-act="vclear">清除筛选</button></div></div></div>';
    }
    if (!q.item) {
      var acc = (q.ok + q.no) ? Math.round(q.ok / (q.ok + q.no) * 100) : 0;
      var wl = q.wrong.length
        ? '<div class="q-wrong"><div class="small muted" style="margin-bottom:6px">答错的 ' + q.wrong.length + ' 个已进错词本：</div>' +
          q.wrong.map(function (w) { return '<button class="q-wrong-row qwr" data-act="vdetail" data-v="' + esc(w.id) + '" title="查看学习解析"><b>' + esc(w.en) + '</b><span>' + esc(w.zh) + '</span><i>解析 ›</i></button>'; }).join('') + '</div>'
        : '<div class="small muted" style="margin-top:8px">全部答对，没有错词。</div>';
      return '<div class="card" style="max-width:640px;margin:0 auto;text-align:center">' +
        '<div class="f-en" style="font-size:24px">本组完成</div>' +
        '<div class="q-score">答对 ' + q.ok + ' / ' + (q.ok + q.no) + ' · 正确率 <b>' + acc + '%</b> · 最高连对 <b>' + q.best + '</b></div>' +
        wl +
        '<div class="flash-act"><button class="btn" data-act="quiz-start">再来一组</button>' +
        '<button class="btn ghost" data-act="quiz-close">返回词库</button></div></div>';
    }
    var it = q.item;
    var prog = Math.round(q.pos / q.total * 100);
    var opts = q.options.map(function (o, i) {
      var cls = 'qopt';
      if (q.picked >= 0) {
        if (o === it.zh) cls += ' ok';
        else if (i === q.picked) cls += ' bad';
        else cls += ' dim';
      }
      return '<button class="' + cls + '" data-act="quiz-pick" data-v="' + i + '"' + (q.picked >= 0 ? ' disabled' : '') + '>' +
        '<span class="k">' + (i + 1) + '</span><span class="t">' + esc(o) + '</span></button>';
    }).join('');
    return '<div class="card ex-bar">' +
      '<div class="vocab-bar" style="margin:0">' +
        '<span class="small muted">选择题 · 第 ' + (q.pos + 1) + ' / ' + q.total + ' 题 · 对 ' + q.ok + ' · 错 ' + q.no + (q.combo >= 2 ? ' · 连对 ' + q.combo : '') + '</span>' +
        '<span style="flex:1"></span><button class="btn ghost sm" data-act="quiz-start">重新开始</button>' +
        '<button class="btn ghost sm" data-act="quiz-close">返回</button></div></div>' +
      '<div class="card q-card">' +
        '<div class="flash-prog"><i style="width:' + prog + '%"></i></div>' +
        '<div class="q-word" lang="en-GB">' + esc(it.en) + (posTag(it) ? ' ' + posTag(it) : '') + ' ' + sayBtn(it.en) + '</div>' +
        '<div class="small muted center">选出正确的中文释义</div>' +
        '<div class="q-opts">' + opts + '</div>' +
        (q.picked >= 0 ? '<div class="q-det"><button class="btn ghost sm" data-act="vdetail" data-v="' + esc(it.id) + '">看解析 · 音标 / 构词 / 形近 / 例句</button> ' +
          '<button class="btn sm" data-act="quiz-next">下一题 →</button></div>' : '') +
        '<div class="flash-hint">快捷键：1–4 选择；作答后先看对错 / 解析，再按 Enter / 空格或点「下一题」继续</div>' +
      '</div>';
  }
  function quizPick(idx) {
    var q = ui.quiz;
    if (!q || !q.item || q.picked >= 0) return;
    var it = q.item;
    var wasNew = !state.vocab[it.id];
    var good = q.options[idx] === it.zh;
    q.picked = idx;
    if (good) { q.ok++; q.combo++; if (q.combo > q.best) q.best = q.combo; }
    else { q.no++; q.combo = 0; q.wrong.push(it); }
    markAnswer(it, good ? 'ok' : 'no');
    countOnce(q, it, wasNew ? 'new' : 'review');
    beep(good ? 'ok' : 'no');
    save();
    syncWrongChip();
    updateVocabStats();
    renderVocabBody();
  }
  function quizNext() {
    var q = ui.quiz;
    if (!q) return;
    clearTimeout(q.timer);
    q.picked = -1;
    q.pos++;
    if (q.pos >= q.queue.length) { q.item = null; renderVocabBody(); return; }
    q.item = q.queue[q.pos];
    q.options = quizOptions(q.item);
    renderVocabBody();
  }
  function syncWrongChip() {
    var el = document.querySelector('[data-act="vcat"][data-v="wrong"]');
    if (el) el.textContent = '错词本 ' + wrongCount();
  }

  /* ---------------- 拼写测试（看中文写英文） ---------------- */
  function spellable(it) {
    return /^[A-Za-z][A-Za-z'\-]{2,}$/.test(it.en);
  }
  function spellStart() {
    var pool = filteredVocab().filter(spellable);
    var un = pool.filter(function (it) { return !isMastered(it); });
    var cand = shuffle(un.length ? un : pool).slice(0, 20);
    ui.spell = { queue: cand, pos: 0, ok: 0, no: 0, combo: 0, best: 0, total: cand.length, item: cand[0] || null, checked: false, correct: false, typed: '', wrong: [], counted: {} };
  }
  function spellHint(en) {
    return en.split('').map(function (c, i) {
      if (c === '-' || c === "'") return c;
      if (i === 0) return c.toUpperCase();
      return '_';
    }).join(' ');
  }
  function normSpell(s) {
    return String(s || '').trim().toLowerCase().replace(/\u2019/g, "'").replace(/\s+/g, ' ');
  }
  function spellHTML() {
    var sp = ui.spell;
    if (!sp || sp.total === 0) {
      return '<div class="card" style="max-width:640px;margin:0 auto"><div class="empty"><b>当前筛选范围内没有可拼写的单词</b>拼写只考单个英文单词（不含短语和缩写），换一个分类试试<div style="margin-top:10px"><button class="btn ghost sm" data-act="vclear">清除筛选</button></div></div></div>';
    }
    if (!sp.item) {
      var acc = (sp.ok + sp.no) ? Math.round(sp.ok / (sp.ok + sp.no) * 100) : 0;
      var wl = sp.wrong.length
        ? '<div class="q-wrong"><div class="small muted" style="margin-bottom:6px">拼错的 ' + sp.wrong.length + ' 个已进错词本：</div>' +
          sp.wrong.map(function (w) { return '<button class="q-wrong-row qwr" data-act="vdetail" data-v="' + esc(w.id) + '" title="查看学习解析"><b>' + esc(w.en) + '</b><span>' + esc(w.zh) + '</span><i>解析 ›</i></button>'; }).join('') + '</div>'
        : '<div class="small muted" style="margin-top:8px">全部拼对，没有错词。</div>';
      return '<div class="card" style="max-width:640px;margin:0 auto;text-align:center">' +
        '<div class="f-en" style="font-size:24px">拼写完成</div>' +
        '<div class="q-score">拼对 ' + sp.ok + ' / ' + (sp.ok + sp.no) + ' · 正确率 <b>' + acc + '%</b> · 最高连对 <b>' + sp.best + '</b></div>' +
        wl +
        '<div class="flash-act"><button class="btn" data-act="spell-start">再来一组</button>' +
        '<button class="btn ghost" data-act="spell-close">返回词库</button></div></div>';
    }
    var it = sp.item;
    var prog = Math.round(sp.pos / sp.total * 100);
    var zh = esc(it.zh);
    return '<div class="card ex-bar">' +
      '<div class="vocab-bar" style="margin:0">' +
        '<span class="small muted">拼写 · 第 ' + (sp.pos + 1) + ' / ' + sp.total + ' 题 · 对 ' + sp.ok + ' · 错 ' + sp.no + (sp.combo >= 2 ? ' · 连对 ' + sp.combo : '') + '</span>' +
        '<span style="flex:1"></span><button class="btn ghost sm" data-act="spell-start">重新开始</button>' +
        '<button class="btn ghost sm" data-act="spell-close">返回</button></div></div>' +
      '<div class="card q-card">' +
        '<div class="flash-prog"><i style="width:' + prog + '%"></i></div>' +
        '<div class="q-zh">' + zh + (posTag(it) ? ' ' + posTag(it) : '') + '</div>' +
        '<div class="spell-hint mono">' + esc(spellHint(it.en)) + ' <span class="small muted" style="font-family:inherit">共 ' + it.en.length + ' 个字符</span></div>' +
        '<div class="spell-row">' +
          '<input type="text" id="spellInput" class="spell-input' + (sp.checked ? (sp.correct ? ' ok' : ' bad') : '') + '" value="' + esc(sp.checked ? sp.typed : '') + '"' + (sp.checked ? ' readonly' : '') +
            ' placeholder="输入英文单词，回车提交" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">' +
          (!sp.checked
            ? '<button class="btn" data-act="spell-check">提交</button>'
            : '<button class="btn" data-act="spell-next">下一题</button>') +
        '</div>' +
        (sp.checked
          ? '<div class="spell-res ' + (sp.correct ? 'ok' : 'bad') + '">' +
              (sp.correct ? '✓ 拼写正确' : '✗ 正确拼写：<b>' + esc(it.en) + '</b>' + (sp.typed ? '（你写的是 ' + esc(sp.typed) + '）' : '')) +
              ' ' + sayBtn(it.en) + '</div>' +
              '<div class="q-det"><button class="btn ghost sm" data-act="vdetail" data-v="' + esc(it.id) + '">看解析 · 音标 / 构词 / 形近 / 例句</button></div>'
          : '<div class="flash-hint">提示：首字母已给出，下划线是空位；回车提交，Enter 再按一次下一题</div>') +
      '</div>';
  }
  function spellCheck() {
    var sp = ui.spell;
    if (!sp || !sp.item || sp.checked) return;
    var it = sp.item;
    var wasNew = !state.vocab[it.id];
    var inp = $('spellInput');
    var val = inp ? inp.value : '';
    if (!String(val).trim()) { toast('先输入拼写，再提交'); if (inp) inp.focus(); return; }
    var good = normSpell(val) === normSpell(it.en);
    sp.typed = val;
    sp.checked = true;
    sp.correct = good;
    if (good) { sp.ok++; sp.combo++; if (sp.combo > sp.best) sp.best = sp.combo; markAnswer(it, 'ok'); }
    else { sp.no++; sp.combo = 0; sp.wrong.push(it); markAnswer(it, 'no'); }
    countOnce(sp, it, wasNew ? 'new' : 'review');
    beep(good ? 'ok' : 'no');
    save();
    syncWrongChip();
    updateVocabStats();
    renderVocabBody();
    // 不自动跳下一题：先看清拼写结果、可以点「看解析」，再按 Enter / 空格或点「下一题」
    var b = document.querySelector('[data-act="spell-next"]');
    if (b) b.focus();
  }
  function spellNext() {
    var sp = ui.spell;
    if (!sp) return;
    clearTimeout(sp.timer);
    sp.pos++;
    sp.checked = false;
    sp.typed = '';
    sp.correct = false;
    if (sp.pos >= sp.queue.length) { sp.item = null; renderVocabBody(); return; }
    sp.item = sp.queue[sp.pos];
    renderVocabBody();
    var i = $('spellInput');
    if (i) i.focus();
  }

  views.writing = function () {
    var subs = [['tpl', '模板'], ['bank', '句型库'], ['model', '范文'], ['drill', '计时练习']];
    var head = '<div class="card">' +
      '<h2 class="sec">写作工坊 · 45 分钟 2 篇</h2>' +
      '<p class="lead">Part 1 内部信息 40–50 词（约 12 分钟）；Part 2 信函 / 报告 / 建议书 120–140 词（约 30 分钟），分量约为 Part 1 的两倍。评分四维：Content / Communicative Achievement / Organisation / Language，各 0–5 分。范文均为本站自编示例。</p>' +
      '<div class="paper-tabs subnav" style="margin-bottom:0">' +
      subs.map(function (s) { return '<button class="chip ' + (ui.wsub === s[0] ? 'on' : '') + '" data-act="wsub" data-v="' + s[0] + '">' + s[1] + '</button>'; }).join('') +
      '</div></div>';
    var body = '';

    if (ui.wsub === 'tpl') {
      body = '<div class="grid g2" style="margin-top:12px">' + D.writing.templates.map(function (t) {
        return '<div class="tpl"><h3 class="sub">' + esc(t.name) + '</h3>' +
          '<div class="tiny muted" style="margin-bottom:4px">' + esc(t.use) + '</div>' +
          '<pre>' + esc(t.format) + '</pre>' +
          '<div class="small muted">' + esc(t.note) + '</div></div>';
      }).join('') + '</div>';
    } else if (ui.wsub === 'bank') {
      body = '<div style="margin-top:12px">' + D.writing.banks.map(function (b, bi) {
        return '<details class="acc"' + (bi < 2 ? ' open' : '') + '><summary>' + esc(b.name) +
          ' <span class="pill gray">' + b.items.length + '</span></summary><div class="sb">' +
          b.items.map(function (it) {
            return '<div class="row" lang="en-GB"><div>' + esc(it[0]) + '</div><div class="muted">' + esc(it[1]) + '</div>' + sayBtn(it[0], 'sm') +
              '<button class="copy" data-act="copy" data-v="' + esc(it[0]) + '" title="复制英文">⧉</button></div>';
          }).join('') + '</div></details>';
      }).join('') + '</div>';
    } else if (ui.wsub === 'model') {
      body = D.writing.models.map(function (m, mi) {
        return '<div class="card model" style="margin-top:12px"><div class="part-head">' +
          '<span class="part-no">Part ' + m.part + '</span><span class="part-title">' + esc(m.kind) + '</span>' +
          '<span class="pill gray">自编示例</span>' +
          '<span class="part-q">' + m.words + ' 词 <span class="pill ' + (m.inRange ? 'ok' : 'warn') + '">' + (m.inRange ? '符合字数' : '字数超出') + '</span></span></div>' +
          '<div class="small muted" style="margin-top:6px"><b>题目：</b>' + esc(m.task) + '</div>' +
          '<pre lang="en-GB" id="wmodel-' + mi + '" data-sp-click="1">' + segHTML(m.answer) + '</pre>' +
          '<div style="margin:-2px 0 10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap"><button class="btn ghost sm" data-act="speak-el" data-v="wmodel-' + mi + '" data-txt="' + esc(m.answer) + '">🔊 朗读范文</button>' +
            '<span class="small muted">朗读时逐句高亮，点任意一句从该句读；再点按钮停止</span></div>' +
          '<ul style="margin:0;padding-left:18px;font-size:13.5px">' + m.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul></div>';
      }).join('');
    } else {
      body = writingDrill();
    }
    return head + body;
  };

  function curPrompt() {
    return D.writing.prompts.filter(function (x) { return x.id === ui.wpick; })[0] || D.writing.prompts[0];
  }
  function timerTotal() {
    if (ui.wfull) return 45 * 60;
    return (curPrompt().part === 1 ? 12 : 30) * 60;
  }
  function resetTimer() {
    stopTimer();
    timer.total = timerTotal();
    timer.left = timer.total;
    timer.deadline = 0;
  }
  function timerStartLabel() {
    if (timer.id) return '运行中';
    if (timer.left > 0 && timer.left < timer.total) return '继续';
    return '开始 ' + Math.round(timer.total / 60) + ' 分钟';
  }

  function writingDrill() {
    var p = curPrompt();
    var rec = state.writing[p.id] || { text: '', done: false, checks: {} };
    if (!timer.id && timer.total !== timerTotal()) resetTimer();
    var t = timer.left;
    var mm = Math.floor(t / 60), ss = t % 60;
    var n = wc(rec.text);
    var inRange = n >= p.min && n <= p.max;

    return '<div class="card" style="margin-top:12px">' +
      '<div class="paper-tabs dense">' + D.writing.prompts.map(function (x, xi) {
        var dn = state.writing[x.id] && state.writing[x.id].done;
        return '<button class="chip ' + (x.id === ui.wpick ? 'on' : '') + '" data-act="wpick" data-v="' + x.id + '">' + (xi + 1) + '. Part ' + x.part + ' ' + x.kind + (dn ? ' ✓' : '') + '</button>';
      }).join('') + '</div>' +
      '<div class="grid g2 drill-grid">' +
        '<div>' +
          '<h3 class="sub">Part ' + p.part + ' · ' + esc(p.kind) + ' · ' + p.min + '–' + p.max + ' 词' + (p.part === 1 ? ' · 约 12 分钟' : ' · 约 30 分钟') + '</h3>' +
          '<div class="callout">' + esc(p.scene) + '</div>' +
          '<div style="margin-top:6px;display:flex;align-items:center;gap:6px">' + sayBtn(p.scene + ' ' + p.points.join('; ') + '.', 'sm') + '<span class="small muted">朗读题目与要点</span></div>' +
          '<ul class="task-points">' + p.points.map(function (pt, i) {
            var ck = rec.checks && rec.checks[i];
            return '<li><label class="chk"><input type="checkbox" data-act="wcheck" data-v="' + i + '" ' + (ck ? 'checked' : '') + '> ' + esc(pt) + '</label></li>';
          }).join('') + '</ul>' +
          '<p class="tiny muted" style="margin-top:10px">要点全部写到才拿满 Content；写完对照「模板」和「句型库」自查语气与格式。</p>' +
        '</div>' +
        '<div>' +
          '<div class="vocab-bar" style="margin-bottom:8px">' +
            '<span class="timer ' + (t <= timerLowLine() ? 'low' : '') + '" id="wTimer">' + pad(mm) + ':' + pad(ss) + '</span>' +
            '<button class="btn sm" data-act="t-start"' + (timer.id ? ' disabled' : '') + '>' + timerStartLabel() + '</button>' +
            '<button class="btn ghost sm" data-act="t-pause">暂停</button>' +
            '<button class="btn ghost sm" data-act="t-reset">重置</button>' +
          '</div>' +
          '<div class="vocab-bar" style="margin-bottom:8px">' +
            '<button class="chip ' + (!ui.wfull ? 'on' : '') + '" data-act="tmode" data-v="prompt">按本 Part 计时（' + (p.part === 1 ? 12 : 30) + ' 分钟）</button>' +
            '<button class="chip ' + (ui.wfull ? 'on' : '') + '" data-act="tmode" data-v="full">两篇连做 45 分钟</button>' +
            '<span class="small muted">官方建议：Part 1 约 12 分钟，Part 2 约 30 分钟，留 3 分钟检查</span>' +
          '</div>' +
          '<textarea id="wdraft" lang="en-GB" spellcheck="true" placeholder="在这里写你的答案…">' + esc(rec.text || '') + '</textarea>' +
          '<div class="small muted" style="margin-top:4px">浏览器拼写检查：拼错的英文会标红，右键看建议（若没有红线，检查 Edge / 浏览器设置里的拼写检查开关；不是语法评分）。</div>' +
          '<div class="wc"><span>词数：<b id="wCount" class="' + (inRange ? 'ok' : 'bad') + '">' + n + '</b> / 要求 ' + p.min + '–' + p.max + '</span>' +
            '<span id="wRange" class="' + (inRange ? 'ok' : 'bad') + '">' + (inRange ? '字数在要求区间内' : (n < p.min ? '还差 ' + (p.min - n) + ' 词' : '超出 ' + (n - p.max) + ' 词')) + '</span>' +
            '<span style="flex:1"></span>' +
            '<button class="btn ghost sm" data-act="w-clear">清空</button>' +
            '<button class="btn sm" data-act="w-done">' + (rec.done ? '已完成 ✓' : '标记完成') + '</button></div>' +
        '</div>' +
      '</div></div>';
  }
  function timerLowLine() { return Math.max(30, Math.round(timer.total * 0.1)); }

  views.speaking = function () {
    var subs = [['p1', 'Part 1 问答'], ['p2', 'Part 2 话题卡'], ['p3', 'Part 3 讨论'], ['rub', '评分标准']];
    var head = '<div class="card">' +
      '<h2 class="sec">口语工坊 · 14 分钟 3 部分</h2>' +
      '<p class="lead">两名考生 + 两位考官；四个评分维度各 0–5 分：语法与词汇、话语组织、发音、互动交流。评分看整场，不单独看某一部分。</p>' +
      '<div class="paper-tabs subnav" style="margin-bottom:0">' + subs.map(function (s) {
        return '<button class="chip ' + (ui.ssub === s[0] ? 'on' : '') + '" data-act="ssub" data-v="' + s[0] + '">' + s[1] + '</button>';
      }).join('') + '</div></div>';
    var body = '';

    if (ui.ssub === 'p1') {
      body = '<div class="card" style="margin-top:12px"><h3 class="sub">Part 1 · 约 3 分钟 · 个人情况 + 商务话题</h3>' +
        '<p class="small muted">回答长度：观点 + 1 个理由或例子（两三句）。先在心里默想约 15 秒（不必出声）：我的观点是什么、配哪个理由或例子，再点开对照参考回答，换成自己的情况。</p>' +
        D.speaking.part1.map(function (qa, qi) {
          return '<details class="acc"><summary><span class="qidx">Q' + (qi + 1) + '</span><span class="acc-t">' + esc(qa[0]) + '</span>' + sayBtn(qa[0], 'sm') + '</summary><div class="qa" style="padding:10px 14px"><div class="a" lang="en-GB">' + esc(qa[1]) + ' ' + sayBtn(qa[1], 'sm') + '</div></div></details>';
        }).join('') + '</div>';
    } else if (ui.ssub === 'p2') {
      var f = D.speaking.part2frame;
      var smp = D.speaking.part2sample;
      body = '<div class="card" style="margin-top:12px">' +
        '<h3 class="sub">Part 2 · 整场约 6 分钟 · 每人 1 分钟准备 + 1 分钟陈述</h3>' +
        '<p class="small muted">三选一「What is important when...?」，每个话题给两个提示点；两名考生各说一轮，说完搭档提问。准备时只写关键词，不写完整句子。</p>' +
        '<div class="grid g2">' +
          '<div class="tpl"><b>四步框架</b>' + f.map(function (x) {
            return '<div class="frame-step"><div class="k">' + esc(x[0]) + '</div><div>' + esc(x[1]) + '</div></div>';
          }).join('') + '</div>' +
          '<div class="tpl"><b>自编示例 · ' + esc(smp.topic) + '</b>' +
            '<div class="small muted">提示点：' + smp.points.map(esc).join(' / ') + '</div>' +
            '<div style="margin-top:6px;font-size:13.5px" lang="en-GB">' + esc(smp.answer) + '</div>' +
            '<ul style="margin:8px 0 0;padding-left:18px;font-size:13px">' + smp.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul></div>' +
        '</div>' +
        '<div class="p2-bar">' +
          '<h3 class="sub">' + D.speaking.part2.length + ' 个话题卡</h3>' +
          '<span class="timer' + (spTimer.left <= spTimer.total * 0.2 ? ' low' : '') + '" id="spTimer">' + pad(Math.floor(spTimer.left / 60)) + ':' + pad(spTimer.left % 60) + '</span>' +
          '<button class="btn sm" data-act="sp-start">' + esc(spStartLabel()) + '</button>' +
          '<button class="btn ghost sm" data-act="sp-reset">重置</button>' +
          '<button class="btn ghost sm" data-act="sp-draw">🎲 随机抽一张</button>' +
          '<span class="p2-tip">在卡片下方只写 3–5 个关键词（不出声也能练）；1 分钟到再点开「思路点拨」对照；练完打勾</span>' +
        '</div>' +
        '<div class="grid g3">' + D.speaking.part2.map(function (t, i) {
          var dn = !!state.speaking['t' + i];
          var hint = (t[2] && t[2].length) ? t[2] : [];
          var prep = (state.prep && state.prep['t' + i]) || '';
          var pwc = wc(prep);
          var qt = 'What is important when ' + t[0].charAt(0).toLowerCase() + t[0].slice(1) + '?';
          return '<div class="topic-card ' + (dn ? 'done' : '') + (ui.prepHi === i ? ' hi' : '') + '" data-tc="' + i + '">' +
            '<div class="t" lang="en-GB"><span class="topic-no">' + (i + 1) + '</span>' + esc(qt) + ' ' + sayBtn(qt + ' ' + t[1].join('. ') + '.', 'sm') + '</div>' +
            '<ul class="b">' + t[1].map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' +
            (hint.length ? '<details class="thint"><summary>思路点拨（先自己想，再展开）</summary><ul>' + hint.map(function (h) { return '<li>' + esc(h) + '</li>'; }).join('') + '</ul></details>' : '') +
            '<div class="prepline"><input type="text" data-prep="' + i + '" value="' + esc(prep) + '" placeholder="关键词：只写 3–5 个词" maxlength="80">' +
              '<span class="prepwc' + (pwc > 5 ? ' over' : '') + '" data-prepwc="' + i + '">' + pwc + '/5</span></div>' +
            '<div class="f"><label class="chk"><input type="checkbox" data-act="sp-done" data-v="' + i + '" ' + (dn ? 'checked' : '') + '> 已练</label></div>' +
            '</div>';
        }).join('') + '</div></div>';
    } else if (ui.ssub === 'p3') {
      body = '<div class="card" style="margin-top:12px"><h3 class="sub">Part 3 · 约 5 分钟 · 双人讨论并做决定</h3>' +
        '<p class="small muted">两个人要讨论到结论，不能各说各的，也不能一个人讲完。下面每个情景都给出两个必须决定的问题；点开「示范对话」看 10 轮讨论怎么开、怎么接、怎么收（A / B 两人，逐句有喇叭可听）。</p>' +
        D.speaking.part3.map(function (s, si) {
          var demo = s.demo || [];
          var demoAll = demo.map(function (l) { return l[1]; }).join(' ');
          return '<div class="tpl" style="margin-bottom:10px"><b>' + esc(s.title) + '</b>' +
            '<div style="font-size:13.5px;margin:4px 0" lang="en-GB">' + esc(s.situation) + ' ' + sayBtn(s.situation, 'sm') + '</div>' +
            '<div class="small muted">要决定：</div><ul style="margin:4px 0 0;padding-left:18px;font-size:13.5px">' +
            s.decide.map(function (d) { return '<li>' + esc(d) + '</li>'; }).join('') + '</ul>' +
            (demo.length ? '<details class="p3demo"><summary>示范对话 · ' + demo.length + ' 轮（A / B 两人）</summary>' +
              '<div style="margin:8px 0"><button class="btn ghost sm" data-act="speak" data-v="' + esc(demoAll) + '">🔊 朗读整段</button>' +
              '<span class="small muted" style="margin-left:6px">也可以逐句点句尾的喇叭</span></div>' +
              '<div class="demo" lang="en-GB">' + demo.map(function (ln) {
                return '<div class="dline"><b>' + esc(ln[0]) + '</b><span>' + esc(ln[1]) + '</span>' + sayBtn(ln[1], 'sm') + '</div>';
              }).join('') + '</div>' +
              (s.moves && s.moves.length ? '<div class="small muted" style="margin-top:8px">三个互动动作：</div><ul class="moves">' +
                s.moves.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ul>' : '') +
              '</details>' : '') +
            '</div>';
        }).join('') +
        '<h3 class="sub" style="margin-top:16px">互动用语</h3>' +
        D.speaking.part3frame.map(function (x) {
          return '<div class="frame-step"><div class="k">' + esc(x[0]) + '</div><div>' + esc(x[1]) + '</div></div>';
        }).join('') + '</div>';
    } else {
      body = rubSpeakHTML();
    }
    return head + body;
  };

  /* 口语自评：按「题目」分别存（p2:12 / p3:3），看得到做过的题与各维均分，不再一份覆盖全局 */
  function rubKeyOf() {
    var k = ui.rbsel || 'p2:0';
    var parts = String(k).split(':');
    var idx = parseInt(parts[1], 10);
    var list = parts[0] === 'p3' ? D.speaking.part3 : D.speaking.part2;
    if (!list || !(idx >= 0 && idx < list.length)) return 'p2:0';
    return parts[0] + ':' + idx;
  }
  function rubItemOf(k) {
    var parts = k.split(':'), idx = parseInt(parts[1], 10);
    if (parts[0] === 'p3') {
      var p = D.speaking.part3[idx];
      return p ? { label: 'Part 3 · 情景 ' + (idx + 1) + '：' + p.title, sub: p.situation } : null;
    }
    var t = D.speaking.part2[idx];
    if (!t) return null;
    return { label: 'Part 2 · 话题卡 ' + (idx + 1) + '：' + t[0], sub: t[1].join(' / ') };
  }
  function rubSpeakHTML() {
    var key = rubKeyOf();
    var it = rubItemOf(key);
    var cur = (state.rubricBy && state.rubricBy[key]) || {};
    var opts = [];
    D.speaking.part2.forEach(function (t, i) {
      opts.push('<option value="p2:' + i + '"' + (key === 'p2:' + i ? ' selected' : '') + '>Part 2 · 话题卡 ' + (i + 1) + '：' + esc(t[0]) + '</option>');
    });
    D.speaking.part3.forEach(function (p, i) {
      opts.push('<option value="p3:' + i + '"' + (key === 'p3:' + i ? ' selected' : '') + '>Part 3 · 情景 ' + (i + 1) + '：' + esc(p.title) + '</option>');
    });
    var done = 0, sumAll = [0, 0, 0, 0], cntAll = 0;
    for (var k in (state.rubricBy || {})) {
      var r = state.rubricBy[k];
      if (!r || typeof r !== 'object') continue;
      var has = false;
      for (var ci0 = 0; ci0 < 4; ci0++) if (r[ci0] != null) { sumAll[ci0] += r[ci0]; has = true; }
      if (has) { done++; cntAll++; }
    }
    var html = '<div class="card" style="margin-top:12px"><h3 class="sub">四个评分维度 · 按题自评（0–5 分）</h3>' +
      '<p class="small muted">官方每个维度按 0–5 分打分；这里是自评参考，不是官方成绩。一次只评一道题：先在脑子里把这道题说一遍（不出声也行），再给自己打分；最低的一维作为下次重点。</p>' +
      '<div class="vocab-bar" style="margin:8px 0"><span class="small muted">自评哪道题</span>' +
      '<select data-rbsel="1" style="flex:1;min-width:0">' + opts.join('') + '</select>' +
      '<span class="small muted">已评 ' + done + ' 题</span></div>' +
      (it ? '<div class="callout"><b>' + esc(it.label) + '</b><div class="small muted" style="margin-top:4px" lang="en-GB">' + esc(it.sub) + '</div></div>' : '') +
      D.speaking.rubric.map(function (r, ci) {
        return '<div class="tpl" style="margin-top:10px"><b>' + esc(r[0]) + '</b>' +
          '<div class="small muted">' + esc(r[1]) + '</div>' +
          '<div style="margin-top:8px;display:flex;gap:6px">' + [0, 1, 2, 3, 4, 5].map(function (v) {
            return '<button class="chip ' + (cur[ci] === v ? 'on' : '') + '" data-act="rate" data-v="' + ci + '-' + v + '">' + v + '</button>';
          }).join('') + '</div></div>';
      }).join('');
    var low = -1, lowVal = 99, any = false;
    D.speaking.rubric.forEach(function (r, ci) { if (cur[ci] != null) { any = true; if (cur[ci] < lowVal) { lowVal = cur[ci]; low = ci; } } });
    if (any && low >= 0) {
      var tip = D.speaking.rubric[low][2] || '';
      html += '<div class="note" style="margin-top:12px"><b>这道题最低一维：' + esc(D.speaking.rubric[low][0]) + '（' + lowVal + ' 分）</b>' +
        (tip ? '<div style="margin-top:4px">' + esc(tip) + '</div>' : '') + '</div>';
    } else {
      html += '<div class="small muted" style="margin-top:12px">还没给这道题打分。给四维各点一个 0–5，最低的一维会给出下一步该练什么。</div>';
    }
    if (cntAll) {
      html += '<div class="small muted" style="margin-top:10px">已评 ' + cntAll + ' 题，各维均分：' +
        D.speaking.rubric.map(function (r, ci) { return esc(r[0]) + ' ' + (sumAll[ci] / cntAll).toFixed(1); }).join(' · ') + '</div>';
    }
    var oldN = 0;
    for (var ok in (state.rubric || {})) if (state.rubric[ok] != null) oldN++;
    if (!cntAll && oldN) html += '<div class="small muted" style="margin-top:6px">旧版自评没有绑定题目；从这次起按题目分别记录，旧记录不再沿用。</div>';
    return html + '</div>';
  }

  /* ---------------- 阅读训练（多套模拟，每套 5 个 Part 45 题） ---------------- */
  function readSetIdx() {
    var n = D.reading.sets.length;
    if (ui.rset == null || ui.rset < 0 || ui.rset >= n) ui.rset = 0;
    return ui.rset;
  }
  function readSet() { return D.reading.sets[readSetIdx()]; }
  function readSetById(sid) {
    for (var i = 0; i < D.reading.sets.length; i++) if (D.reading.sets[i].id === sid) return D.reading.sets[i];
    return null;
  }
  function readPartIn(set, key) {
    for (var i = 0; i < set.parts.length; i++) if (set.parts[i].key === key) return set.parts[i];
    return set.parts[0];
  }
  function readPart(key) { return readPartIn(readSet(), key); }
  function readStateIn(sid, key) {
    if (!state.reading || !state.reading.sets) state.reading = { sets: {} };
    if (!state.reading.sets[sid]) state.reading.sets[sid] = { parts: {} };
    var sp = state.reading.sets[sid];
    if (!sp.parts) sp.parts = {};
    if (!sp.parts[key]) sp.parts[key] = { ans: {}, checked: false };
    var ps = sp.parts[key];
    if (!ps.ans) ps.ans = {};
    return ps;
  }
  function readState(key) { return readStateIn(readSet().id, key); }
  function readTotal(part) {
    if (part.type === 'gaps') return Object.keys(part.answers).length;
    return part.items.length;
  }
  function normCorr(v) {
    return String(v == null ? '' : v).toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.。]+$/, '');
  }
  function readItemOk(part, it, ans) {
    var v = ans[it.n];
    if (part.type === 'gaps') return (v || '') === part.answers[String(it.n)];
    if (part.type === 'match') return (v || '') === it.ans;
    if (part.type === 'correct') return normCorr(v) === normCorr(it.ans || 'correct');
    return v != null && String(v) === String(it.a);
  }
  function readCorrect(part, ans) {
    var c = 0;
    if (part.type === 'gaps') {
      Object.keys(part.answers).forEach(function (k) { if ((ans[k] || '') === part.answers[k]) c++; });
      return c;
    }
    part.items.forEach(function (it) { if (readItemOk(part, it, ans)) c++; });
    return c;
  }
  /* 对答案前统计已作答数：有空题时先提示，避免误把空题当错题判分 */
  function readAnswered(part, ans) {
    var c = 0;
    readAllItems(part).forEach(function (it) {
      var v = ans[it.n];
      if (part.type === 'correct') { if (String(v == null ? '' : v).trim() !== '') c++; }
      else if (v != null && String(v) !== '') c++;
    });
    return c;
  }
  /* 统一取阅读一题的「题号、我的答案文字、正确答案文字、解析」：错题本与成绩记录都靠它 */
  function readAllItems(part) {
    if (part.type === 'gaps') return Object.keys(part.answers).map(function (k) { return { n: k }; });
    return part.items;
  }
  function readFindItem(part, n) {
    if (part.type === 'gaps') return { n: String(n) };
    for (var i = 0; i < part.items.length; i++) if (String(part.items[i].n) === String(n)) return part.items[i];
    return null;
  }
  function readMineTxt(part, it, v) {
    if (part.type === 'match' || part.type === 'gaps') return v || '空';
    if (part.type === 'correct') return String(v == null ? '' : v).trim() || '空';
    var L = ['A', 'B', 'C', 'D'];
    return v == null || v === '' ? '空' : (L[v] + '. ' + it.opts[v]);
  }
  function readRightTxt(part, it) {
    if (part.type === 'match') return it.ans;
    if (part.type === 'gaps') return part.answers[String(it.n)];
    if (part.type === 'correct') return it.ans ? it.ans : 'CORRECT';
    var L = ['A', 'B', 'C', 'D'];
    return L[it.a] + '. ' + it.opts[it.a];
  }
  function readWhyTxt(part, it) {
    if (part.type === 'gaps') return part.explain[String(it.n)] || '';
    return it.why || '';
  }
  function readQNo(part, it) { return part.start + parseInt(it.n, 10) - 1; }
  /* 逐句精读：全篇句子（译文 + 考点）与每题详解（定位 / 考点 / 排除） */
  var GUIDE_LABELS = { match: ['线索', '考点', '排除'], gaps: ['线索', '考点', '排除'], mcq: ['定位', '考点', '排除'], cloze: ['线索', '考点', '排除'], correct: ['结构', '考点', '提醒'] };
  function readGuideHTML(part) {
    var g = part.guide;
    if (!g || !g.sents || !g.sents.length) return '';
    var out = '<div class="guide" id="rGuide">' +
      '<div class="guide-top"><h3 class="sub">逐句精读 · 全篇 ' + g.sents.length + ' 句</h3>' +
      '<span class="small muted">' + ((part.type === 'gaps' || part.type === 'cloze') ? '句子按正确答案还原为完整句；' : '') + '每句给译文与考点（词汇 / 搭配 / 句法 / 逻辑 / 同义替换）</span>' +
      '<button class="btn ghost sm" data-act="rguide" aria-expanded="true" title="收起全篇逐句精读">收起逐句精读</button></div>';
    var lastKey = '';
    for (var i = 0; i < g.sents.length; i++) {
      var s = g.sents[i], seg = '';
      if (s.seg && s.seg !== lastKey) { seg = '<div class="gseg">Text ' + esc(s.seg) + '</div>'; lastKey = s.seg; }
      else if (s.p && ('p' + s.p) !== lastKey) { seg = '<div class="gseg">第 ' + s.p + ' 段</div>'; lastKey = 'p' + s.p; }
      out += '<div class="gsent"><span class="gnum">' + (i + 1) + '</span><div class="gmain">' + seg +
        '<div class="gen" lang="en-GB" data-gloss="1">' + esc(s.en) + '</div>' +
        '<div class="gzh">' + esc(s.zh) + '</div>' +
        '<div class="gpt"><span class="glab">考点</span>' + esc(s.pt) + '</div>' +
        '</div></div>';
    }
    return out + '</div>';
  }
  function readQDetailHTML(part, n) {
    var g = part.guide;
    if (!g || !g.q) return '';
    var v = g.q[String(n)];
    if (!v) return '';
    var lab = GUIDE_LABELS[part.type] || ['定位', '考点', '排除'];
    return '<div class="qdet">' +
      '<div class="qd"><span class="glab">' + lab[0] + '</span>' + esc(v.loc || '') + '</div>' +
      '<div class="qd"><span class="glab">' + lab[1] + '</span>' + esc(v.pt || '') + '</div>' +
      '<div class="qd"><span class="glab warn">' + lab[2] + '</span>' + esc(v.trap || '') + '</div></div>';
  }

  /* 对答案后把结果面板带到视野上方（吸顶导航约 40px，留出余量），不再跳回页首 */
  function scrollToRes(id) {
    var el = document.getElementById(id);
    if (!el) return;
    var y = el.getBoundingClientRect().top + (window.pageYOffset || document.documentElement.scrollTop || 0) - 64;
    window.scrollTo(0, Math.max(0, y));
  }

  /* ---------------- 错题本 + 成绩记录（阅读 / 听力共用） ---------------- */
  function fmtWhen(ts) {
    var d = new Date(ts || 0);
    function p2(x) { return (x < 10 ? '0' : '') + x; }
    return p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
  }
  function recordWrong(kind, setKey, partKey, n, ok, myAns) {
    if (!state.wrong || !state.wrong[kind]) state.wrong = normWrong(state.wrong);
    var wb = state.wrong[kind], k = setKey + '|' + partKey + '|' + n;
    if (ok) { if (wb[k]) delete wb[k]; }
    else wb[k] = { ans: myAns == null ? '' : String(myAns), ts: Date.now() };
  }
  function recordScore(kind, setKey, partKey, score, total) {
    if (!state.scores || !state.scores[kind]) state.scores = normScores(state.scores);
    var arr = state.scores[kind];
    arr.push({ ts: Date.now(), set: setKey, part: partKey, score: score, total: total });
    if (arr.length > 120) arr.shift();
  }
  function readScoreLabel(sid, pk) {
    var st = readSetById(sid);
    if (!st) return sid + ' ' + pk;
    var p = readPartIn(st, pk);
    return st.title.replace('阅读模拟 · ', '') + ' ' + p.label + ' ' + p.name;
  }
  function scoreSummaryHTML(kind) {
    var arr = state.scores[kind] || [];
    if (!arr.length) return '<div class="small muted">还没有成绩记录。每点一次「对答案」，这里会按时间记下得分和正确率，方便看自己有没有进步。</div>';
    function avg(list) { if (!list.length) return null; var s = 0; list.forEach(function (x) { s += x.score / x.total; }); return Math.round(s / list.length * 100); }
    var all = avg(arr), l5 = avg(arr.slice(-5)), p5 = avg(arr.slice(-10, -5));
    var trend;
    if (p5 != null) {
      var d = l5 - p5;
      trend = '最近 5 次平均正确率 ' + l5 + '%，比此前 5 次' + (d > 0 ? '提高 ' + d + ' 个百分点' : (d < 0 ? '下降 ' + (-d) + ' 个百分点' : '持平')) + '。';
    } else trend = '累计平均正确率 ' + all + '%（共 ' + arr.length + ' 次），再做几次就能看出走势。';
    var rows = arr.slice(-12).reverse();
    return '<div class="small" style="margin-bottom:6px">' + esc(trend) + '</div>' +
      '<table class="tbl small"><thead><tr><th>时间</th><th>套 · 部分</th><th>得分</th><th>正确率</th></tr></thead><tbody>' + rows.map(function (x) {
        var lbl = kind === 'reading' ? readScoreLabel(x.set, x.part) : listenScoreLabel(x.set, x.part);
        var p = Math.round(x.score / x.total * 100);
        return '<tr><td class="nowrap">' + esc(fmtWhen(x.ts)) + '</td><td>' + esc(lbl) + '</td><td class="nowrap"><b>' + x.score + ' / ' + x.total + '</b></td><td class="nowrap ' + (p >= 80 ? 'ok' : (p >= 60 ? '' : 'bad')) + '">' + p + '%</td></tr>';
      }).join('') + '</tbody></table>' +
      '<div class="tiny muted" style="margin-top:4px">只列最近 12 次；记录保存在本机浏览器里（进度键 becVantage.v1）。</div>';
  }
  function wrongBoxHTML(kind) {
    var wb = state.wrong[kind] || {};
    // 按 套 → Part → 题号 的自然顺序排（字符串排序会把第 10 题排到第 2 题前面）
    function padNums(s) { return String(s).replace(/\d+/g, function (d) { return ('0000' + d).slice(-4); }); }
    var keys = Object.keys(wb).sort(function (a, b) {
      var ka = padNums(a), kb = padNums(b);
      return ka < kb ? -1 : (ka > kb ? 1 : 0);
    });
    if (!keys.length) return '<div class="small muted">还没有错题。对答案后做错的题会自动记在这里，并附上依据；重做并答对后自动移出。</div>';
    var rows = keys.map(function (k) {
      var seg = k.split('|'), sid = seg[0], pk = seg[1], n = seg[2];
      var set = kind === 'reading' ? readSetById(sid) : listenSetById(sid);
      if (!set) return '';
      var part = kind === 'reading' ? readPartIn(set, pk) : listenPartIn(set, pk);
      if (!part) return '';
      var it = kind === 'reading' ? readFindItem(part, n) : lFindItem(part, n);
      if (!it) return '';
      var mine = kind === 'reading' ? readMineTxt(part, it, wb[k].ans) : lMineTxt(part, it, wb[k].ans);
      var right = kind === 'reading' ? readRightTxt(part, it) : lRightTxt(part, it);
      var why = kind === 'reading' ? readWhyTxt(part, it) : (it.why || '');
      var qno = kind === 'reading' ? readQNo(part, it) : it.n;
      var lbl = set.title.replace('阅读模拟 · ', '') + ' · ' + part.label + ' · 第 ' + qno + ' 题';
      return '<details class="wr"><summary><b>' + esc(lbl) + '</b>　你答 <span class="wr-bad">' + esc(mine) + '</span> → 正确答案 <span class="wr-ok">' + esc(right) + '</span></summary>' +
        '<div class="small muted">' + esc(why) + '</div></details>';
    }).join('');
    return rows;
  }
  function bookCardsHTML(kind) {
    var n = Object.keys((state.wrong && state.wrong[kind]) || {}).length;
    var sc = (state.scores && state.scores[kind]) || [];
    var scMeta = sc.length ? '已记 ' + sc.length + ' 次 · 下方看最近 12 次' : '还没有记录';
    return '<div class="card">' +
      '<details class="acc book-acc" open><summary><span class="acc-t">成绩记录</span>' +
        '<span class="small muted" style="font-weight:400">' + scMeta + '</span>' +
        '<span class="small muted book-fold" style="margin-left:auto">点击收起 / 展开</span></summary>' +
        '<div class="sb">' + scoreSummaryHTML(kind) + '</div></details>' +
      '<details class="acc book-acc" open><summary><span class="acc-t">错题本</span>' +
        '<span class="small muted" style="font-weight:400">共 ' + n + ' 题</span>' +
        '<span class="small muted book-fold" style="margin-left:auto">点击收起 / 展开</span></summary>' +
        '<div class="sb">' + wrongBoxHTML(kind) +
        (n ? '<div style="margin-top:10px"><button class="btn ghost sm" data-act="wrong-clear" data-v="' + kind + '">清空' + (kind === 'reading' ? '阅读' : '听力') + '错题本</button></div>' : '') +
        '</div></details>' +
    '</div>';
  }
  function rResultHTML(part, st, ans) {
    if (!st.checked) return '';
    var total = readTotal(part), score = readCorrect(part, ans);
    var inner = '';
    if (part.type === 'gaps') {
      inner = Object.keys(part.answers).map(function (k) {
        var ok = (ans[k] || '') === part.answers[k];
        return '<div class="ex"><b>(' + (part.start + parseInt(k, 10) - 1) + ') ' + esc(part.answers[k]) + '</b> ' +
          (ok ? '<span class="pill ok">正确</span>' : '<span class="pill bad">你选了 ' + esc(ans[k] || '空') + '</span>') +
          (part.guide && part.guide.q && part.guide.q[String(k)] ? readQDetailHTML(part, k) : '<div style="margin-top:4px">' + esc(part.explain[k]) + '</div>') + '</div>';
      }).join('');
    } else {
      inner = part.items.map(function (it) {
        var ok = readItemOk(part, it, ans), right = '', mine = '';
        if (part.type === 'match') { right = it.ans; mine = ans[it.n] || '空'; }
        else if (part.type === 'correct') { right = it.ans ? it.ans : 'CORRECT'; mine = String(ans[it.n] == null ? '' : ans[it.n]).trim() || '空'; }
        else { var L = ['A', 'B', 'C', 'D']; right = L[it.a] + '. ' + it.opts[it.a]; mine = ans[it.n] == null ? '空' : (L[ans[it.n]] + '. ' + it.opts[ans[it.n]]); }
        return '<div class="ex"><b>' + (part.start + it.n - 1) + '</b> ' +
          (ok ? '<span class="pill ok">正确</span>' : '<span class="pill bad">你选了 ' + esc(mine) + '</span>') +
          (ok ? '' : ' <span class="small muted">正确答案：' + esc(right) + '</span>') +
          (part.guide && part.guide.q && part.guide.q[String(it.n)] ? readQDetailHTML(part, it.n) : '<div style="margin-top:4px">' + esc(it.why) + '</div>') + '</div>';
      }).join('');
    }
    var open = ui.rres !== false;
    var labs = (GUIDE_LABELS[part.type] || ['定位', '考点', '排除']).join(' / ');
    return '<div class="note res" id="rRes" style="margin-top:12px">' +
      '<div class="res-head"><b>得分：' + score + ' / ' + total + '</b> · 正确率 ' + Math.round(score / total * 100) + '%' +
      '<span class="small muted res-sub">每题详解：' + labs + '</span>' +
      '<button class="btn ghost sm res-tgl" data-act="r-res-toggle" aria-expanded="' + (open ? 'true' : 'false') + '" aria-controls="rExplain">' + (open ? '收起解析' : '展开解析') + '</button></div>' +
      '<div class="explain' + (open ? '' : ' hide') + '" id="rExplain">' + inner + '</div></div>';
  }
  function glossHTML(list, title) {
    if (!list || !list.length) return '';
    return '<div class="note" style="margin-top:8px"><b>' + esc(title) + '</b>' +
      ' <span class="small muted">超出本站词库的进阶词，不要求拼写；先结合上下文猜义，再看释义。</span>' +
      '<div style="margin-top:6px"><table class="tbl small"><tbody>' + list.map(function (g) {
        return '<tr><td style="width:190px"><b lang="en-GB">' + esc(g.w) + '</b></td><td>' + esc(g.zh) + '</td></tr>';
      }).join('') + '</tbody></table></div></div>';
  }
  function rHeadHTML(set, part) {
    var setChips = D.reading.sets.map(function (s, si) {
      var sp = (state.reading.sets[s.id] && state.reading.sets[s.id].parts) || {};
      var dn = 0;
      s.parts.forEach(function (p) { if (sp[p.key] && sp[p.key].checked) dn++; });
      return '<button class="chip ' + (si === readSetIdx() ? 'on' : '') + '" data-act="rset" data-v="' + si + '">' +
        esc(s.title) + (dn === s.parts.length ? ' ✓' : (dn ? ' · 已完成 ' + dn + '/5' : '')) + '</button>';
    }).join('');
    var partChips = set.parts.map(function (p) {
      var ps = readStateIn(set.id, p.key);
      var tot = readTotal(p);
      var sc = ps.checked ? readCorrect(p, ps.ans) : 0;
      return '<button class="chip ' + (p.key === part.key ? 'on' : '') + '" data-act="rpart" data-v="' + p.key + '">' +
        esc(p.label + ' ' + p.name) + (ps.checked ? ' · ' + sc + '/' + tot : '') + '</button>';
    }).join('');
    return '<div class="vocab-bar chips-row set-row" style="margin-bottom:6px">' + setChips + '</div><div class="vocab-bar chips-row" style="margin-bottom:8px">' + partChips +
      ((set.glossary && set.glossary.length) ? '<button class="chip ' + (ui.rgloss ? 'on' : '') + '" data-act="rgloss">' + (ui.rgloss ? '收起本套进阶词' : '本套进阶词（' + set.glossary.length + '）') + '</button>' : '') +
      '</div>' + ((ui.rgloss && set.glossary) ? glossHTML(set.glossary, '本套进阶词（超纲）') : '');
  }
  views.reading = function () {
    var set = readSet();
    var parts = set.parts;
    var part = readPart(ui.rpart || parts[0].key);
    ui.rpart = part.key;
    var st = readState(part.key), ans = st.ans;
    var total = readTotal(part), score = st.checked ? readCorrect(part, ans) : 0;
    var dis = st.checked ? ' disabled' : '';
    var body = '';
    if (part.type === 'match') {
      body = '<div class="grid g2">' + part.texts.map(function (t) {
        return '<div class="tpl"><b>' + esc(t.id) + '</b><div lang="en-GB" data-gloss="1" style="margin-top:4px">' + esc(t.body) + '</div></div>';
      }).join('') + '</div>' +
      '<div style="margin-top:12px">' + part.items.map(function (it) {
        var val = ans[it.n] || '';
        var cls = st.checked ? (val === it.ans ? 'ok' : 'bad') : '';
        var opts = '<option value="">(' + (part.start + it.n - 1) + ') 选 A–D</option>' + part.texts.map(function (t) {
          return '<option value="' + t.id + '"' + (val === t.id ? ' selected' : '') + '>' + t.id + '</option>';
        }).join('');
        return '<div class="small" style="margin:6px 0;display:flex;gap:8px;align-items:center"><b style="min-width:26px">' + (part.start + it.n - 1) + '.</b><span style="flex:1">' + esc(it.text) + '</span>' +
          '<select data-rk="' + part.key + ':' + it.n + '" class="' + cls + '"' + dis + '>' + opts + '</select></div>';
      }).join('') + '</div>';
    } else if (part.type === 'gaps') {
      var speech = [];
      var paras = part.paragraphs.map(function (para) {
        var sp = '';
        var html = para.map(function (tok) {
          if (typeof tok === 'string') { sp += tok; return esc(tok); }
          var g = String(tok.gap), val = ans[g] || '';
          var cls = st.checked ? (val === part.answers[g] ? 'ok' : 'bad') : '';
          sp += ' (' + (part.start + parseInt(g, 10) - 1) + ') ';
          var opts = '<option value="">(' + (part.start + parseInt(g, 10) - 1) + ') 选一句</option>' + part.options.map(function (o) {
            return '<option value="' + o[0] + '"' + (val === o[0] ? ' selected' : '') + '>' + o[0] + '</option>';
          }).join('');
          return '<span class="gap"><select data-rk="' + part.key + ':' + g + '" class="' + cls + '"' + dis + '>' + opts + '</select></span>';
        }).join('');
        speech.push(sp.replace(/\s+/g, ' ').trim());
        return '<p>' + html + '</p>';
      }).join('');
      body = '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">' +
        '<button class="btn ghost sm" data-act="speak" data-v="' + esc(part.title + '. ' + speech.join(' ')) + '">🔊 朗读短文</button>' +
        '<span class="small muted">空位读作题号；长文自动按句分段</span></div>' +
        '<div class="passage" lang="en-GB" data-gloss="1">' + paras + '</div>' +
        '<div style="margin-top:10px"><table class="tbl" lang="en-GB">' + part.options.map(function (o) {
          return '<tr><td class="nowrap" style="width:28px"><b>' + esc(o[0]) + '</b></td><td>' + esc(o[1]) + '</td></tr>';
        }).join('') + '</table></div>';
    } else if (part.type === 'mcq') {
      body = '<div class="passage" lang="en-GB" data-gloss="1">' + part.body.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') + '</div>' +
        '<div style="margin-top:8px"><button class="btn ghost sm" data-act="speak" data-v="' + esc(part.title + '. ' + part.body.join(' ')) + '">🔊 朗读短文</button></div>' +
        '<div style="margin-top:10px">' + part.items.map(function (it) {
          var sel = ans[it.n] != null ? String(ans[it.n]) : '';
          var L = ['A', 'B', 'C', 'D'];
          return '<div style="margin:12px 0"><div class="small" style="margin-bottom:4px"><b>' + (part.start + it.n - 1) + '.</b> ' + esc(it.q) + '</div>' +
            it.opts.map(function (o, oi) {
              var cls = 'btn ghost sm rpick';
              if (st.checked) { if (oi === it.a) cls += ' on'; else if (String(oi) === sel) cls += ' danger'; }
              else if (String(oi) === sel) cls += ' on';
              return '<button class="' + cls + '" style="display:block;text-align:left;margin:4px 0;width:100%;white-space:normal" data-act="rpick" data-k="' + part.key + '" data-n="' + it.n + '" data-v="' + oi + '"' + (st.checked ? ' disabled' : '') + '>' + L[oi] + '. ' + esc(o) + '</button>';
            }).join('') + '</div>';
        }).join('') + '</div>';
    } else if (part.type === 'cloze') {
      var paras2 = part.body.map(function (para) {
        return '<p>' + para.map(function (tok) {
          if (typeof tok === 'string') return esc(tok);
          var it = null;
          for (var q = 0; q < part.items.length; q++) if (part.items[q].n === tok.gap) { it = part.items[q]; break; }
          if (!it) return '';
          var val = ans[it.n] != null ? String(ans[it.n]) : '';
          var cls = st.checked ? (val === String(it.a) ? 'ok' : 'bad') : '';
          var opts = '<option value="">(' + (part.start + it.n - 1) + ')</option>' + it.opts.map(function (o, oi) {
            return '<option value="' + oi + '"' + (val === String(oi) ? ' selected' : '') + '>' + ['A', 'B', 'C', 'D'][oi] + '. ' + esc(o) + '</option>';
          }).join('');
          return '<span class="gap"><select data-rk="' + part.key + ':' + it.n + '" class="' + cls + '"' + dis + '>' + opts + '</select></span>';
        }).join('') + '</p>';
      }).join('');
      body = '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">' +
        '<button class="btn ghost sm" data-act="speak" data-v="' + esc(part.title + '. ' + part.body.map(function (p) { return p.filter(function (t) { return typeof t === 'string'; }).join(' '); }).join(' ')) + '">🔊 朗读短文</button>' +
        '<span class="small muted">每个空的下拉框里就是 A–D 四个选项</span></div>' +
        '<div class="passage" lang="en-GB" data-gloss="1">' + paras2 + '</div>';
    } else if (part.type === 'correct') {
      body = '<div class="passage" lang="en-GB" data-gloss="1">' + part.items.map(function (it) {
        var val = ans[it.n] != null ? ans[it.n] : '';
        var cls = st.checked ? (readItemOk(part, it, ans) ? 'ok' : 'bad') : '';
        return '<div style="margin:8px 0;display:flex;gap:8px;align-items:baseline"><b style="min-width:28px">' + (part.start + it.n - 1) + '.</b>' +
          '<span style="flex:1">' + esc(it.text) + '</span>' +
          '<input type="text" data-rk="' + part.key + ':' + it.n + '" class="' + cls + '" value="' + esc(val) + '" placeholder="多余词 / CORRECT" style="width:132px;flex:none"' + (st.checked ? ' disabled' : '') + '></div>';
      }).join('') + '</div>';
    }

    return '' +
      '<div class="card">' +
        '<h2 class="sec">阅读训练 · ' + esc(set.title.replace('阅读模拟 · ', '')) + ' · ' + esc(part.label + ' ' + part.name) + '</h2>' +
        rHeadHTML(set, part) +
        '<p class="lead" style="margin-top:8px;margin-bottom:6px">' + esc(set.desc) + '</p>' +
        '<p class="lead" style="margin-bottom:10px">' + esc(part.instr) + ' 建议用时约 ' + part.minutes + ' 分钟；本套五个部分共 45 题，做完一个部分就可以对答案。</p>' +
        '<div class="vocab-bar" style="margin:2px 0 6px">' +
          '<span class="timer' + (examTimers.rd.left <= etLowLine('rd') ? ' low' : '') + '" id="rdTimer">' + fmtMS(examTimers.rd.left) + '</span>' +
          '<button class="btn sm" data-act="etimer" data-v="rd-start">' + etLabel('rd') + '</button>' +
          '<button class="btn ghost sm" data-act="etimer" data-v="rd-reset">重置</button>' +
          '<span class="small muted">整卷 60 分钟：五个部分一起计时，按考试节奏做</span>' +
        '</div>' +
        '<details class="fold-help" style="margin-bottom:6px"><summary>使用说明：自编练习声明 · 划词查词 · 进阶词</summary>' +
          '<div class="small muted" style="margin-top:6px">说明：本页短文、人物、公司与数据均为本站自编的练习示例，按公开题型仿写，不对应任何真实机构、真实人物或真实统计。</div>' +
          '<div class="small muted" style="margin-top:4px">划词查词：选中或双击短文里的英文词，可看本机词库释义、听发音、加入错词本（不联网；未收录会提示）。每套另附 5 个贴合主题的进阶词（超纲，不要求拼写），可在上方「本套进阶词」查看。</div>' +
        '</details>' +
        (part.title ? '<div class="callout">' + esc(part.title) + '</div>' : '') +
        '<div style="margin-top:12px">' + body + '</div>' +
        '<div class="vocab-bar" id="rActions" style="margin:14px 0 0">' +
          (st.checked
            ? '<button class="btn ghost" data-act="r-reset">重做本部分</button><span class="small muted">本部分得分 ' + score + ' / ' + total + '；下方解析可点「收起解析」折叠，重做会清空本部分作答（需再点一次确认）</span>'
            : '<button class="btn" data-act="r-check">对答案</button><span class="small muted">先自己做完，再对答案；还有空题时会先提示。答错会给出依据，并记进错题本。</span>') +
          (part.guide ? '<button class="btn ghost sm" data-act="rguide" aria-expanded="' + (ui.rguide ? 'true' : 'false') + '"' + (ui.rguide ? ' title="收起全篇逐句精读"' : '') + '>' + (ui.rguide ? '收起逐句精读' : '📖 逐句精读（全篇 ' + part.guide.sents.length + ' 句）') + '</button>' : '') +
        '</div>' + rResultHTML(part, st, ans) +
        (ui.rguide && part.guide ? readGuideHTML(part) : '') +
      '</div>' +
      bookCardsHTML('reading') +
      '<div class="card">' +
        '<h2 class="sec">' + esc(D.reading.proofreadTips.title) + '</h2>' +
        '<p class="lead">' + esc(D.reading.proofreadTips.note) + '</p>' +
        '<div class="grid g2">' + D.reading.proofreadTips.items.map(function (it) {
          return '<div class="tpl"><b>' + esc(it[0]) + '</b><div class="small muted">' + esc(it[1]) + '</div></div>';
        }).join('') + '</div>' +
        '<h3 class="sub" style="margin-top:16px">通用提醒</h3>' +
        '<ul style="margin:0;padding-left:18px;font-size:13.5px">' + D.reading.tips.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>' +
      '</div>';
  };

  /* ---------------- 听力模拟（自编文本 + 浏览器语音合成播放） ---------------- */
  function listenSet() {
    var sets = D.listening.sets;
    if (ui.lset == null || ui.lset < 0 || ui.lset >= sets.length) ui.lset = 0;
    return sets[ui.lset];
  }
  function listenState(sid) {
    if (!state.listening || !state.listening.sets) state.listening = { sets: {} };
    if (!state.listening.sets[sid]) state.listening.sets[sid] = { done: 0, parts: {} };
    var st = state.listening.sets[sid];
    if (!st.parts) st.parts = {};
    return st;
  }
  function listenPartState(sid, pk) {
    var st = listenState(sid);
    if (!st.parts[pk]) st.parts[pk] = { ans: {}, checked: false };
    var ps = st.parts[pk];
    if (!ps.ans) ps.ans = {};
    return ps;
  }
  function listenSetById(sid) {
    for (var i = 0; i < D.listening.sets.length; i++) if (D.listening.sets[i].id === sid) return D.listening.sets[i];
    return null;
  }
  function listenPartIn(set, pk) {
    for (var i = 0; i < set.parts.length; i++) if (set.parts[i].key === pk) return set.parts[i];
    return set.parts[0];
  }
  function lFindItem(part, n) {
    var arr = lAllItems(part);
    for (var i = 0; i < arr.length; i++) if (String(arr[i].n) === String(n)) return arr[i];
    return null;
  }
  function lMineTxt(part, it, v) {
    var s = v == null ? '' : String(v);
    if (part.type === 'fill') return s.trim() || '空';
    if (part.type === 'match') return s ? (s + '. ' + (it.optTxt[s] || '')) : '空';
    return s === '' ? '空' : (['A', 'B', 'C', 'D'][s] + '. ' + it.opts[s]);
  }
  function lRightTxt(part, it) {
    if (part.type === 'fill') return it.ans[0];
    if (part.type === 'match') return it.ans + '. ' + it.ansTxt;
    return ['A', 'B', 'C', 'D'][it.a] + '. ' + it.opts[it.a];
  }
  function listenScoreLabel(sid, pk) {
    var st = listenSetById(sid);
    if (!st) return sid + ' ' + pk;
    var p = listenPartIn(st, pk);
    return st.title + ' ' + p.label + ' ' + p.name;
  }
  function lNorm(v) {
    return String(v == null ? '' : v).toLowerCase().trim().replace(/[.,!?;]+$/g, '').replace(/\s+/g, ' ');
  }
  function lAllItems(part) {
    if (part.type === 'match') {
      // Part 2 真考版式：两项任务，每项 5 位说话人 → 10 题，题号接在 Part 1 之后（13–22）
      var out = [], n = 13;
      part.tasks.forEach(function (tk) {
        var optTxt = {};
        tk.options.forEach(function (o) { optTxt[o[0]] = o[1]; });
        part.speakers.forEach(function (sp) {
          var a = tk.answers[sp.id];
          out.push({ n: n++, spk: sp.id, task: tk.label, prompt: tk.prompt, ans: a, ansTxt: optTxt[a] || '', optTxt: optTxt, why: tk.whys[sp.id] });
        });
      });
      return out;
    }
    if (part.type !== 'fill') return part.items;
    var res = [];
    part.recordings.forEach(function (r) { r.items.forEach(function (it) { res.push(it); }); });
    return res;
  }
  function listenTotal(part) { return lAllItems(part).length; }
  function lIsRight(part, it, ans, norm) {
    var v = ans[it.n];
    if (part.type === 'fill') {
      if (v == null || String(v).trim() === '') return false;
      var nv = norm(v);
      for (var i = 0; i < it.ans.length; i++) if (norm(it.ans[i]) === nv) return true;
      return false;
    }
    if (part.type === 'match') return v === it.ans;
    return v != null && String(v) === String(it.a);
  }
  function listenScore(part, ans) {
    var c = 0;
    lAllItems(part).forEach(function (it) { if (lIsRight(part, it, ans, lNorm)) c++; });
    return c;
  }
  function listenAnswered(part, ans) {
    var c = 0;
    lAllItems(part).forEach(function (it) {
      var v = ans[it.n];
      if (part.type === 'fill') { if (String(v == null ? '' : v).trim() !== '') c++; }
      else if (v != null && String(v) !== '') c++;
    });
    return c;
  }
  function lResultHTML(part, st, ans) {
    if (!st.checked) return '';
    var total = listenTotal(part), score = listenScore(part, ans);
    var inner = lAllItems(part).map(function (it) {
      var ok = lIsRight(part, it, ans, lNorm), right = '', mine = '';
      if (part.type === 'fill') { right = it.ans[0]; mine = String(ans[it.n] == null ? '' : ans[it.n]).trim() || '空'; }
      else if (part.type === 'match') {
        right = it.ans + '. ' + it.ansTxt;
        var mv = ans[it.n];
        mine = mv ? (mv + '. ' + (it.optTxt[mv] || '')) : '空';
      }
      else { var L = ['A', 'B', 'C', 'D']; right = L[it.a] + '. ' + it.opts[it.a]; mine = ans[it.n] == null ? '空' : (L[ans[it.n]] + '. ' + it.opts[ans[it.n]]); }
      return '<div class="ex"><b>' + it.n + '</b> ' + (ok ? '<span class="pill ok">正确</span>' :
        '<span class="pill bad">你选了 ' + esc(mine) + '</span> <span class="small muted">正确答案：' + esc(right) + '</span>') +
        '<div style="margin-top:4px">' + esc(it.why) + '</div></div>';
    }).join('');
    var open = ui.lres !== false;
    return '<div class="note res" id="lRes" style="margin-top:12px">' +
      '<div class="res-head"><b>得分：' + score + ' / ' + total + '</b> · 正确率 ' + Math.round(score / total * 100) + '%' +
      '<span class="small muted res-sub">每题解析：答案依据与出处</span>' +
      '<button class="btn ghost sm res-tgl" data-act="l-res-toggle" aria-expanded="' + (open ? 'true' : 'false') + '" aria-controls="lExplain">' + (open ? '收起解析' : '展开解析') + '</button></div>' +
      '<div class="explain' + (open ? '' : ' hide') + '" id="lExplain">' + inner + '</div></div>';
  }
  function listenScriptHTML(part) {
    var out = '';
    function block(title, lines, prefix) {
      return '<div class="ls-block" style="margin:8px 0"><b>' + esc(title) + '</b><div lang="en-GB" class="ls-body" style="margin-top:2px">' + lines.map(function (ln, li) {
        return '<span class="ls-line" data-lid="' + esc(prefix + '-' + li) + '"><span class="small muted ls-spk">' + esc(ln[0]) + '：</span>' +
          '<span class="ls-tx" data-sp-click="1">' + segHTML(ln[1]) + '</span></span>';
      }).join(' ') + '</div></div>';
    }
    if (part.type === 'fill') {
      part.recordings.forEach(function (r, ri) { out += block(r.title, r.lines, 'r' + ri); });
    } else if (part.type === 'match') {
      part.speakers.forEach(function (sp) { out += block('说话人 ' + sp.id, sp.lines.map(function (t) { return [sp.id, t]; }), 'sp' + sp.id); });
    } else {
      out = block('对话原文', part.lines, 'd');
    }
    return '<div class="sb small" style="margin-top:10px;line-height:1.7" data-gloss="1">' + out + '</div>';
  }
  views.listening = function () {
    var L = D.listening;
    var set = listenSet();
    var lst = listenState(set.id);
    var part = set.parts[0];
    for (var i = 0; i < set.parts.length; i++) if (set.parts[i].key === ui.lpart) part = set.parts[i];
    ui.lpart = part.key;
    var st = listenPartState(set.id, part.key), ans = st.ans;
    var rate = ui.lrate || 1;
    var sc = st.checked ? listenScore(part, ans) : 0;
    var tot = listenTotal(part);
    var base = ui.lset + '|' + part.key;
    var dis = st.checked ? ' disabled' : '';

    var setChips = D.listening.sets.map(function (s, si) {
      var dn = state.listening.sets[s.id] && state.listening.sets[s.id].done;
      return '<button class="chip ' + (si === ui.lset ? 'on' : '') + '" data-act="l-set" data-v="' + si + '">' + esc(s.title) + (dn ? ' ✓' : '') + '</button>';
    }).join('');
    var partChips = set.parts.map(function (p) {
      var ps = listenPartState(set.id, p.key);
      var t = listenTotal(p), c = ps.checked ? listenScore(p, ps.ans) : 0;
      return '<button class="chip ' + (p.key === part.key ? 'on' : '') + '" data-act="l-part" data-v="' + p.key + '">' + esc(p.label + ' ' + p.name) + ' ' + t + ' 题' + (ps.checked ? ' · ' + c + '/' + t : '') + '</button>';
    }).join('');

    var body = '';
    if (part.type === 'fill') {
      var allLines = [];
      part.recordings.forEach(function (r) { allLines = allLines.concat(r.lines); });
      body += '<div style="margin:6px 0 10px"><button class="btn ghost sm" data-act="l-play" data-k="' + base + '|all" data-lab="▶ 连播三段录音">▶ 连播三段录音</button></div>';
      part.recordings.forEach(function (rec, ri) {
        body += '<div class="tpl" style="margin-bottom:10px">' +
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>' + esc(rec.title) + '</b>' +
          '<button class="btn ghost sm" data-act="l-play" data-k="' + base + '|r' + ri + '" data-lab="▶ 播放' + esc(rec.title.replace(/^录音 \d+ · /, '')) + '">▶ 播放</button></div>' +
          rec.items.map(function (it) {
            var val = ans[it.n] == null ? '' : String(ans[it.n]);
            var cls = st.checked ? (lIsRight(part, it, ans, lNorm) ? 'ok' : 'bad') : '';
            return '<div class="small" style="margin:8px 0;display:flex;gap:6px;align-items:center;flex-wrap:wrap"><b style="min-width:28px">' + it.n + '.</b>' +
              '<span>' + esc(it.before) + '</span>' +
              '<input type="text" data-lk="' + set.id + '|' + part.key + '|' + it.n + '" class="' + cls + '" value="' + esc(val) + '" style="width:150px"' + dis + '>' +
              '<span>' + esc(it.after) + '</span></div>';
          }).join('') + '</div>';
      });
      body += '<div class="small muted">每空不超过两个词；数字可写阿拉伯数字（如 12）或英文单词（twelve），带不带标点都可以。</div>';
    } else if (part.type === 'match') {
      body += '<div style="margin:6px 0 10px"><button class="btn ghost sm" data-act="l-play" data-k="' + base + '|all" data-lab="▶ 连播五位说话人">▶ 连播五位说话人</button></div>';
      body += '<div class="grid g2">' + part.speakers.map(function (sp) {
        return '<div class="tpl"><div style="display:flex;gap:8px;align-items:center"><b>说话人 ' + esc(sp.id) + '</b>' +
          '<button class="btn ghost sm" data-act="l-play" data-k="' + base + '|s' + sp.id + '" data-lab="▶ 播放 ' + esc(sp.id) + '">▶ 播放 ' + esc(sp.id) + '</button></div></div>';
      }).join('') + '</div>';
      var mitems = lAllItems(part), mi = 0;
      body += '<div style="margin-top:12px">' + part.tasks.map(function (tk) {
        var rows = part.speakers.map(function (sp) {
          var it = mitems[mi++], n = it.n, val = ans[n] || '';
          var cls = st.checked ? (val === it.ans ? 'ok' : 'bad') : '';
          var opts = '<option value="">(' + n + ') 选 A–H</option>' + tk.options.map(function (o) {
            return '<option value="' + o[0] + '"' + (val === o[0] ? ' selected' : '') + '>' + o[0] + (val === o[0] ? '. ' + esc(o[1]) : '') + '</option>';
          }).join('');
          return '<div class="small" style="margin:6px 0;display:flex;gap:8px;align-items:center"><b style="min-width:28px">' + n + '.</b>' +
            '<span style="min-width:66px">说话人 ' + esc(sp.id) + '</span>' +
            '<select data-lk="' + set.id + '|' + part.key + '|' + n + '" class="' + cls + '" style="max-width:100%;min-width:0;flex:1"' + dis + '>' + opts + '</select></div>';
        }).join('');
        var tbl = '<table class="tbl small" style="margin:8px 0"><tbody>' + tk.options.map(function (o) {
          return '<tr><td style="width:26px"><b>' + o[0] + '</b></td><td>' + esc(o[1]) + '</td></tr>';
        }).join('') + '</tbody></table>';
        return '<div class="tpl" style="margin-bottom:12px"><div style="display:flex;gap:8px;align-items:baseline;flex-wrap:wrap"><b>' + esc(tk.label) + '</b><span class="small">' + esc(tk.prompt) + '</span></div>' +
          tbl + '<div class="small muted" style="margin:0 0 6px">8 个选项 A–H 中只有 5 个是答案，另外 3 个用不上；每位说话人各选一项。</div>' + rows + '</div>';
      }).join('') + '</div>';
    } else if (part.type === 'mcq') {
      var L4 = ['A', 'B', 'C', 'D'];
      body += '<div style="margin:6px 0 10px"><button class="btn ghost sm" data-act="l-play" data-k="' + base + '|all" data-lab="▶ 播放对话">▶ 播放对话</button></div>';
      body += part.items.map(function (it) {
        var sel = ans[it.n] != null ? String(ans[it.n]) : '';
        return '<div style="margin:12px 0"><div class="small" style="margin-bottom:4px"><b>' + it.n + '.</b> ' + esc(it.q) + '</div>' +
          it.opts.map(function (o, oi) {
            var cls = 'btn ghost sm rpick';
            if (st.checked) { if (oi === it.a) cls += ' on'; else if (String(oi) === sel) cls += ' danger'; }
            else if (String(oi) === sel) cls += ' on';
            return '<button class="' + cls + '" style="display:block;text-align:left;margin:4px 0;width:100%;white-space:normal" data-act="lpick" data-k="' + set.id + '|' + part.key + '" data-n="' + it.n + '" data-v="' + oi + '"' + (st.checked ? ' disabled' : '') + '>' + L4[oi] + '. ' + esc(o) + '</button>';
          }).join('') + '</div>';
      }).join('');
    }

    return '' +
      '<div class="card">' +
        '<h2 class="sec">听力模拟 · 40 分钟 30 题</h2>' +
        '<p class="lead" style="margin-bottom:10px">三部分 30 题：填空 12 · 信息匹配 10 · 长对话选择 8。录音用浏览器语音合成、按角色分配不同音色；每套约 8–9 分钟，可按考试流程反复听练节奏。</p>' +
        '<div class="vocab-bar chips-row set-row" style="margin-bottom:8px">' + setChips + '</div>' +
        '<details class="fold-help"><summary>使用说明：题型与时长 · 自编录音与合成语音 · 共 ' + D.listening.sets.length + ' 套</summary>' +
          '<div class="small muted" style="margin-top:6px">三部分：填空 12 题、信息匹配 10 题（两项任务，每项 5 位说话人配 8 个选项 A–H，其中 3 个用不上）、长对话选择 8 题；正式考试约 30 分钟录音 + 10 分钟转涂答题卡。录音文本为本站自编，用浏览器语音合成播放（每位说话人分配不同音色，播放时下方会显示正在播放谁），每套录音连播约 8–9 分钟，可按考试流程反复听练节奏。每套含 5–6 个超出词库的主题进阶词（超纲，不要求拼写），可点「本套进阶词」查看。</div>' +
          '<div class="small muted" style="margin-top:4px">说明：录音文本、人名、公司与数字均为本站自编的练习示例，按公开题型仿写，不对应任何真实机构、真实人物或真实统计。</div>' +
          '<div class="small muted" style="margin-top:4px">共 ' + D.listening.sets.length + ' 套模拟，每套 30 题（Part 1 填空 12 · Part 2 信息匹配 10 · Part 3 选择 8），可随时切换；做完一套记得勾选「本套已练完」。</div>' +
        '</details>' +
      '</div>' +
      '<div class="card">' +
        '<h2 class="sec">' + esc(set.title) + '</h2>' +
        '<p class="lead">' + esc(set.desc) + '</p>' +
        '<div class="vocab-bar" style="margin-top:8px">' +
          '<span class="timer' + (examTimers.ls.left <= etLowLine('ls') ? ' low' : '') + '" id="lsTimer">' + fmtMS(examTimers.ls.left) + '</span>' +
          '<button class="btn sm" data-act="etimer" data-v="ls-start">' + etLabel('ls') + '</button>' +
          '<button class="btn ghost sm" data-act="etimer" data-v="ls-reset">重置</button>' +
          '<button class="btn ghost sm" data-act="l-play" data-k="' + ui.lset + '|full|all" data-lab="▶ 整套连播（三部分）">▶ 整套连播（三部分）</button>' +
          '<span class="small muted">每套约 8–9 分钟音频（整套连播一次听完）；正式考试约 30 分钟录音（多段播放两遍）+ 10 分钟转涂，可反复播放</span>' +
        '</div>' +
        '<div class="vocab-bar chips-row">' + partChips + '</div>' +
        '<div class="vocab-bar" style="margin-top:2px">' +
          '<span class="small muted">语速</span>' +
          '<div class="seg" role="group" aria-label="播放语速">' +
          [[0.85, '慢 0.85×'], [1, '标准 1×'], [1.15, '快 1.15×']].map(function (r) {
            return '<button class="chip ' + (rate === r[0] ? 'on' : '') + '" data-act="l-rate" data-v="' + r[0] + '">' + r[1] + '</button>';
          }).join('') +
          '</div>' +
          '<span style="flex:1"></span>' +
          ((set.glossary && set.glossary.length) ? '<button class="chip ' + (ui.lgloss ? 'on' : '') + '" data-act="lgloss">' + (ui.lgloss ? '收起进阶词' : '本套进阶词（' + set.glossary.length + '）') + '</button>' : '') +
          '<button class="chip ' + (ui.lshow ? 'on' : '') + '" data-act="l-show">' + (ui.lshow ? '隐藏原文' : '原文对照') + '</button>' +
          '<label class="chk"><input type="checkbox" data-act="l-done" data-v="' + esc(set.id) + '" ' + (lst.done ? 'checked' : '') + '> 本套已练完</label>' +
        '</div>' +
        '<p class="small muted" style="margin:8px 0 0">' + esc(part.instr) + '</p>' +
        '<div id="lNow" class="l-now" aria-live="polite"></div>' +
        ((ui.lgloss && set.glossary) ? glossHTML(set.glossary, '本套进阶词（超纲）') : '') +
        (ui.lshow ? '<div class="small muted" style="margin-top:6px">原文对照：点句子从该句读；双击或选中英文词可查释义（本机词库，不联网）。</div>' + listenScriptHTML(part) : '') +
        '<div style="margin-top:12px">' + body + '</div>' +
        '<div class="vocab-bar" id="lActions" style="margin:14px 0 0">' +
          (st.checked
            ? '<button class="btn ghost" data-act="l-reset">重做本部分</button><span class="small muted">本部分得分 ' + sc + ' / ' + tot + '；下方解析可点「收起解析」折叠，重做会清空本部分作答（需再点一次确认）</span>'
            : '<button class="btn" data-act="l-check">对答案</button><span class="small muted">听完先自己填 / 选，再对答案；还有空题时会先提示。答错会给出出处。</span>') +
        '</div>' + lResultHTML(part, st, ans) +
      '</div>' +
      bookCardsHTML('listening') +
      '<div class="card">' +
        '<h2 class="sec">' + esc(L.method.title) + '</h2>' +
        '<div class="grid g2">' + L.method.steps.map(function (s, i) {
          return '<div class="tpl"><b>' + (i + 1) + ' · ' + esc(s[0]) + '</b><div class="small muted">' + esc(s[1]) + '</div></div>';
        }).join('') + '</div>' +
      '</div>' +
      '<div class="card">' +
        '<h2 class="sec">考场提醒</h2>' +
        '<ul style="margin:0;padding-left:18px;font-size:13.5px">' + L.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>' +
      '</div>' +
      '<div class="card">' +
        '<h2 class="sec">官方资源</h2>' +
        '<table class="tbl">' + L.resources.map(function (r) {
          return '<tr><td><a href="' + esc(r[1]) + '" target="_blank" rel="noopener">' + esc(r[0]) + '</a></td></tr>';
        }).join('') + '</table>' +
      '</div>';
  };

  /* ---------------- progress export / import ---------------- */
  function exportProgress() {
    try {
      persistDraft(); // 草稿还在 300ms 防抖窗口里也一并导出
      var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'bec-vantage-progress-' + todayStr() + '.json';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); URL.revokeObjectURL(url); }, 200);
      ui.ioMsg = '已导出 ' + a.download;
      var m = $('ioMsg');
      if (m) m.textContent = ui.ioMsg;
      toast('已导出进度文件');
    } catch (e) {
      ui.ioMsg = '导出失败：' + e.message;
      var m2 = $('ioMsg');
      if (m2) m2.textContent = ui.ioMsg;
      toast('导出失败：' + e.message);
    }
  }
  function importProgress(file) {
    if (!file) return;
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var obj = JSON.parse(String(fr.result));
        if (!obj || typeof obj !== 'object' || !obj.vocab) throw new Error('不是本工作台导出的进度文件');
        clearTimeout(draftTimer); draftTimer = null;
        stopListen(); stopSpeak();
        state = normalize(obj);
        save();
        ui.flash = null; ui.quiz = null; ui.spell = null;
        ui.ioMsg = '已导入进度：已掌握 ' + stats().mastered + ' 个词，写作完成 ' + stats().writingDone + ' 篇';
        render();
        toast('已导入进度');
      } catch (e) {
        ui.ioMsg = '导入失败：' + e.message;
        var m = $('ioMsg');
        if (m) m.textContent = ui.ioMsg;
        toast('导入失败：' + e.message);
      }
    };
    fr.readAsText(file);
  }

  /* ---------------- render ---------------- */
  function render() {
    ensureDaily();
    clearSpHl();
    document.body.setAttribute('data-tab', ui.tab);
    renderTabs();
    applyTitle();
    app.innerHTML = views[ui.tab]();
    if (ui.tab === 'vocab') renderVocabBody();
    syncNetUI();
    syncListenBtns();
    scrollActiveChips();
    if (ui.tab === 'home') syncVoiceUI();
    syncHash();
    onScroll();
  }

  /* 点句子朗读：只在带 data-sp-click 的英文块（范文句子 / 听力原文行）生效；
     稍等 240ms 再读，双击选词查词或拖选文字时不触发（mousedown / 选区非空即取消）。 */
  var segClickTimer = null;
  function onSegClick(e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('button, a, input, textarea, select, [data-act], .gloss-pop')) return;
    var seg = t.closest('.sp-seg');
    if (!seg) return;
    var host = seg.closest('[data-sp-click]');
    if (!host) return;
    var sel = window.getSelection ? window.getSelection() : null;
    if (sel && !sel.isCollapsed && String(sel).trim()) return;
    var segs = [].slice.call(host.querySelectorAll('.sp-seg'));
    var idx = segs.indexOf(seg);
    if (idx < 0) return;
    clearTimeout(segClickTimer);
    segClickTimer = setTimeout(function () {
      segClickTimer = null;
      var s2 = window.getSelection ? window.getSelection() : null;
      if (s2 && !s2.isCollapsed && String(s2).trim()) return; // 双击 / 拖选查词
      speakSegs(host, idx, null);
    }, 240);
  }

  /* ---------------- events ---------------- */
  function onClick(e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');
    var v = el.getAttribute('data-v');
    if (el.tagName === 'INPUT' && (el.type === 'checkbox')) return; // 由 change 处理

    if (act === 'speak') { e.preventDefault(); speak(v); return; }
    if (act === 'speak-el') {
      var shost = $(v);
      if (shost) {
        var stxt = (el.getAttribute('data-txt') || shost.textContent || '').replace(/\s+/g, ' ').trim();
        speakSegs(shost, 0, stxt);
      }
      return;
    }
    if (act === 'gloss-close') { closeGloss(); return; }
    if (act === 'gloss-add') {
      var git = vocabById(v);
      if (git) {
        state.vocab[git.id] = { lvl: 0, due: Date.now(), w: 1 };
        save();
        if (ui.tab === 'vocab') { renderVocabBody(); updateVocabStats(); }
        if (el.parentNode) el.outerHTML = '<span class="gp-in small muted">✓ 已在错词本</span>';
        toast('已加入错词本（词库答对到掌握后自动移出）');
      }
      return;
    }
    if (act === 'gloss-detail') { closeGloss(); openDetail(v); return; }
    if (act === 'voice-test') { speak('Good morning, everyone. Thank you for attending the meeting. The new marketing plan will be discussed next week.'); return; }
    if (act === 'sound-test') { beep('ok'); return; }

    if (act === 'tab') {
      if (ui.tab === 'writing') persistDraft(); // 离开写作页前先把草稿落盘
      if (ui.vdet) closeDetail();
      ui.tab = v;
      stopListen();
      stopSpeak();
      var tabRset = el.getAttribute('data-rset');
      if (v === 'reading' && tabRset != null) {
        ui.rset = parseInt(tabRset, 10) || 0;
        ui.rpart = el.getAttribute('data-rpart') || 'p1';
        render();
        window.scrollTo(0, 0);
        return;
      }
      var fm = el.getAttribute('data-fmode');
      if (v === 'vocab' && fm) {
        ui.vcat = 'all'; ui.vtopic = ''; ui.vtheme = ''; ui.vq = ''; ui.vonly = false; ui.vlimit = 200;
        ui.vmode = 'card'; ui.flash = null; ui.quiz = null; ui.spell = null;
        render();
        startFlash(fm);
        window.scrollTo(0, 0);
        return;
      }
      render();
      window.scrollTo(0, 0);
      return;
    }
    if (act === 'paper') { if (ui.paper === v) return; ui.paper = v; render(); return; }
    if (act === 'export') { exportProgress(); return; }
    if (act === 'import') { var fi = $('ioFile'); if (fi) fi.click(); return; }
    if (act === 'goto-vocab') { stopSpeak(); ui.tab = 'vocab'; ui.vcat = 'theme'; ui.vtheme = v; ui.vtopic = ''; ui.vmode = 'list'; ui.vq = ''; ui.vonly = false; ui.vlimit = 200; ui.flash = null; ui.quiz = null; ui.spell = null; render(); window.scrollTo(0, 0); return; }
    if (act === 'cap') {
      var capN = normDailyCap(parseInt(v, 10));
      if (dailyCap() === capN) return;
      state.settings = state.settings || {}; state.settings.dailyCap = capN; save(); render(); return;
    }
    if (act === 'etimer') {
      var ev = String(v || '').split('-'), ek = ev[0], eop = ev[1];
      if (!examTimers[ek]) return;
      if (eop === 'reset') { etStop(ek); examTimers[ek].left = examTimers[ek].total; examTimers[ek].deadline = 0; etDom(ek); return; }
      if (examTimers[ek].id) etStop(ek); else etStart(ek);
      etDom(ek);
      return;
    }
    if (act === 'wrong-clear') {
      if (el.getAttribute('data-armed') !== '1') {
        el.setAttribute('data-armed', '1');
        el.textContent = '再点一次清空';
        el.classList.add('danger');
        setTimeout(function () { el.removeAttribute('data-armed'); el.textContent = '清空' + (v === 'reading' ? '阅读' : '听力') + '错题本'; el.classList.remove('danger'); }, 2500);
        return;
      }
      state.wrong[v] = {}; save(); render(); toast('错题本已清空');
      return;
    }

    if (ui.tab === 'vocab') {
      if (act === 'vdetail') { openDetail(v); return; }
      if (act === 'vcat') {
        if (ui.vcat === v) return;
        stopSpeak();
        ui.vcat = v; if (v !== 'topic') ui.vtopic = ''; if (v !== 'theme') ui.vtheme = ''; ui.flash = null; ui.quiz = null; ui.spell = null; ui.vlimit = 200; render(); return;
      }
      if (act === 'vtopic') {
        if (ui.vcat === 'topic' && ui.vtopic === v) return;
        stopSpeak();
        ui.vcat = 'topic'; ui.vtopic = v; ui.flash = null; ui.quiz = null; ui.spell = null; ui.vlimit = 200; render(); return;
      }
      if (act === 'vtheme') {
        if (ui.vcat === 'theme' && ui.vtheme === v) return;
        stopSpeak();
        ui.vcat = 'theme'; ui.vtheme = v; ui.flash = null; ui.quiz = null; ui.spell = null; ui.vlimit = 200; render(); return;
      }
      if (act === 'vmode') {
        if (ui.vmode === v) return;
        stopSpeak();
        ui.vmode = v; ui.flash = null; ui.quiz = null; ui.spell = null; render();
        if (v === 'spell') { var si0 = $('spellInput'); if (si0) try { si0.focus({ preventScroll: true }); } catch (e0) { si0.focus(); } }
        return;
      }
      if (act === 'vmore') { ui.vlimit += 200; renderVocabBody(); return; }
      if (act === 'star') {
        var id = v;
        if (isMastered({ id: id })) delete state.vocab[id]; else state.vocab[id] = { lvl: MASTER_LVL, due: 0 };
        save();
        renderVocabBody();
        updateVocabStats();
        syncWrongChip();
        toast(isMastered({ id: id }) ? '已标为掌握' : '已取消掌握');
        return;
      }
      if (act === 'vclear') { stopSpeak(); ui.vcat = 'all'; ui.vtopic = ''; ui.vtheme = ''; ui.vq = ''; ui.vonly = false; ui.vlimit = 200; ui.flash = null; ui.quiz = null; ui.spell = null; render(); return; }
      if (act === 'flash-start') { startFlash(v); return; }
      if (act === 'flash-back') { stopSpeak(); ui.flash = null; ui.vmode = 'list'; render(); return; }
      if (act === 'flash-again') { if (ui.flash && ui.flash.mode) startFlash(ui.flash.mode); else { stopSpeak(); ui.flash = null; renderVocabBody(); } return; }
      if (act === 'flash-show') { ui.flash.revealed = true; renderVocabBody(); return; }
      if (act === 'flash-ok') { flashOk(); return; }
      if (act === 'flash-mid') { flashMid(); return; }
      if (act === 'flash-no') { flashNo(); return; }
      if (act === 'quiz-start') { quizStart(); renderVocabBody(); return; }
      if (act === 'quiz-pick') { quizPick(parseInt(v, 10)); return; }
      if (act === 'quiz-next') { quizNext(); return; }
      if (act === 'quiz-close') { clearTimeout(ui.quiz && ui.quiz.timer); stopSpeak(); ui.quiz = null; ui.vmode = 'list'; render(); return; }
      if (act === 'spell-start') { spellStart(); renderVocabBody(); var si1 = $('spellInput'); if (si1) try { si1.focus({ preventScroll: true }); } catch (e1) { si1.focus(); } return; }
      if (act === 'spell-check') { spellCheck(); return; }
      if (act === 'spell-next') { spellNext(); return; }
      if (act === 'spell-close') { stopSpeak(); ui.spell = null; ui.vmode = 'list'; render(); return; }
      return;
    }

    if (ui.tab === 'writing') {
      if (act === 'wsub') {
        if (ui.wsub === v) return;
        if (ui.wsub === 'drill') persistDraft();
        stopSpeak();
        ui.wsub = v; render(); return;
      }
      if (act === 'wpick') {
        if (ui.wpick === v) return;
        persistDraft(); stopSpeak(); ui.wpick = v; resetTimer(); render(); return;
      }
      if (act === 'tmode') {
        var wantFull = (v === 'full');
        if (ui.wfull === wantFull) return;
        persistDraft(); ui.wfull = wantFull; resetTimer(); render(); return;
      }
      if (act === 'copy') {
        copyText(v).then(function () { flashBtn(el, '已复制'); toast('已复制到剪贴板'); },
          function () { flashBtn(el, '复制失败'); toast('复制失败，请手动选中复制'); });
        return;
      }
      if (act === 'w-clear') {
        if (el.getAttribute('data-armed') !== '1') {
          el.setAttribute('data-armed', '1');
          el.textContent = '再点一次清空';
          el.classList.add('danger');
          setTimeout(function () { el.removeAttribute('data-armed'); el.textContent = '清空'; el.classList.remove('danger'); }, 2500);
          return;
        }
        clearTimeout(draftTimer); draftTimer = null;
        var rec0 = state.writing[ui.wpick] || {};
        rec0.text = ''; rec0.checks = {}; state.writing[ui.wpick] = rec0; save();
        ui.wsub = 'drill'; render(); toast('草稿已清空');
        return;
      }
      if (act === 'w-done') {
        persistDraft();
        var rec1 = state.writing[ui.wpick] || { text: '', checks: {} };
        rec1.done = true; state.writing[ui.wpick] = rec1; save();
        beep('done');
        toast('已标记完成');
        render(); return;
      }
      if (act === 't-start') { startTimer(); return; }
      if (act === 't-pause') { stopTimer(); updateTimerDom(); var b = app.querySelector('[data-act="t-start"]'); if (b) { b.textContent = timerStartLabel(); b.disabled = false; } return; }
      if (act === 't-reset') { resetTimer(); updateTimerDom(); var b2 = app.querySelector('[data-act="t-start"]'); if (b2) { b2.textContent = timerStartLabel(); b2.disabled = false; } return; }
      return;
    }

    if (ui.tab === 'speaking') {
      if (act === 'ssub') { if (ui.ssub === v) return; stopSpeak(); ui.ssub = v; render(); return; }
      if (act === 'rate') {
        var rateParts = v.split('-');
        var rateCi = rateParts[0], rateVal = parseInt(rateParts[1], 10);
        var rateKey = rubKeyOf();
        if (!state.rubricBy || typeof state.rubricBy !== 'object') state.rubricBy = {};
        var curRub = state.rubricBy[rateKey] || {};
        if (curRub[rateCi] === rateVal) return;
        if (!state.rubricBy[rateKey] || typeof state.rubricBy[rateKey] !== 'object') state.rubricBy[rateKey] = {};
        state.rubricBy[rateKey][rateCi] = rateVal;
        state.rubricBy[rateKey].ts = Date.now();
        state.rubric[rateCi] = rateVal; // 旧字段照写，老版本页面仍能读
        save(); render(); return;
      }
      if (act === 'sp-draw') {
        stopSpeak();
        var dTotal = D.speaking.part2.length;
        var dIdx = Math.floor(Math.random() * dTotal);
        if (dTotal > 1 && dIdx === ui.prepHi) dIdx = (dIdx + 1) % dTotal;
        ui.prepHi = dIdx;
        render();
        var dEl = document.querySelector('.topic-card[data-tc="' + dIdx + '"]');
        if (dEl && dEl.scrollIntoView) { try { dEl.scrollIntoView({ block: 'center' }); } catch (e2) {} }
        toast('抽到第 ' + (dIdx + 1) + ' 张：' + D.speaking.part2[dIdx][0]);
        return;
      }
      if (act === 'sp-start') {
        if (spTimer.id) stopSpTimer(); else startSpTimer();
        updateSpDom();
        return;
      }
      if (act === 'sp-reset') { stopSpTimer(); spTimer.left = spTimer.total; spTimer.deadline = 0; updateSpDom(); return; }
      return;
    }
    if (ui.tab === 'reading') {
      if (act === 'rset') {
        var rsi = parseInt(v, 10) || 0;
        if (rsi === ui.rset) return;
        stopSpeak();
        ui.rset = rsi; ui.rpart = 'p1'; render(); return;
      }
      if (act === 'rpart') {
        if (ui.rpart === v) return;
        stopSpeak();
        ui.rpart = v; render(); return;
      }
      if (act === 'r-res-toggle') {
        ui.rres = !ui.rres;
        var rEx = $('rExplain');
        if (rEx) rEx.classList.toggle('hide', !ui.rres);
        el.textContent = ui.rres ? '收起解析' : '展开解析';
        el.setAttribute('aria-expanded', ui.rres ? 'true' : 'false');
        return;
      }
      if (act === 'rguide') {
        ui.rguide = !ui.rguide;
        var opened = ui.rguide;
        stopSpeak();
        render();
        if (opened) scrollToRes('rGuide');
        else { var ra = $('rActions'); if (ra && ra.scrollIntoView) { try { ra.scrollIntoView({ block: 'center' }); } catch (eRg) { /* ignore */ } } }
        return;
      }
      if (act === 'rgloss') { ui.rgloss = !ui.rgloss; stopSpeak(); render(); return; }
      if (act === 'rpick') {
        var pk = el.getAttribute('data-k'), n = el.getAttribute('data-n');
        var rs = readState(pk);
        if (rs.checked) return;
        rs.ans[n] = String(v); save();
        var box = el.parentNode;
        var bs = box.querySelectorAll('.rpick');
        for (var bi = 0; bi < bs.length; bi++) bs[bi].classList.remove('on');
        el.classList.add('on');
        return;
      }
      if (act === 'r-check') {
        var rsetC = readSet();
        var part = readPart(ui.rpart);
        var rps = readState(part.key);
        var rtot = readTotal(part), rblank = rtot - readAnswered(part, rps.ans);
        if (rblank > 0 && el.getAttribute('data-armed') !== '1') {
          el.setAttribute('data-armed', '1');
          var rOldTxt = el.textContent;
          el.textContent = '还有 ' + rblank + ' 题未答 · 再点一次判分';
          toast('还有 ' + rblank + ' 题未作答：做完再对答案，或再点一次直接判分');
          setTimeout(function () {
            if (el.getAttribute('data-armed') === '1') { el.removeAttribute('data-armed'); el.textContent = rOldTxt; }
          }, 4000);
          return;
        }
        var rscore = readCorrect(part, rps.ans);
        rps.checked = true;
        ui.rres = true;
        readAllItems(part).forEach(function (it) {
          recordWrong('reading', rsetC.id, part.key, it.n, readItemOk(part, it, rps.ans), rps.ans[it.n]);
        });
        recordScore('reading', rsetC.id, part.key, rscore, rtot);
        save();
        stopSpeak();
        beep(rscore === rtot ? 'ok' : (rscore >= Math.ceil(rtot / 2) ? 'mid' : 'no'));
        render(); scrollToRes('rRes'); return;
      }
      if (act === 'r-reset') {
        if (el.getAttribute('data-armed') !== '1') {
          el.setAttribute('data-armed', '1');
          el.textContent = '再点一次确认重做';
          el.classList.add('danger');
          setTimeout(function () {
            if (el.getAttribute('data-armed') === '1') { el.removeAttribute('data-armed'); el.textContent = '重做本部分'; el.classList.remove('danger'); }
          }, 3000);
          return;
        }
        var psR = readStateIn(readSet().id, ui.rpart);
        psR.ans = {}; psR.checked = false;
        ui.rres = true;
        save(); stopSpeak(); render(); scrollToRes('rActions'); return;
      }
      return;
    }
    if (ui.tab === 'route') {
      if (act === 'rqpick') {
        var lk = el.getAttribute('data-k'), qi = parseInt(el.getAttribute('data-i'), 10), oi = parseInt(v, 10);
        var les = null, k;
        for (k = 0; k < D.route.lessons.length; k++) if (D.route.lessons[k].key === lk) { les = D.route.lessons[k]; break; }
        if (!les) return;
        var rq = el.closest('.rq');
        if (!rq || rq.getAttribute('data-done') === '1') return;
        if (!state.routeQuiz || typeof state.routeQuiz !== 'object') state.routeQuiz = {};
        state.routeQuiz[les.key + ':' + qi] = oi;
        save();
        var qq = les.quiz[qi], ok = oi === qq.a;
        var bs = rq.querySelectorAll('.rq-opt');
        for (var b = 0; b < bs.length; b++) {
          bs[b].disabled = true;
          if (b === qq.a) bs[b].classList.add('on');
          else if (b === oi) bs[b].classList.add('danger');
        }
        var why = rq.querySelector('.rq-why');
        if (why) {
          why.style.display = 'block';
          why.innerHTML = (ok ? '<span class="pill ok">正确</span> ' : '<span class="pill bad">不对</span> ') + '正确答案：' + esc(qq.opts[qq.a]) + ' · ' + esc(qq.why);
        }
        rq.setAttribute('data-done', '1');
        beep(ok ? 'ok' : 'no');
        return;
      }
      return;
    }
    if (ui.tab === 'listening') {
      if (act === 'l-set') {
        var lsi = parseInt(v, 10) || 0;
        if (lsi === ui.lset) return;
        ui.lset = lsi; ui.lpart = 'p1'; stopListen(); ui.lshow = false; render(); return;
      }
      if (act === 'l-part') {
        if (ui.lpart === v) return;
        ui.lpart = v; stopListen(); render(); return;
      }
      if (act === 'l-rate') {
        var lr = parseFloat(v) || 1;
        if (lr === (ui.lrate || 1)) return;
        ui.lrate = lr; stopListen(); render(); return;
      }
      if (act === 'l-res-toggle') {
        ui.lres = !ui.lres;
        var lEx = $('lExplain');
        if (lEx) lEx.classList.toggle('hide', !ui.lres);
        el.textContent = ui.lres ? '收起解析' : '展开解析';
        el.setAttribute('aria-expanded', ui.lres ? 'true' : 'false');
        return;
      }
      if (act === 'l-show') { ui.lshow = !ui.lshow; render(); return; }
      if (act === 'lgloss') { ui.lgloss = !ui.lgloss; render(); return; }
      if (act === 'l-play') {
        var set = listenSet(), part = null, p;
        var kk = el.getAttribute('data-k') || '', kseg = kk.split('|'), suffix = kseg[2] || 'all';
        if (kseg[1] === 'full') {
          /* 整套连播：Part 1 → Part 2 → Part 3，每个部分的角色用独立前缀，避免跨部分撞音色 */
          var flines = [], fcast = {};
          set.parts.forEach(function (pt, pi) {
            var pre = 'q' + pi + '-';
            if (pt.type === 'fill') {
              fcast[pre + 'F'] = { g: 'F', name: '女声' }; fcast[pre + 'M'] = { g: 'M', name: '男声' };
              pt.recordings.forEach(function (r) { r.lines.forEach(function (ln) { flines.push([pre + ln[0], ln[1]]); }); });
            } else if (pt.type === 'match') {
              pt.speakers.forEach(function (sp) {
                fcast[pre + sp.id] = { g: sp.gender === 'M' ? 'M' : 'F', name: '说话人 ' + sp.id };
                sp.lines.forEach(function (t) { flines.push([pre + sp.id, t]); });
              });
            } else {
              fcast[pre + 'F'] = { g: 'F', name: '女声' }; fcast[pre + 'M'] = { g: 'M', name: '男声' };
              pt.lines.forEach(function (ln) { flines.push([pre + ln[0], ln[1]]); });
            }
          });
          playListen(kk, flines, ui.lrate || 1, fcast);
          return;
        }
        for (p = 0; p < set.parts.length; p++) if (set.parts[p].key === ui.lpart) part = set.parts[p];
        if (!part) return;
        var lines = [], cast = {}, lids = [];
        if (part.type === 'fill') {
          cast.F = { g: 'F', name: '女声' }; cast.M = { g: 'M', name: '男声' };
          if (suffix === 'all') {
            part.recordings.forEach(function (r, ri2) {
              r.lines.forEach(function (ln, li) { lines.push(ln); lids.push('r' + ri2 + '-' + li); });
            });
          } else {
            var ri = parseInt(suffix.slice(1), 10);
            if (part.recordings[ri]) part.recordings[ri].lines.forEach(function (ln, li) { lines.push(ln); lids.push('r' + ri + '-' + li); });
          }
        } else if (part.type === 'match') {
          part.speakers.forEach(function (sp) { cast[sp.id] = { g: sp.gender === 'M' ? 'M' : 'F', name: '说话人 ' + sp.id }; });
          if (suffix === 'all') {
            part.speakers.forEach(function (sp) { sp.lines.forEach(function (t, li) { lines.push([sp.id, t]); lids.push('sp' + sp.id + '-' + li); }); });
          } else {
            var sid = suffix.slice(1);
            part.speakers.forEach(function (sp) { if (sp.id === sid) sp.lines.forEach(function (t, li) { lines.push([sp.id, t]); lids.push('sp' + sp.id + '-' + li); }); });
          }
        } else {
          cast.F = { g: 'F', name: '女声' }; cast.M = { g: 'M', name: '男声' };
          lines = part.lines;
          part.lines.forEach(function (ln, li) { lids.push('d-' + li); });
        }
        playListen(kk, lines, ui.lrate || 1, cast, lids);
        return;
      }
      if (act === 'lpick') {
        var lka = el.getAttribute('data-k').split('|'), lkn = el.getAttribute('data-n');
        var lps = listenPartState(lka[0], lka[1]);
        if (lps.checked) return;
        lps.ans[lkn] = String(v); save();
        var lbox = el.parentNode, lbs = lbox.querySelectorAll('.rpick');
        for (var lbi = 0; lbi < lbs.length; lbi++) lbs[lbi].classList.remove('on');
        el.classList.add('on');
        return;
      }
      if (act === 'l-check') {
        var sets = listenSet(), pt = sets.parts[0];
        for (var j = 0; j < sets.parts.length; j++) if (sets.parts[j].key === ui.lpart) pt = sets.parts[j];
        var lp = listenPartState(sets.id, pt.key);
        var ltot = listenTotal(pt), lblank = ltot - listenAnswered(pt, lp.ans);
        if (lblank > 0 && el.getAttribute('data-armed') !== '1') {
          el.setAttribute('data-armed', '1');
          var lOldTxt = el.textContent;
          el.textContent = '还有 ' + lblank + ' 题未答 · 再点一次判分';
          toast('还有 ' + lblank + ' 题未作答：听完填完再对答案，或再点一次直接判分');
          setTimeout(function () {
            if (el.getAttribute('data-armed') === '1') { el.removeAttribute('data-armed'); el.textContent = lOldTxt; }
          }, 4000);
          return;
        }
        var lsc = listenScore(pt, lp.ans);
        lp.checked = true;
        ui.lres = true;
        lAllItems(pt).forEach(function (it) {
          recordWrong('listening', sets.id, pt.key, it.n, lIsRight(pt, it, lp.ans, lNorm), lp.ans[it.n]);
        });
        recordScore('listening', sets.id, pt.key, lsc, ltot);
        save();
        beep(lsc === ltot ? 'ok' : (lsc >= Math.ceil(ltot / 2) ? 'mid' : 'no'));
        render(); scrollToRes('lRes'); return;
      }
      if (act === 'l-reset') {
        if (el.getAttribute('data-armed') !== '1') {
          el.setAttribute('data-armed', '1');
          el.textContent = '再点一次确认重做';
          el.classList.add('danger');
          setTimeout(function () {
            if (el.getAttribute('data-armed') === '1') { el.removeAttribute('data-armed'); el.textContent = '重做本部分'; el.classList.remove('danger'); }
          }, 3000);
          return;
        }
        var st2 = listenState(listenSet().id);
        var lpsR = listenPartState(listenSet().id, ui.lpart);
        lpsR.ans = {}; lpsR.checked = false;
        st2.parts[ui.lpart] = lpsR;
        ui.lres = true;
        save(); stopListen(); render(); scrollToRes('lActions'); return;
      }
    }
  }

  /* 复制到剪贴板：优先 Clipboard API；不可用（如 file:// 或无权限）时退回 execCommand，并如实反馈成败 */
  function copyText(txt) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(txt);
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      try {
        ta.value = txt;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, ta.value.length);
        var ok = !!(document.execCommand && document.execCommand('copy'));
        document.body.removeChild(ta);
        if (ok) resolve(); else reject(new Error('copy failed'));
      } catch (e) {
        if (ta.parentNode) ta.parentNode.removeChild(ta);
        reject(e);
      }
    });
  }

  function flashBtn(el, txt) {
    var old = el.textContent;
    el.textContent = txt;
    setTimeout(function () { el.textContent = old; }, 1200);
  }

  function onChange(e) {
    var el = e.target;
    if (!el || !el.getAttribute) return;
    if (el.id === 'examDate') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(el.value || '')) { el.value = state.examDate; toast('请选择有效的考试日期'); return; }
      state.examDate = el.value; save(); render(); return;
    }
    if (el.getAttribute('data-rbsel') != null) { ui.rbsel = el.value; render(); return; }
    if (el.getAttribute('data-prep') != null) {
      if (!state.prep || typeof state.prep !== 'object') state.prep = {};
      state.prep['t' + el.getAttribute('data-prep')] = el.value;
      save(); return;
    }
    if (el.id === 'ioFile') { importProgress(el.files && el.files[0]); el.value = ''; return; }
    if (el.id === 'voiceSel') {
      state.settings = state.settings || {};
      state.settings.voice = el.value || '';
      save();
      syncVoiceUI();
      speak('Good morning, everyone. Thank you for attending the meeting.');
      return;
    }
    if (el.id === 'spkAutoSet') {
      state.settings = state.settings || {};
      state.settings.speak = !!el.checked;
      save();
      var cAuto = $('spkOn');
      if (cAuto) cAuto.checked = !!el.checked;
      return;
    }
    if (el.id === 'sndOn') {
      state.settings = state.settings || {};
      state.settings.sound = !!el.checked;
      save();
      if (el.checked) beep('ok');
      return;
    }
    var act = el.getAttribute('data-act');
    if (el.getAttribute('data-rk')) {
      var rk = el.getAttribute('data-rk').split(':');
      var rps2 = readState(rk[0]);
      if (!rps2.checked) { rps2.ans[rk[1]] = el.value; save(); }
      return;
    }
    if (el.getAttribute('data-lk')) {
      var lka = el.getAttribute('data-lk').split('|');
      var lps = listenPartState(lka[0], lka[1]);
      if (!lps.checked) { lps.ans[lka[2]] = el.value; save(); }
      return;
    }
    if (act === 'route-done') {
      var d = el.getAttribute('data-v');
      if (el.checked) { state.route[d] = 1; beep('ok'); } else delete state.route[d];
      save();
      var det = el.closest('details');
      if (det) {
        det.classList.toggle('done', el.checked);
        var lpill = det.querySelector('.lesson-done-pill');
        if (lpill) lpill.classList.toggle('hide', !el.checked);
      }
      var dn = $('routeDoneN');
      if (dn) dn.textContent = stats().routeDone;
      return;
    }
    if (act === 'sp-done') {
      var k = 't' + el.getAttribute('data-v');
      if (el.checked) { state.speaking[k] = 1; beep('ok'); } else delete state.speaking[k];
      save();
      var card = el.closest('.topic-card');
      if (card) card.classList.toggle('done', el.checked);
      return;
    }
    if (act === 'l-done') {
      var sid = el.getAttribute('data-v');
      var lst = listenState(sid);
      lst.done = el.checked ? 1 : 0;
      save();
      if (el.checked) beep('ok');
      for (var sxi = 0; sxi < D.listening.sets.length; sxi++) {
        if (D.listening.sets[sxi].id !== sid) continue;
        var lchip = document.querySelector('.chip[data-act="l-set"][data-v="' + sxi + '"]');
        if (lchip) lchip.textContent = D.listening.sets[sxi].title + (el.checked ? ' ✓' : '');
      }
      return;
    }
    if (act === 'wcheck') {
      persistDraft(false);
      var rec = state.writing[ui.wpick] || { text: '', checks: {} };
      rec.checks = rec.checks || {};
      rec.checks[el.getAttribute('data-v')] = el.checked ? 1 : 0;
      state.writing[ui.wpick] = rec; save();
      return;
    }
    if (el.id === 'vonly') {
      ui.vonly = el.checked; ui.vlimit = 200; renderVocabBody(); return;
    }
    if (el.id === 'spkOn') {
      state.settings = state.settings || {};
      state.settings.speak = !!el.checked;
      save();
      var cSet = $('spkAutoSet');
      if (cSet) cSet.checked = !!el.checked;
      return;
    }
  }

  var vsearchTimer = null;
  function onInput(e) {
    var el = e.target;
    if (!el || !el.getAttribute) return;
    if (el.getAttribute('data-prep') != null) {
      var pIdx = el.getAttribute('data-prep');
      var pCnt = wc(el.value);
      var pWc = document.querySelector('[data-prepwc="' + pIdx + '"]');
      if (pWc) { pWc.textContent = pCnt + '/5'; pWc.className = 'prepwc' + (pCnt > 5 ? ' over' : ''); }
      // 关键词速记即时落盘：切题 / 抽卡 / 刷新都不会丢掉刚输入的词
      if (!state.prep || typeof state.prep !== 'object') state.prep = {};
      state.prep['t' + pIdx] = el.value;
      save();
      return;
    }
    if (el.id === 'vsearch') {
      ui.vq = el.value; ui.vlimit = 200;
      clearTimeout(vsearchTimer);
      vsearchTimer = setTimeout(function () { renderVocabBody(); }, 90);
      return;
    }
    if (el.id === 'wdraft') {
      var p = curPrompt();
      var n = wc(el.value);
      var inR = n >= p.min && n <= p.max;
      var c = $('wCount'), r = $('wRange');
      if (c) { c.textContent = n; c.className = inR ? 'ok' : 'bad'; }
      if (r) { r.textContent = inR ? '字数在要求区间内' : (n < p.min ? '还差 ' + (p.min - n) + ' 词' : '超出 ' + (n - p.max) + ' 词'); r.className = inR ? 'ok' : 'bad'; }
      persistDraft(true);
    }
  }

  function onDraftChange(e) {
    if (e.target && e.target.id === 'wdraft') persistDraft(false);
  }

  /* 立即捕获当时的输入框内容与题目 id：即使 300ms 内切页签 / 切题 / 关页面，也不会写丢或写到新题目上 */
  var draftTimer = null;
  function persistDraft(debounce) {
    var ta = $('wdraft');
    if (!ta) return;
    var pid = ui.wpick, val = ta.value;
    var saveIt = function () {
      var rec = state.writing[pid] || { text: '', checks: {} };
      rec.text = val;
      state.writing[pid] = rec;
      save();
    };
    clearTimeout(draftTimer);
    draftTimer = null;
    if (debounce) draftTimer = setTimeout(function () { draftTimer = null; saveIt(); }, 300);
    else saveIt();
  }

  /* ---------------- timers（按截止时间计算，切页签 / 渲染不丢） ---------------- */
  function updateTimerDom() {
    var el = $('wTimer');
    applyTitle();
    if (!el) return;
    var t = timer.left;
    el.textContent = fmtMS(t);
    el.classList.toggle('low', t <= timerLowLine());
  }
  function startTimer() {
    if (timer.id) return;
    if (timer.left <= 0) timer.left = timer.total;
    timer.deadline = Date.now() + timer.left * 1000;
    timer.id = setInterval(function () {
      timer.left = Math.max(0, Math.round((timer.deadline - Date.now()) / 1000));
      updateTimerDom();
      if (timer.left <= 0) {
        stopTimer();
        beep('done');
        var b = app.querySelector('[data-act="t-start"]');
        if (b) { b.textContent = timerStartLabel(); b.disabled = false; }
        toast('时间到！Part 1 约 12 分钟、Part 2 约 30 分钟，写完留 3 分钟检查');
      }
    }, 250);
    wakeOn();
    applyTitle();
    var b0 = app.querySelector('[data-act="t-start"]');
    if (b0) { b0.textContent = '运行中'; b0.disabled = true; }
  }
  function stopTimer() {
    if (timer.id) {
      clearInterval(timer.id);
      timer.id = null;
      if (timer.deadline) timer.left = Math.max(0, Math.round((timer.deadline - Date.now()) / 1000));
      timer.deadline = 0;
    }
    if (!anyTimer()) wakeOff();
    applyTitle();
  }
  function spStartLabel() {
    if (spTimer.id) return '⏸ 暂停';
    if (spTimer.left <= 0) return '再来 1 分钟';
    if (spTimer.left < spTimer.total) return '继续';
    return '开始 1 分钟准备';
  }
  function updateSpDom() {
    var el = $('spTimer');
    if (el) {
      el.textContent = fmtMS(spTimer.left);
      el.classList.toggle('low', spTimer.left <= spTimer.total * 0.2);
    }
    var b = app.querySelector('[data-act="sp-start"]');
    if (b) b.textContent = spStartLabel();
    applyTitle();
  }
  function startSpTimer() {
    if (spTimer.id) return;
    if (spTimer.left <= 0) spTimer.left = spTimer.total;
    spTimer.deadline = Date.now() + spTimer.left * 1000;
    spTimer.id = setInterval(function () {
      spTimer.left = Math.max(0, Math.round((spTimer.deadline - Date.now()) / 1000));
      updateSpDom();
      if (spTimer.left <= 0) { stopSpTimer(); updateSpDom(); beep('done'); toast('1 分钟到，停下来听搭档提问'); }
    }, 250);
    wakeOn();
    updateSpDom();
  }
  function stopSpTimer() {
    if (spTimer.id) {
      clearInterval(spTimer.id);
      spTimer.id = null;
      if (spTimer.deadline) spTimer.left = Math.max(0, Math.round((spTimer.deadline - Date.now()) / 1000));
      spTimer.deadline = 0;
    }
    if (!anyTimer()) wakeOff();
    applyTitle();
  }

  /* ---------------- 阅读 / 听力整卷计时（开始 / 暂停同一按钮，另有重置） ---------------- */
  function etLowLine(k) { return Math.max(30, Math.round(examTimers[k].total * 0.1)); }
  function etLabel(k) {
    var T = examTimers[k];
    if (T.id) return '⏸ 暂停';
    if (T.left > 0 && T.left < T.total) return '继续';
    return '开始 ' + Math.round(T.total / 60) + ' 分钟';
  }
  function etDom(k) {
    var T = examTimers[k];
    var el = $(T.el);
    if (el) {
      el.textContent = fmtMS(T.left);
      el.classList.toggle('low', T.left <= etLowLine(k));
    }
    var b = app.querySelector('[data-act="etimer"][data-v="' + k + '-start"]');
    if (b) b.textContent = etLabel(k);
    applyTitle();
  }
  function etStart(k) {
    var T = examTimers[k];
    if (T.id) return;
    if (T.left <= 0) T.left = T.total;
    T.deadline = Date.now() + T.left * 1000;
    T.id = setInterval(function () {
      T.left = Math.max(0, Math.round((T.deadline - Date.now()) / 1000));
      etDom(k);
      if (T.left <= 0) { etStop(k); beep('done'); toast(T.msg); }
    }, 250);
    wakeOn();
    etDom(k);
  }
  function etStop(k) {
    var T = examTimers[k];
    if (T.id) {
      clearInterval(T.id);
      T.id = null;
      if (T.deadline) T.left = Math.max(0, Math.round((T.deadline - Date.now()) / 1000));
      T.deadline = 0;
    }
    if (!anyTimer()) wakeOff();
    etDom(k);
  }

  /* ---------------- keyboard / scroll / hash ---------------- */
  function onKeydown(e) {
    var t = e.target || {};
    var tag = t.tagName || '';
    // 划词浮层：Esc 关闭（先于学习解析层判断）
    if (e.key === 'Escape' && $('glossPop')) { e.preventDefault(); closeGloss(); return; }
    // 学习解析层打开时：Esc 关闭，Backspace 返回上一个词条；其余词库快捷键屏蔽
    if (ui.vdet) {
      if (e.key === 'Escape') { e.preventDefault(); closeDetail(); return; }
      if (e.key === 'Backspace' && ui.dstack.length && tag !== 'INPUT' && tag !== 'TEXTAREA') {
        e.preventDefault();
        var dp = ui.dstack.pop();
        if (dp) openDetail(dp);
        return;
      }
      return;
    }
    // 拼写输入框：回车提交 / 已判定则下一题
    if (tag === 'INPUT' && t.id === 'spellInput') {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        if (ui.spell && ui.spell.checked) spellNext(); else spellCheck();
      }
      return;
    }
    // 词库搜索框：Esc 清空搜索并回到完整列表
    if (tag === 'INPUT' && t.id === 'vsearch' && e.key === 'Escape') {
      e.preventDefault();
      t.value = ''; ui.vq = ''; ui.vlimit = 200;
      clearTimeout(vsearchTimer);
      renderVocabBody();
      return;
    }
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    // 词库列表：按 / 聚焦搜索框
    if (ui.tab === 'vocab' && ui.vmode === 'list' && e.key === '/') {
      var vsrch = $('vsearch');
      if (vsrch) { e.preventDefault(); vsrch.focus(); vsrch.select(); return; }
    }

    // 可点击卡片（role="button"）回车 / 空格触发
    if ((e.key === 'Enter' || e.key === ' ') && t.getAttribute && t.getAttribute('role') === 'button') {
      e.preventDefault();
      t.click();
      return;
    }

    // 词库卡片自测快捷键
    if (ui.tab === 'vocab' && ui.vmode === 'card' && ui.flash && ui.flash.item) {
      if (tag === 'BUTTON' || tag === 'A') return;
      var f = ui.flash;
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (!f.revealed) { f.revealed = true; renderVocabBody(); } else flashOk();
      } else if (f.revealed && (e.key === '1' || e.key === 'ArrowLeft')) {
        e.preventDefault(); flashNo();
      } else if (f.revealed && (e.key === '2' || e.key === 'ArrowDown')) {
        e.preventDefault(); flashMid();
      } else if (f.revealed && (e.key === '3' || e.key === 'ArrowRight')) {
        e.preventDefault(); flashOk();
      }
      return;
    }

    // 选择题：1–4 选择；作答后 Enter / 空格 下一题（先看清对错 / 解析再继续；按钮聚焦时让按钮自己响应）
    if (ui.tab === 'vocab' && ui.vmode === 'quiz' && ui.quiz && ui.quiz.item) {
      var q = ui.quiz;
      if (q.picked < 0 && /^[1-4]$/.test(e.key)) { e.preventDefault(); quizPick(parseInt(e.key, 10) - 1); return; }
      if (q.picked >= 0 && (e.key === 'Enter' || e.key === ' ')) {
        if (tag === 'BUTTON' || tag === 'A') return;
        e.preventDefault(); quizNext(); return;
      }
    }

    // 拼写：判定后 Enter / 空格 下一题
    if (ui.tab === 'vocab' && ui.vmode === 'spell' && ui.spell && ui.spell.item && ui.spell.checked && (e.key === 'Enter' || e.key === ' ')) {
      if (tag === 'BUTTON' || tag === 'A') return;
      e.preventDefault(); spellNext();
    }
  }

  var toTopBtn = $('toTop');
  function onScroll() {
    if (!toTopBtn) return;
    var y = window.pageYOffset || document.documentElement.scrollTop || 0;
    toTopBtn.classList.toggle('on', y > 480);
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  if (toTopBtn) toTopBtn.addEventListener('click', function () { window.scrollTo(0, 0); });

  window.addEventListener('hashchange', function () {
    var t = tabFromHash();
    if (t !== ui.tab) {
      if (ui.tab === 'writing') persistDraft();
      if (ui.vdet) closeDetail();
      stopListen();
      stopSpeak();
      ui.tab = t;
      render();
      window.scrollTo(0, 0);
    }
  });

  /* 关页面 / 切后台前把写作草稿立即落盘（防抖 300ms 内关页不丢字） */
  window.addEventListener('pagehide', function () { persistDraft(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') persistDraft();
  });

  /* 划词浮层：点外面 / 滚动 / 缩放窗口时收掉 */
  document.addEventListener('mousedown', function (e) {
    var pop = $('glossPop');
    if (pop && !pop.contains(e.target)) closeGloss();
  });
  window.addEventListener('scroll', closeGloss, { passive: true });
  window.addEventListener('resize', closeGloss);

  /* ---------------- boot ---------------- */
  app.addEventListener('click', onClick);
  app.addEventListener('click', onSegClick);
  app.addEventListener('mousedown', function () { clearTimeout(segClickTimer); segClickTimer = null; });
  app.addEventListener('mouseup', onGlossSelect);
  tabsEl.addEventListener('click', onClick);
  app.addEventListener('change', onChange);
  app.addEventListener('change', onDraftChange);
  app.addEventListener('input', onInput);
  app.addEventListener('compositionend', function (e) {
    if (e.target && e.target.id === 'vsearch') {
      ui.vq = e.target.value;
      clearTimeout(vsearchTimer);
      renderVocabBody();
    }
  });
  document.addEventListener('keydown', onKeydown);

  /* 多标签页同步 */
  window.addEventListener('storage', function (e) {
    if (e.key !== SKEY || !e.newValue) return;
    adoptExternal(e.newValue);
  });

  /* 在线 / 离线：只影响朗读音色可用性，页面本身离线照样能用（Service Worker 缓存） */
  window.addEventListener('offline', function () {
    syncNetUI();
    syncListenBtns();
    if (ui.tab === 'home') syncVoiceUI();
    toast('网络已断开 · 页面离线可用，英文朗读可能无声');
  });
  window.addEventListener('online', function () {
    syncNetUI();
    syncListenBtns();
    if (ui.tab === 'home') syncVoiceUI();
    toast('网络已恢复');
  });

  /* 切回页面时：若计时还在跑，重新申请屏幕常亮（切走时浏览器会自动释放） */
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && anyTimer()) wakeOn();
  });

  ui.tab = tabFromHash();
  resetTimer();
  document.getElementById('foot').innerHTML =
    '本站词条释义、例句、练习题与讲义均为原创自编，仅作个人备考学习使用；词条音标取自开源音标数据集 ipa-dict（来源与许可见声明与出处）；BEC 是剑桥大学出版与考评院（Cambridge University Press &amp; Assessment）的商标，本站与其无关联，考试日期与报名信息以官方公告为准 · ' +
    '词库 ' + D.vocab.length + ' 条 · <a href="NOTICE.md">声明与出处</a> · <a href="LICENSE-CONTENT">内容许可</a> · 数据生成：scripts/build_data.py · <span class="mono">bec-vantage-studio</span>';

  render();

  /* ---------------- 存储持久化 + PWA ----------------
     persist()：向浏览器申请「持久存储」，减少清理缓存时把学习进度一起清掉；
     service worker：仅 https / localhost 注册（file:// 双击打开时不注册，功能不受影响）。 */
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
  } catch (e) { /* ignore */ }
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname))) {
    window.addEventListener('load', function () {
      try { navigator.serviceWorker.register('sw.js').catch(function () {}); } catch (e) { /* ignore */ }
    });
  }
})();
