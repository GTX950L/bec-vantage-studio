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
    ['listening', '听力资源']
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
    vq: '',
    vonly: false,
    vmode: 'list',
    vlimit: 200,
    flash: null,
    quiz: null,
    spell: null,
    wpick: D.writing.prompts[0].id,
    wfull: false,
    readingAns: {},
    ioMsg: ''
  };

  var timer = { total: 45 * 60, left: 45 * 60, id: null, deadline: 0 };
  var spTimer = { total: 60, left: 60, id: null, deadline: 0 };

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
  /* 每日新词上限（8 / 12 / 20）：给「背完 3478 词」算出来的配额封顶，避免每天几十个做不完 */
  function normDailyCap(v) { return (v === 8 || v === 12 || v === 20) ? v : 12; }
  function dailyCap() { return normDailyCap(state.settings && state.settings.dailyCap); }
  function normalize(s) {
    s = s && typeof s === 'object' ? s : {};
    var daily = s.daily && s.daily.date === todayStr() ? s.daily : { date: todayStr(), newDone: 0, revDone: 0 };
    return {
      examDate: s.examDate || '2027-05-22',
      vocab: normVocab(s.vocab),
      route: s.route || {},
      writing: s.writing || {},
      speaking: s.speaking || {},
      rubric: s.rubric || {},
      reading: s.reading || {},
      listening: s.listening && s.listening.sets ? s.listening : { sets: {} },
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
  function anyTimer() { return !!(timer.id || spTimer.id); }
  function fmtMS(sec) { sec = Math.max(0, sec); return pad(Math.floor(sec / 60)) + ':' + pad(sec % 60); }
  function baseTitle() { return (ui.tab === 'home' ? '' : tabLabel(ui.tab) + ' · ') + 'BEC 中级备考工作台'; }
  /* 计时进行中把剩余时间写进标签页标题：切到别的窗口 / 标签也能看到还剩多久 */
  function applyTitle() {
    var pre = '';
    if (timer.id) pre = fmtMS(timer.left) + ' · 写作计时';
    else if (spTimer.id) pre = fmtMS(spTimer.left) + ' · 口语计时';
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
  function refreshSayBtns() {
    var btns = document.querySelectorAll('.say[data-act="speak"]');
    for (var i = 0; i < btns.length; i++) {
      var on = !!spkText && btns[i].getAttribute('data-v') === spkText;
      btns[i].textContent = on ? '⏹' : '🔊';
      btns[i].classList.toggle('on', on);
      btns[i].title = on ? '停止朗读' : '朗读（英式发音）';
    }
  }
  function stopSpeak() {
    spkToken++;
    spkText = '';
    spkKeep = [];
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
  if (window.speechSynthesis) {
    loadVoices();
    try { window.speechSynthesis.addEventListener('voiceschanged', loadVoices); } catch (e) { /* 老浏览器用 onvoiceschanged */ }
    try { window.speechSynthesis.onvoiceschanged = loadVoices; } catch (e) { /* ignore */ }
  }

  function stats() {
    var vc = vocabCounts();
    var routeDone = countObj(state.route);
    var writingDone = 0;
    D.writing.prompts.forEach(function (p) { if (state.writing[p.id] && state.writing[p.id].done) writingDone++; });
    var spDone = 0;
    for (var j = 0; j < D.speaking.part2.length; j++) if (state.speaking['t' + j]) spDone++;
    var sets = (state.listening && state.listening.sets) || {};
    var listenDone = 0;
    D.listening.media.forEach(function (s) { if (sets[s.name]) listenDone++; });
    return {
      mastered: vc.mastered, reviewing: vc.reviewing, due: vc.due, unseen: vc.unseen,
      vocabTotal: D.vocab.length,
      newQuota: newQuota(vc),
      dailyNew: ensureDaily().newDone || 0, dailyRev: ensureDaily().revDone || 0,
      routeDone: routeDone, routeTotal: D.route.unitCount,
      writingDone: writingDone, writingTotal: D.writing.prompts.length,
      spDone: spDone, spTotal: D.speaking.part2.length,
      readingDone: state.reading && state.reading.checked ? 1 : 0, readingTotal: 1,
      listenDone: listenDone, listenTotal: D.listening.media.length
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

  /* ---------------- views ---------------- */
  var views = {};

  views.home = function () {
    var s = stats();
    var stk = streakInfo();
    var d = daysLeft();
    var cd = d === null ? '—' : (d >= 0 ? d : '已过 ' + Math.abs(d));
    var cap = dailyCap();
    var extras = [];
    var nextUnit = null;
    for (var i = 0; i < D.route.units.length; i++) {
      if (!state.route[D.route.units[i].dir]) { nextUnit = D.route.units[i]; break; }
    }
    if (nextUnit) extras.push(['route', '学习路线 · 第 ' + nextUnit.idx + ' 单元', nextUnit.title + (nextUnit.en ? '（' + nextUnit.en + '）' : '')]);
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
    if (!s.readingDone) extras.push(['reading', '阅读训练 · Part 2 补句填空', '一篇 ACQUISITION，5 个空，做完对答案']);
    if (s.listenDone < s.listenTotal) extras.push(['listening', '听力精听 · 已练 ' + s.listenDone + ' / ' + s.listenTotal + ' 套', '选一套真题听力，按精听五步法练一遍并打勾']);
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
    jobs.push({ tab: pick[0], title: pick[1], desc: pick[2] + ' · 按星期轮换，今天轮到它（选做）', btn: '去练', tag: '选做', done: false });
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
        '<button class="btn ' + (j.done ? 'ghost ' : '') + 'sm" data-act="tab" data-v="' + j.tab + '"' + (j.fmode ? ' data-fmode="' + j.fmode + '"' : '') + '>' + esc(j.btn) + '</button></div>';
    }

    return '' +
      '<div class="grid g2">' +
        '<div class="card countdown">' +
          '<div class="lbl muted small">距离考试（可改日期）</div>' +
          '<div class="num">' + esc(cd) + ' <span class="small muted" style="font-weight:400">天</span></div>' +
          '<div class="small muted" style="margin-top:4px">目标日期：<input type="date" id="examDate" value="' + esc(state.examDate) + '">' +
          '　2027 年官方日期尚未公布，默认按往年 5 月下旬预填。</div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="lbl muted small">今日学习 · ' + esc(todayStr()) + '</div>' +
          '<div style="display:flex;gap:30px;flex-wrap:wrap;margin-top:6px">' +
            '<div><div class="num" style="font-size:30px;font-weight:700;color:var(--blue-d);line-height:1.2">' + s.dailyNew + ' <span class="small muted" style="font-weight:400">/ ' + s.newQuota + '</span></div>' +
            '<div class="small muted">今日新词（已学 / 配额）</div></div>' +
            '<div><div class="num" style="font-size:30px;font-weight:700;color:var(--blue-d);line-height:1.2">' + s.dailyRev + ' <span class="small muted" style="font-weight:400">/ ' + s.due + '</span></div>' +
            '<div class="small muted">今日复习（已复习 / 当前到期）</div></div>' +
          '</div>' +
          '<div class="set-checks" style="margin-top:10px">' +
            '<span class="small muted">每天新词量</span>' +
            [8, 12, 20].map(function (n) {
              return '<button class="chip' + (cap === n ? ' on' : '') + '" data-act="cap" data-v="' + n + '">' + (n === 8 ? '轻量 8' : (n === 12 ? '标准 12' : '冲刺 20')) + '</button>';
            }).join('') +
            '<span class="small muted">每日上限，点了立即生效；觉得多就切「轻量」</span>' +
          '</div>' +
          '<div class="small muted" style="margin-top:8px">' + esc(quotaText(s)) + '也可以在词库切「选择题」「拼写」刷题，答错自动进错词本。</div>' +
        '</div>' +
      '</div>' +

      '<div class="grid g3" style="margin-top:16px">' +
        statCard('词库掌握', s.mastered + ' / ' + s.vocabTotal, pct(s.mastered, s.vocabTotal), 'vocab', '复习中 ' + s.reviewing + ' · 未学 ' + s.unseen) +
        statCard('阅读训练', s.readingDone + ' / ' + s.readingTotal + ' 篇', pct(s.readingDone, s.readingTotal), 'reading', 'Part 2 补句填空') +
        statCard('写作练习', s.writingDone + ' / ' + s.writingTotal + ' 篇', pct(s.writingDone, s.writingTotal), 'writing', 'Part 1 + Part 2') +
        statCard('口语话题', s.spDone + ' / ' + s.spTotal + ' 个', pct(s.spDone, s.spTotal), 'speaking', 'Part 2 话题卡') +
        statCard('听力精听', s.listenDone + ' / ' + s.listenTotal + ' 套', pct(s.listenDone, s.listenTotal), 'listening', '本地配套听力') +
        statCard('学习路线', s.routeDone + ' / ' + s.routeTotal + ' 单元', pct(s.routeDone, s.routeTotal), 'route', D.route.lessonCount + ' 讲导读') +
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
        '<div class="hm-head"><div>' +
          '<h2 class="sec" style="margin:0 0 2px">今日任务</h2>' +
          '<div class="small muted">' + esc(leadText) + '</div>' +
        '</div></div>' +
        jobs.map(jobHTML).join('') +
        (rest.length ? '<details class="acc" style="margin-top:10px"><summary>其他模块（选做，还有 ' + rest.length + ' 项）</summary><div style="padding:6px 0 0">' +
          rest.map(function (t) {
            return '<div class="todo-item"><span class="dot" style="background:var(--muted)"></span><div class="grow"><b>' + esc(t[1]) + '</b><div class="small muted">' + esc(t[2]) + '</div></div>' +
              '<button class="btn ghost sm" data-act="tab" data-v="' + t[0] + '">去练</button></div>';
          }).join('') + '</div></details>' : '') +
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
        '<b>怎么用：</b>公司电脑直接打开 GitHub Pages 就能用，所有内容都在页面里，不需要 B 盘资料。' +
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
        '<div class="traps"><b>陷阱：</b>' + it.traps.map(esc).join('　') + '</div>' +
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
        '<div class="callout"><b>通用策略：</b>' + paper.tips.map(function (t, i) { return (i + 1) + '. ' + esc(t); }).join('　') + '</div>' +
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
    return '' +
      '<div class="card">' +
        '<h2 class="sec">学习路线 · ' + r.unitCount + ' 个单元 ' + r.lessonCount + ' 讲</h2>' +
        '<p class="lead">视频在 B 盘（约 ' + r.sizeMb + ' MB），公司电脑无法直接播放；这里给出每个单元的主题导读、对应考试部分和关联词表，用文本也能学。</p>' +
      '</div>' +
      '<div style="margin-top:14px">' +
      r.units.map(function (u) {
        var done = !!state.route[u.dir];
        return '<div class="unit ' + (done ? 'done' : '') + '" style="margin-bottom:10px">' +
          '<div class="u-idx">' + u.idx + '</div>' +
          '<div class="u-body">' +
            '<div class="u-head"><span class="u-title">' + esc(u.title) + '</span>' +
            (u.en ? '<span class="u-en">' + esc(u.en) + '</span>' : '') + '</div>' +
            '<div class="u-sum">' + esc(u.summary) + '</div>' +
            (u.points.length ? '<ul class="u-points">' + u.points.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' : '') +
            '<div class="u-meta">' +
              (u.exam ? '<span class="pill">' + esc(u.exam) + '</span>' : '') +
              '<span>' + u.videos + ' 个视频 · ' + u.sizeMb + ' MB</span>' +
              (u.vocab ? '<button class="btn ghost sm" data-act="goto-vocab" data-v="' + u.vocab + '">看相关词汇 →</button>' : '') +
            '</div>' +
          '</div>' +
          '<div class="u-act"><label class="chk"><input type="checkbox" data-act="route-done" data-v="' + esc(u.dir) + '" ' + (done ? 'checked' : '') + '> 已学完</label></div>' +
        '</div>';
      }).join('') +
      '</div>';
  };

  views.vocab = function () {
    var order = ['core_n', 'core_v', 'phrase', 'dept', 'topic', 'exam', 'official', 'zhenti'];
    var cats = [['all', '全部 ' + D.vocab.length]];
    order.forEach(function (k) {
      if (D.groups && D.groups[k]) cats.push([k, D.groups[k].label + ' ' + D.groups[k].count]);
    });
    cats.push(['wrong', '错词本 ' + wrongCount()]);
    var topics = [['', '全部主题'], ['culture', '公司文化'], ['hr', '人力资源'], ['ma', '公司并购'], ['marketing', '市场营销'], ['finance', '年报与财务']];
    var s = stats();
    var localCount = D.vocab.filter(function (x) { return x.cat !== 'official' && x.cat !== 'zhenti'; }).length;

    var topicRow = ui.vcat === 'topic' || (ui.vcat === 'all' && ui.vtopic) ? '<div class="vocab-bar" style="margin-top:-4px">' +
      topics.map(function (t) {
        return '<button class="chip ' + (ui.vtopic === t[0] ? 'on' : '') + '" data-act="vtopic" data-v="' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</div>' : '';

    return '' +
      '<div class="card">' +
        '<h2 class="sec">词库 · ' + D.vocab.length + ' 条</h2>' +
        '<p class="lead">本地 8 份词表 ' + localCount + ' 条（核心名词 ' + D.groups.core_n.count + '、核心动词 ' + D.groups.core_v.count + '、常用短语 ' + D.groups.phrase.count + '、部门与职位 ' + D.groups.dept.count + '、阅读主题词汇 ' + D.groups.topic.count + '、真题常用短语 ' + D.groups.exam.count + '）＋ 剑桥官方 Business Preliminary 词表 ' + D.groups.official.count + ' 条 ＋ 真题集第五辑高频词 ' + D.groups.zhenti.count + ' 条。已掌握 <b id="vStatM">' + s.mastered + '</b> · 复习中 <b id="vStatR">' + s.reviewing + '</b> · 未学 <b id="vStatU">' + s.unseen + '</b>。</p>' +
        '<div class="vocab-bar">' + cats.map(function (c) {
          return '<button class="chip ' + (ui.vcat === c[0] ? 'on' : '') + '" data-act="vcat" data-v="' + c[0] + '">' + esc(c[1]) + '</button>';
        }).join('') +
          '<span style="flex:1"></span>' +
          '<button class="chip ' + (ui.vmode === 'list' ? 'on' : '') + '" data-act="vmode" data-v="list">列表</button>' +
          '<button class="chip ' + (ui.vmode === 'card' ? 'on' : '') + '" data-act="vmode" data-v="card">卡片自测</button>' +
          '<button class="chip ' + (ui.vmode === 'quiz' ? 'on' : '') + '" data-act="vmode" data-v="quiz">选择题</button>' +
          '<button class="chip ' + (ui.vmode === 'spell' ? 'on' : '') + '" data-act="vmode" data-v="spell">拼写</button>' +
        '</div>' +
        topicRow +
      '</div>' +
      '<div id="vocabBody" style="margin-top:14px"></div>';
  };

  function filteredVocab() {
    var q = ui.vq.trim().toLowerCase();
    return D.vocab.filter(function (it) {
      if (ui.vcat === 'core_n') { if (!(it.cat === 'core' && it.kind === 'n')) return false; }
      else if (ui.vcat === 'core_v') { if (!(it.cat === 'core' && it.kind === 'v')) return false; }
      else if (ui.vcat === 'topic') { if (it.cat !== 'topic') return false; if (ui.vtopic && it.topic !== ui.vtopic) return false; }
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
    var s = it.src || '';
    if (it.cat === 'official') return '官方词表';
    if (it.cat === 'zhenti') return '真题第五辑';
    return s.replace('阅读词汇—', '阅读·');
  }

  function listShellHTML() {
    return '<div class="card vcard" style="padding:10px 14px">' +
      '<div class="vocab-bar" style="margin-bottom:6px">' +
        '<input type="text" id="vsearch" placeholder="搜英文或中文（如 refund / 退款）" value="' + esc(ui.vq) + '" autocomplete="off" spellcheck="false">' +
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
      return '<tr class="' + (known ? 'known' : '') + '">' +
        '<td><button class="star ' + (known ? 'on' : '') + '" data-act="star" data-v="' + it.id + '" title="直接标为已掌握（跳过复习）" aria-label="标为已掌握">' + (known ? '★' : '☆') + '</button></td>' +
        '<td class="en">' + esc(it.en) + (posTag(it) ? ' ' + posTag(it) : '') + '</td>' +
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

  function flashStartHTML() {
    var s = stats();
    var pool = filteredVocab();
    var poolNew = pool.filter(function (it) { return !state.vocab[it.id]; }).length;
    var poolDue = pool.filter(isReviewDue).length;
    return '<div class="card" style="max-width:680px;margin:0 auto">' +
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
    return '<div class="card" style="padding:12px 16px;margin-bottom:10px">' +
      '<div class="vocab-bar" style="margin:0">' +
        '<span class="small muted">' + (f.mode === 'review' ? '今日复习' : '背新词') + ' · 第 ' + (f.pos + 1) + ' / ' + f.queue.length + ' 张 · 认识 ' + f.ok + ' · 模糊 ' + f.mid + ' · 不认识 ' + f.no + '</span>' +
        '<span style="flex:1"></span>' +
        '<label class="chk" title="出现新卡时自动朗读英文"><input type="checkbox" id="spkOn" ' + (state.settings && state.settings.speak !== false ? 'checked' : '') + '> 自动发音</label>' +
        '<button class="btn ghost sm" data-act="flash-again">换一组</button>' +
        '<button class="btn ghost sm" data-act="flash-back">返回</button></div></div>' +
      '<div class="flash">' +
        '<div class="flash-prog"><i style="width:' + prog + '%"></i></div>' +
        '<div class="f-en" lang="en-GB">' + esc(it.en) + (posTag(it) ? ' ' + posTag(it) : '') + ' ' + sayBtn(it.en) + '</div>' +
        (f.revealed ? '<div class="f-zh">' + esc(it.zh) + '</div><div class="f-src">' + esc(it.src || '') + '</div>' : '') +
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
      return '<div class="card" style="max-width:680px;margin:0 auto"><div class="empty"><b>当前筛选范围内没有可测的词</b>换一个分类，或清除搜索 / 筛选后再试<div style="margin-top:10px"><button class="btn ghost sm" data-act="vclear">清除筛选</button></div></div></div>';
    }
    if (!q.item) {
      var acc = (q.ok + q.no) ? Math.round(q.ok / (q.ok + q.no) * 100) : 0;
      var wl = q.wrong.length
        ? '<div class="q-wrong"><div class="small muted" style="margin-bottom:6px">答错的 ' + q.wrong.length + ' 个已进错词本：</div>' +
          q.wrong.map(function (w) { return '<div class="q-wrong-row"><b>' + esc(w.en) + '</b><span>' + esc(w.zh) + '</span></div>'; }).join('') + '</div>'
        : '<div class="small muted" style="margin-top:8px">全部答对，没有错词。</div>';
      return '<div class="card" style="max-width:680px;margin:0 auto;text-align:center">' +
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
    return '<div class="card" style="padding:12px 16px;margin-bottom:10px">' +
      '<div class="vocab-bar" style="margin:0">' +
        '<span class="small muted">选择题 · 第 ' + (q.pos + 1) + ' / ' + q.total + ' 题 · 对 ' + q.ok + ' · 错 ' + q.no + (q.combo >= 2 ? ' · 连对 ' + q.combo : '') + '</span>' +
        '<span style="flex:1"></span><button class="btn ghost sm" data-act="quiz-start">重新开始</button>' +
        '<button class="btn ghost sm" data-act="quiz-close">返回</button></div></div>' +
      '<div class="card q-card">' +
        '<div class="flash-prog"><i style="width:' + prog + '%"></i></div>' +
        '<div class="q-word" lang="en-GB">' + esc(it.en) + (posTag(it) ? ' ' + posTag(it) : '') + ' ' + sayBtn(it.en) + '</div>' +
        '<div class="small muted center">选出正确的中文释义</div>' +
        '<div class="q-opts">' + opts + '</div>' +
        '<div class="flash-hint">快捷键：1–4 选择；答完自动进入下一题</div>' +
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
    renderVocabBody();
    clearTimeout(q.timer);
    q.timer = setTimeout(quizNext, good ? 700 : 1500);
  }
  function quizNext() {
    var q = ui.quiz;
    if (!q) return;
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
      return '<div class="card" style="max-width:680px;margin:0 auto"><div class="empty"><b>当前筛选范围内没有可拼写的单词</b>拼写只考单个英文单词（不含短语和缩写），换一个分类试试<div style="margin-top:10px"><button class="btn ghost sm" data-act="vclear">清除筛选</button></div></div></div>';
    }
    if (!sp.item) {
      var acc = (sp.ok + sp.no) ? Math.round(sp.ok / (sp.ok + sp.no) * 100) : 0;
      var wl = sp.wrong.length
        ? '<div class="q-wrong"><div class="small muted" style="margin-bottom:6px">拼错的 ' + sp.wrong.length + ' 个已进错词本：</div>' +
          sp.wrong.map(function (w) { return '<div class="q-wrong-row"><b>' + esc(w.en) + '</b><span>' + esc(w.zh) + '</span></div>'; }).join('') + '</div>'
        : '<div class="small muted" style="margin-top:8px">全部拼对，没有错词。</div>';
      return '<div class="card" style="max-width:680px;margin:0 auto;text-align:center">' +
        '<div class="f-en" style="font-size:24px">拼写完成</div>' +
        '<div class="q-score">拼对 ' + sp.ok + ' / ' + (sp.ok + sp.no) + ' · 正确率 <b>' + acc + '%</b> · 最高连对 <b>' + sp.best + '</b></div>' +
        wl +
        '<div class="flash-act"><button class="btn" data-act="spell-start">再来一组</button>' +
        '<button class="btn ghost" data-act="spell-close">返回词库</button></div></div>';
    }
    var it = sp.item;
    var prog = Math.round(sp.pos / sp.total * 100);
    var zh = esc(it.zh);
    return '<div class="card" style="padding:12px 16px;margin-bottom:10px">' +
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
              ' ' + sayBtn(it.en) + '</div>'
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
    renderVocabBody();
    if (good) {
      clearTimeout(sp.timer);
      sp.timer = setTimeout(spellNext, 700);
    } else {
      var b = document.querySelector('[data-act="spell-next"]');
      if (b) b.focus();
    }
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
      '<div class="paper-tabs" style="margin-bottom:0">' +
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
      body = D.writing.models.map(function (m) {
        return '<div class="card model" style="margin-top:12px"><div class="part-head">' +
          '<span class="part-no">Part ' + m.part + '</span><span class="part-title">' + esc(m.kind) + '</span>' +
          '<span class="pill gray">自编示例</span>' +
          '<span class="part-q">' + m.words + ' 词 <span class="pill ' + (m.inRange ? 'ok' : 'warn') + '">' + (m.inRange ? '符合字数' : '字数超出') + '</span></span></div>' +
          '<div class="small muted" style="margin-top:6px"><b>题目：</b>' + esc(m.task) + '</div>' +
          '<pre lang="en-GB">' + esc(m.answer) + '</pre>' +
          '<div style="margin:-2px 0 10px"><button class="btn ghost sm" data-act="speak" data-v="' + esc(m.answer) + '">🔊 朗读范文</button></div>' +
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
      '<div class="paper-tabs">' + D.writing.prompts.map(function (x) {
        var dn = state.writing[x.id] && state.writing[x.id].done;
        return '<button class="chip ' + (x.id === ui.wpick ? 'on' : '') + '" data-act="wpick" data-v="' + x.id + '">Part ' + x.part + ' ' + x.kind + (dn ? ' ✓' : '') + '</button>';
      }).join('') + '</div>' +
      '<div class="grid g2">' +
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
          '<textarea id="wdraft" placeholder="在这里写你的答案…">' + esc(rec.text || '') + '</textarea>' +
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
      '<div class="paper-tabs" style="margin-bottom:0">' + subs.map(function (s) {
        return '<button class="chip ' + (ui.ssub === s[0] ? 'on' : '') + '" data-act="ssub" data-v="' + s[0] + '">' + s[1] + '</button>';
      }).join('') + '</div></div>';
    var body = '';

    if (ui.ssub === 'p1') {
      body = '<div class="card" style="margin-top:12px"><h3 class="sub">Part 1 · 约 3 分钟 · 个人情况 + 商务话题</h3>' +
        '<p class="small muted">回答长度：观点 + 1 个理由或例子（两三句）。点开看参考回答，用自己的情况替换。</p>' +
        D.speaking.part1.map(function (qa) {
          return '<details class="acc"><summary><span class="acc-t">' + esc(qa[0]) + '</span>' + sayBtn(qa[0], 'sm') + '</summary><div class="qa" style="padding:10px 14px"><div class="a" lang="en-GB">' + esc(qa[1]) + ' ' + sayBtn(qa[1], 'sm') + '</div></div></details>';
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
        '<div style="display:flex;align-items:center;gap:12px;margin:18px 0 10px;flex-wrap:wrap">' +
          '<h3 class="sub" style="margin:0">' + D.speaking.part2.length + ' 个话题卡</h3>' +
          '<span class="timer" id="spTimer" style="font-size:20px">' + pad(Math.floor(spTimer.left / 60)) + ':' + pad(spTimer.left % 60) + '</span>' +
          '<button class="btn sm" data-act="sp-start">开始 1 分钟</button>' +
          '<button class="btn ghost sm" data-act="sp-reset">重置</button>' +
          '<span class="small muted">练完打勾，进度自动记录</span>' +
        '</div>' +
        '<div class="grid g3">' + D.speaking.part2.map(function (t, i) {
          var dn = !!state.speaking['t' + i];
          var qt = 'What is important when ' + t[0].charAt(0).toLowerCase() + t[0].slice(1) + '?';
          return '<div class="topic-card ' + (dn ? 'done' : '') + '">' +
            '<div class="t" lang="en-GB">' + esc(qt) + ' ' + sayBtn(qt + ' ' + t[1].join('. ') + '.', 'sm') + '</div>' +
            '<ul class="b">' + t[1].map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' +
            '<div class="f"><label class="chk"><input type="checkbox" data-act="sp-done" data-v="' + i + '" ' + (dn ? 'checked' : '') + '> 已练</label></div>' +
            '</div>';
        }).join('') + '</div></div>';
    } else if (ui.ssub === 'p3') {
      body = '<div class="card" style="margin-top:12px"><h3 class="sub">Part 3 · 约 5 分钟 · 双人讨论并做决定</h3>' +
        '<p class="small muted">两个人要讨论到结论，不能各说各的，也不能一个人讲完。下面每个情景都给出两个必须决定的问题。</p>' +
        D.speaking.part3.map(function (s) {
          return '<div class="tpl" style="margin-bottom:10px"><b>' + esc(s.title) + '</b>' +
            '<div style="font-size:13.5px;margin:4px 0" lang="en-GB">' + esc(s.situation) + ' ' + sayBtn(s.situation, 'sm') + '</div>' +
            '<div class="small muted">要决定：</div><ul style="margin:4px 0 0;padding-left:18px;font-size:13.5px">' +
            s.decide.map(function (d) { return '<li>' + esc(d) + '</li>'; }).join('') + '</ul></div>';
        }).join('') +
        '<h3 class="sub" style="margin-top:16px">互动用语</h3>' +
        D.speaking.part3frame.map(function (x) {
          return '<div class="frame-step"><div class="k">' + esc(x[0]) + '</div><div>' + esc(x[1]) + '</div></div>';
        }).join('') + '</div>';
    } else {
      body = '<div class="card" style="margin-top:12px"><h3 class="sub">四个评分维度 · 自评（0–5 分）</h3>' +
        '<p class="small muted">官方每个维度按 0–5 分打分；这里是自评参考，不是官方成绩。每次开口后给自己打个分，最低的一项作为下次重点。</p>' +
        D.speaking.rubric.map(function (r, ci) {
          var has = Object.prototype.hasOwnProperty.call(state.rubric, ci);
          var cur = has ? state.rubric[ci] : null;
          return '<div class="tpl" style="margin-bottom:10px"><b>' + esc(r[0]) + '</b>' +
            '<div class="small muted">' + esc(r[1]) + '</div>' +
            '<div style="margin-top:8px;display:flex;gap:6px">' + [0, 1, 2, 3, 4, 5].map(function (v) {
              return '<button class="chip ' + (cur === v ? 'on' : '') + '" data-act="rate" data-v="' + ci + '-' + v + '">' + v + '</button>';
            }).join('') + '</div></div>';
        }).join('') + '</div>';
    }
    return head + body;
  };

  views.reading = function () {
    var ex = D.reading.exercise;
    var checked = !!(state.reading && state.reading.checked);
    var ans = state.reading && state.reading.ans ? state.reading.ans : ui.readingAns;
    var score = 0;
    Object.keys(ex.answers).forEach(function (k) { if (ans[k] === ex.answers[k]) score++; });

    var speechParts = [];
    ex.paragraphs.forEach(function (para) {
      var ps = '';
      para.forEach(function (tok) {
        if (typeof tok === 'string') ps += tok;
        else if (tok.example) ps += ' ' + (ex.answers['0'] || 'G') + ' ';
        else ps += ' (' + tok.gap + ') ';
      });
      speechParts.push(ps.replace(/\s+/g, ' ').trim());
    });
    var passageSpeech = speechParts.join(' ');
    var bodyHtml = ex.paragraphs.map(function (para) {
      return '<p>' + para.map(function (tok) {
        if (typeof tok === 'string') return esc(tok);
        if (tok.example) return '<span class="gap"><span class="given">' + esc(ex.answers['0'] || 'G') + '</span></span>';
        var g = tok.gap;
        var val = ans[g] || '';
        var cls = '';
        if (checked) cls = val === ex.answers[g] ? 'correct' : 'wrong';
        var opts = '<option value="">(' + g + ') 选一句</option>' + ex.options.map(function (o) {
          return '<option value="' + o[0] + '"' + (val === o[0] ? ' selected' : '') + '>' + o[0] + '</option>';
        }).join('');
        return '<span class="gap"><select data-gap="' + g + '" class="' + cls + '"' + (checked ? ' disabled' : '') + '>' + opts + '</select></span>';
      }).join('') + '</p>';
    }).join('');

    var optionsHtml = '<table class="tbl" lang="en-GB">' + ex.options.map(function (o) {
      return '<tr><td class="nowrap" style="width:28px"><b>' + esc(o[0]) + '</b></td><td>' + esc(o[1]) + '</td></tr>';
    }).join('') + '</table>';

    var resHtml = checked ? '<div class="note" style="margin-top:12px"><b>得分：' + score + ' / 5</b>' +
      '<div class="explain">' + Object.keys(ex.answers).map(function (k) {
        var ok = ans[k] === ex.answers[k];
        return '<div class="ex"><b>(' + k + ') ' + ex.answers[k] + '</b> ' + (ok ? '<span class="pill ok">正确</span>' : '<span class="pill bad">你选了 ' + esc(ans[k] || '空') + '</span>') +
          '<div style="margin-top:4px">' + esc(ex.explain[k]) + '</div></div>';
      }).join('') + '</div></div>' : '';

    return '' +
      '<div class="card">' +
        '<h2 class="sec">阅读训练 · Part 2 补句填空</h2>' +
        '<p class="lead">' + esc(ex.source) + '。' + esc(ex.intro) + '</p>' +
        '<div class="callout">' + esc(ex.title) + '</div>' +
        '<div style="margin-top:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
          '<button class="btn ghost sm" data-act="speak" data-v="' + esc(passageSpeech) + '">🔊 朗读短文</button>' +
          '<span class="small muted">空位读作 (8)…(12)，示例空读作 G；长文自动按句分段</span></div>' +
        '<div class="passage" style="margin-top:14px" lang="en-GB">' + bodyHtml + '</div>' +
        '<div style="margin-top:10px">' + optionsHtml + '</div>' +
        '<div style="margin-top:12px;display:flex;gap:10px;align-items:center">' +
          (checked
            ? '<button class="btn ghost" data-act="r-reset">重做</button>'
            : '<button class="btn" data-act="r-check">对答案</button><span class="small muted">先自己选，再对答案；答错会给出定位依据。</span>') +
        '</div>' + resHtml +
      '</div>' +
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

  views.listening = function () {
    var L = D.listening;
    var m = L.method;
    var sets = (state.listening && state.listening.sets) || {};
    var doneCount = 0;
    L.media.forEach(function (s) { if (sets[s.name]) doneCount++; });
    return '' +
      '<div class="card">' +
        '<h2 class="sec">听力资源 · 40 分钟 30 题</h2>' +
        '<p class="lead">三部分：填空 12 题、信息匹配 10 题、长对话选择 8 题；约 30 分钟音频 + 10 分钟转涂答题卡。</p>' +
        '<div class="callout"><b>本站不放音频</b>（版权与体积原因）。音频在 B 盘本地资料里，或在 Cambridge 官方样题页免费收听；这里给方法、策略和清单。</div>' +
      '</div>' +
      '<div class="card">' +
        '<h2 class="sec">' + esc(m.title) + '</h2>' +
        '<div class="grid g2">' + m.steps.map(function (s, i) {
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
      '</div>' +
      '<div class="card">' +
        '<h2 class="sec">本地听力清单 · ' + L.mediaCount + ' 条 track</h2>' +
        '<p class="lead">来自 B 盘「中级配套听力」，共 ' + L.media.length + ' 套，已练 <b id="lCount">' + doneCount + '</b> / ' + L.media.length + ' 套；公司电脑没有这些文件，此清单用于对照选材料，练完一套打勾。</p>' +
        '<table class="tbl">' + L.media.map(function (s) {
          var dn = !!sets[s.name];
          return '<tr><td>' + esc(s.name) + '</td><td class="nowrap" style="width:80px">' + s.count + ' 条</td>' +
            '<td class="nowrap" style="width:92px"><label class="chk"><input type="checkbox" data-act="l-done" data-v="' + esc(s.name) + '" ' + (dn ? 'checked' : '') + '> 已练</label></td></tr>';
        }).join('') + '</table>' +
        '<details class="acc" style="margin-top:12px"><summary>展开全部 track 文件名</summary><div class="sb small mono" style="line-height:1.8">' +
        L.media.map(function (s) {
          return '<div style="margin:6px 0"><b>' + esc(s.name) + '</b><br>' + s.tracks.map(esc).join('　·　') + '</div>';
        }).join('') + '</div></details>' +
      '</div>';
  };

  /* ---------------- progress export / import ---------------- */
  function exportProgress() {
    try {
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
    } catch (e) { ui.ioMsg = '导出失败：' + e.message; }
  }
  function importProgress(file) {
    if (!file) return;
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var obj = JSON.parse(String(fr.result));
        if (!obj || typeof obj !== 'object' || !obj.vocab) throw new Error('不是本工作台导出的进度文件');
        state = normalize(obj);
        save();
        ui.flash = null;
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
    renderTabs();
    applyTitle();
    app.innerHTML = views[ui.tab]();
    if (ui.tab === 'vocab') renderVocabBody();
    syncNetUI();
    if (ui.tab === 'home') syncVoiceUI();
    syncHash();
    onScroll();
  }

  /* ---------------- events ---------------- */
  function onClick(e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');
    var v = el.getAttribute('data-v');
    if (el.tagName === 'INPUT' && (el.type === 'checkbox')) return; // 由 change 处理

    if (act === 'speak') { e.preventDefault(); speak(v); return; }
    if (act === 'voice-test') { speak('Good morning, everyone. Thank you for attending the meeting. The new marketing plan will be discussed next week.'); return; }
    if (act === 'sound-test') { beep('ok'); return; }

    if (act === 'tab') {
      ui.tab = v;
      var fm = el.getAttribute('data-fmode');
      if (v === 'vocab' && fm) {
        ui.vcat = 'all'; ui.vtopic = ''; ui.vq = ''; ui.vonly = false; ui.vlimit = 200;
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
    if (act === 'paper') { ui.paper = v; render(); return; }
    if (act === 'export') { exportProgress(); return; }
    if (act === 'import') { var fi = $('ioFile'); if (fi) fi.click(); return; }
    if (act === 'goto-vocab') { ui.tab = 'vocab'; ui.vcat = 'topic'; ui.vtopic = v; ui.vmode = 'list'; ui.vq = ''; ui.vonly = false; ui.vlimit = 200; ui.flash = null; ui.quiz = null; ui.spell = null; render(); window.scrollTo(0, 0); return; }
    if (act === 'cap') { state.settings = state.settings || {}; state.settings.dailyCap = normDailyCap(parseInt(v, 10)); save(); render(); return; }

    if (ui.tab === 'vocab') {
      if (act === 'vcat') { ui.vcat = v; if (v !== 'topic') ui.vtopic = ''; ui.flash = null; ui.quiz = null; ui.spell = null; ui.vlimit = 200; render(); return; }
      if (act === 'vtopic') { ui.vcat = 'topic'; ui.vtopic = v; ui.flash = null; ui.quiz = null; ui.spell = null; ui.vlimit = 200; render(); return; }
      if (act === 'vmode') {
        ui.vmode = v; ui.flash = null; ui.quiz = null; ui.spell = null; render();
        if (v === 'spell') { var si0 = $('spellInput'); if (si0) try { si0.focus({ preventScroll: true }); } catch (e0) { si0.focus(); } }
        return;
      }
      if (act === 'vmore') { ui.vlimit += 200; renderVocabBody(); return; }
      if (act === 'star') {
        var id = v;
        if (isMastered({ id: id })) delete state.vocab[id]; else state.vocab[id] = { lvl: MASTER_LVL, due: 0 };
        save();
        var row = el.closest('tr');
        var on = isMastered({ id: id });
        el.classList.toggle('on', on);
        el.textContent = on ? '★' : '☆';
        if (row) row.classList.toggle('known', on);
        updateVocabStats();
        toast(on ? '已标为掌握' : '已取消掌握');
        return;
      }
      if (act === 'vclear') { ui.vcat = 'all'; ui.vtopic = ''; ui.vq = ''; ui.vonly = false; ui.vlimit = 200; ui.flash = null; ui.quiz = null; ui.spell = null; render(); return; }
      if (act === 'flash-start') { startFlash(v); return; }
      if (act === 'flash-back') { ui.flash = null; renderVocabBody(); return; }
      if (act === 'flash-again') { if (ui.flash && ui.flash.mode) startFlash(ui.flash.mode); else { ui.flash = null; renderVocabBody(); } return; }
      if (act === 'flash-show') { ui.flash.revealed = true; renderVocabBody(); return; }
      if (act === 'flash-ok') { flashOk(); return; }
      if (act === 'flash-mid') { flashMid(); return; }
      if (act === 'flash-no') { flashNo(); return; }
      if (act === 'quiz-start') { quizStart(); renderVocabBody(); return; }
      if (act === 'quiz-pick') { quizPick(parseInt(v, 10)); return; }
      if (act === 'quiz-next') { quizNext(); return; }
      if (act === 'quiz-close') { clearTimeout(ui.quiz && ui.quiz.timer); ui.quiz = null; ui.vmode = 'list'; render(); return; }
      if (act === 'spell-start') { spellStart(); renderVocabBody(); var si1 = $('spellInput'); if (si1) try { si1.focus({ preventScroll: true }); } catch (e1) { si1.focus(); } return; }
      if (act === 'spell-check') { spellCheck(); return; }
      if (act === 'spell-next') { spellNext(); return; }
      if (act === 'spell-close') { ui.spell = null; ui.vmode = 'list'; render(); return; }
      return;
    }

    if (ui.tab === 'writing') {
      if (act === 'wsub') { ui.wsub = v; render(); return; }
      if (act === 'wpick') { persistDraft(); ui.wpick = v; resetTimer(); render(); return; }
      if (act === 'tmode') { ui.wfull = (v === 'full'); resetTimer(); render(); return; }
      if (act === 'copy') {
        var txt = v;
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(function () { flashBtn(el, '已复制'); toast('已复制到剪贴板'); }, function () { flashBtn(el, '复制失败'); toast('复制失败，请手动选中复制'); });
        else { flashBtn(el, '已复制'); toast('已复制到剪贴板'); }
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
      if (act === 'ssub') { ui.ssub = v; render(); return; }
      if (act === 'rate') {
        var parts = v.split('-');
        state.rubric[parts[0]] = parseInt(parts[1], 10); save(); render(); return;
      }
      if (act === 'sp-start') { startSpTimer(); return; }
      if (act === 'sp-reset') { stopSpTimer(); spTimer.left = spTimer.total; updateSpDom(); return; }
      return;
    }
    if (ui.tab === 'reading') {
      if (act === 'r-check') {
        var ans = {};
        var sels = app.querySelectorAll('select[data-gap]');
        for (var i = 0; i < sels.length; i++) ans[sels[i].getAttribute('data-gap')] = sels[i].value;
        var rans = D.reading.exercise.answers, rtot = 0, rscore = 0;
        Object.keys(rans).forEach(function (k) { rtot++; if (ans[k] === rans[k]) rscore++; });
        beep(rscore === rtot ? 'ok' : (rscore >= Math.ceil(rtot / 2) ? 'mid' : 'no'));
        state.reading = { ans: ans, checked: true }; ui.readingAns = ans; save(); render(); return;
      }
      if (act === 'r-reset') { state.reading = {}; ui.readingAns = {}; save(); render(); return; }
      return;
    }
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
      state.examDate = el.value; save(); render(); return;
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
    if (act === 'route-done') {
      var d = el.getAttribute('data-v');
      if (el.checked) { state.route[d] = 1; beep('ok'); } else delete state.route[d];
      save();
      var unit = el.closest('.unit');
      if (unit) unit.classList.toggle('done', el.checked);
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
      var nm = el.getAttribute('data-v');
      state.listening.sets = state.listening.sets || {};
      if (el.checked) { state.listening.sets[nm] = 1; beep('ok'); } else delete state.listening.sets[nm];
      save();
      var cnt = $('lCount');
      if (cnt) {
        var c = 0;
        D.listening.media.forEach(function (s) { if (state.listening.sets[s.name]) c++; });
        cnt.textContent = c;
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
    if (e.target && e.target.id === 'wdraft') persistDraft(true);
  }

  var draftTimer = null;
  function persistDraft(debounce) {
    var ta = $('wdraft');
    if (!ta) return;
    var saveIt = function () {
      var rec = state.writing[ui.wpick] || { text: '', checks: {} };
      rec.text = ta.value;
      state.writing[ui.wpick] = rec;
      save();
    };
    if (debounce) { clearTimeout(draftTimer); draftTimer = setTimeout(saveIt, 300); }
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
  function updateSpDom() {
    var el = $('spTimer');
    applyTitle();
    if (el) el.textContent = fmtMS(spTimer.left);
  }
  function startSpTimer() {
    if (spTimer.id) return;
    if (spTimer.left <= 0) spTimer.left = spTimer.total;
    spTimer.deadline = Date.now() + spTimer.left * 1000;
    spTimer.id = setInterval(function () {
      spTimer.left = Math.max(0, Math.round((spTimer.deadline - Date.now()) / 1000));
      updateSpDom();
      if (spTimer.left <= 0) { stopSpTimer(); beep('done'); toast('1 分钟到，停下来听搭档提问'); }
    }, 250);
    wakeOn();
    applyTitle();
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

  /* ---------------- keyboard / scroll / hash ---------------- */
  function onKeydown(e) {
    var t = e.target || {};
    var tag = t.tagName || '';
    // 拼写输入框：回车提交 / 已判定则下一题
    if (tag === 'INPUT' && t.id === 'spellInput') {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        if (ui.spell && ui.spell.checked) spellNext(); else spellCheck();
      }
      return;
    }
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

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

    // 选择题：1–4 选择，作答后 Enter / 空格 立即下一题（不等自动跳转）
    if (ui.tab === 'vocab' && ui.vmode === 'quiz' && ui.quiz && ui.quiz.item) {
      var q = ui.quiz;
      if (q.picked < 0 && /^[1-4]$/.test(e.key)) { e.preventDefault(); quizPick(parseInt(e.key, 10) - 1); return; }
      if (q.picked >= 0 && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); clearTimeout(q.timer); quizNext(); return; }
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
    if (t !== ui.tab) { ui.tab = t; render(); window.scrollTo(0, 0); }
  });

  /* ---------------- boot ---------------- */
  app.addEventListener('click', onClick);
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
    if (ui.tab === 'home') syncVoiceUI();
    toast('网络已断开 · 页面离线可用，英文朗读可能无声');
  });
  window.addEventListener('online', function () {
    syncNetUI();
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
    '内容整理自本地 BEC 学习资料与 Cambridge / 教育部教育考试院公开信息，仅作个人学习使用 · ' +
    '词库 ' + D.vocab.length + ' 条 · 数据生成：scripts/build_data.py · <span class="mono">bec-vantage-studio</span>';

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
