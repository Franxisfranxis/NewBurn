/* ============================================================
   初燃 · 界面与可视化（P0 演示屏）
   ------------------------------------------------------------
   边界（docs/contracts.md、岗位说明书 §1.3）：
     - 本文件的职责：把 state / frame / prompt / event 渲染成五区
     - 语音由 src/voice.js（指令与语音）负责，这里只调 speak() 并显示状态
     - 状态名、promptId、文案全部来自 data/*.json，不在代码里写死

   铁律：只有 render() 能写 DOM。
        任何事件只改 state，然后调一次 render()。
   ============================================================ */

(function () {
  'use strict';

  /* ---------- 常量：UI 侧的展示配置 ---------- */

  var MAX_EVENTS = 5;

  /* 左栏四张传感器卡（纯展示配置，不属于数据） */
  var SENSOR_META = [
    { key: 'temp',  name: '灶台温度',   unit: '℃',      max: 320, digits: 1 },
    { key: 'smoke', name: '烟雾浓度',   unit: '% obs/m', max: 2,   digits: 2 },
    { key: 'co',    name: '一氧化碳',   unit: 'ppm',    max: 120, digits: 0 },
    { key: 'flame', name: '火焰传感器', unit: '',       max: 1,   digits: 0, binary: true }
  ];

  /* docs/contracts.md 第 2 节 */
  var STATE_LABEL = {
    NORMAL:  '正常',
    WARNING: '预警',
    CONFIRM: '确认',
    EVAC:    '撤离',
    FAULT:   '故障'
  };

  var VISION_LABEL = { none: '无明火', smoke: '疑似烟雾', flame: '明火' };

  /* ---------- 运行时 ---------- */

  var scene = null;
  var promptMap = {};      /* id -> prompt 对象，来自 data/prompts.json */

  var state = {
    t: 0,
    frameIndex: 0,
    frame: null,
    playing: false,
    started: false,
    events: [],
    lastPromptId: null,
    voiceStatus: 'idle',   /* idle | playing | done | degraded */
    audioReady: false      /* voice.js 是否已声明具备真实播放能力 */
  };

  var el = {};
  var sensorNodes = {};
  var visionCells = {};

  /* ============================================================
     一、启动
     ============================================================ */

  function loadJSON(path) {
    return fetch(path, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error(path + ' 返回 ' + r.status);
      return r.json();
    });
  }

  function showBootError(err) {
    var isFile = location.protocol === 'file:';
    var box = document.createElement('div');
    box.className = 'boot-error';
    if (isFile) {
      box.innerHTML =
        '<h1>需要用本地服务器打开</h1>' +
        '<p>直接双击 index.html 时，浏览器会拦截读取 <code>data/*.json</code>，页面拿不到数据。</p>' +
        '<p>办法一：VS Code 里右键 index.html → Open with Live Server<br>' +
        '办法二：双击本目录下的 <code>start.bat</code></p>';
    } else {
      box.innerHTML =
        '<h1>数据加载失败</h1>' +
        '<p>' + (err && err.message ? err.message : '未知错误') + '</p>' +
        '<p>确认 <code>data/prompts.json</code> 与 <code>data/scenarios-v0.1.json</code> 存在。</p>';
    }
    document.body.appendChild(box);
  }

  function cacheDom() {
    ['app', 'sceneName', 'stateBadge', 'clock', 'camLabel', 'camTime',
     'visionBadge', 'visionInfo', 'instructionText', 'voicePill',
     'timeline', 'btnPlay', 'btnReset'].forEach(function (id) {
      el[id] = document.getElementById(id);
    });
  }

  function boot() {
    Promise.all([
      loadJSON('data/prompts.json'),
      loadJSON('data/scenarios-v0.1.json')
    ]).then(function (res) {
      var promptList = res[0];
      var sceneDoc = res[1];

      promptList.forEach(function (p) { if (p && p.id) promptMap[p.id] = p; });

      if (window.VoicePrompt) {
        window.VoicePrompt.init(promptList);
    if (window.VoicePrompt && window.VoicePrompt.preload) window.VoicePrompt.preload();
        /* 约定：voice.js 完成阶段 4（真实播放）后声明 capabilities.audio = true，
           界面会自动从「静音 · 待接入」切换到正常的播报状态。 */
        state.audioReady = !!(window.VoicePrompt.capabilities &&
                              window.VoicePrompt.capabilities.audio);
      } else {
        console.warn('[ui] 未找到 VoicePrompt，语音模块没加载？');
      }
      if (!state.audioReady) {
        console.info('[ui] voice.js 尚未声明 capabilities.audio，界面按「无音频」处理，只显示状态。');
      }

      scene = sceneDoc.scenes[0];
      state.frame = scene.frames[0];

      buildSensors();
      buildVisionCells();
      bindVoiceEvents();

      var jump = parseInt(new URLSearchParams(location.search).get('t'), 10);
      if (!isNaN(jump)) state.t = Math.max(0, Math.min(jump, scene.duration));

      recompute();
      render();
      fitToWindow();
      window.addEventListener('resize', fitToWindow);
    }).catch(showBootError);
  }

  /* ============================================================
     二、静态骨架
     ============================================================ */

  function buildSensors() {
    var host = document.getElementById('sensors');
    host.innerHTML = '';
    SENSOR_META.forEach(function (m) {
      var root = document.createElement('div');
      root.className = 'sensor';

      var name = document.createElement('div');
      name.className = 'sensor-name';
      name.textContent = m.name;

      var row = document.createElement('div');
      row.className = 'sensor-row';
      var val = document.createElement('span');
      val.className = 'sensor-val';
      val.textContent = '--';
      var unit = document.createElement('span');
      unit.className = 'sensor-unit';
      unit.textContent = m.unit;
      row.appendChild(val);
      row.appendChild(unit);

      var bar = document.createElement('div');
      bar.className = 'sensor-bar';
      var fill = document.createElement('i');
      bar.appendChild(fill);

      root.appendChild(name);
      root.appendChild(row);
      root.appendChild(bar);
      host.appendChild(root);

      sensorNodes[m.key] = { root: root, val: val, unit: unit, fill: fill };
    });
  }

  function buildVisionCells() {
    var defs = [
      { key: 'label', name: '视觉判断' },
      { key: 'confidence', name: '置信度' },
      { key: 'latency', name: '推理延迟' },
      { key: 'unit', name: '推理单元' }
    ];
    el.visionInfo.innerHTML = '';
    defs.forEach(function (d) {
      var cell = document.createElement('div');
      cell.className = 'vcell';
      var k = document.createElement('div');
      k.className = 'vcell-k';
      k.textContent = d.name;
      var v = document.createElement('div');
      v.className = 'vcell-v';
      v.textContent = '--';
      cell.appendChild(k);
      cell.appendChild(v);
      el.visionInfo.appendChild(cell);
      visionCells[d.key] = v;
    });
  }

  /* ============================================================
     三、大字指令：字号自适应
     ============================================================ */

  var FONT_STACK = '"Source Han Sans SC","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif';

  /* 实测宽度的探针必须挂在 <html> 上：body 被 fitToWindow 加过 transform，
     getBoundingClientRect 会返回缩放后的视觉尺寸，字号就会算小。 */
  var probe = document.createElement('span');
  probe.style.cssText =
    'position:absolute;left:-99999px;top:0;visibility:hidden;white-space:nowrap;' +
    'font-weight:700;letter-spacing:2px;font-family:' + FONT_STACK;

  function textWidth(text, size) {
    probe.style.fontSize = size + 'px';
    probe.textContent = text;
    return probe.getBoundingClientRect().width;
  }

  /* 长句在逗号处断行，不要把词切开 */
  function breakAtComma(text) {
    var idxs = [];
    var i = -1;
    while ((i = text.indexOf('，', i + 1)) !== -1) idxs.push(i + 1);
    if (!idxs.length) return null;
    var mid = text.length / 2;
    var best = idxs[0];
    idxs.forEach(function (p) {
      if (Math.abs(p - mid) < Math.abs(best - mid)) best = p;
    });
    return text.slice(0, best) + '<br>' + text.slice(best);
  }

  var lastInstr = '';

  function renderInstruction(p) {
    var text = p ? p.text : '待机中';
    if (text === lastInstr) return;
    lastInstr = text;

    var box = el.instructionText;
    /* 留 6% 余量：一是排版不贴边，二是教室电脑字体略宽时不至于溢出被裁 */
    var avail = box.clientWidth * 0.94;

    /* 10 字以内尽量单行（96→64 按实测收），超过 10 字折两行 80px。
       契约规定 text ≤12 字，现有四条都在 9 字以内，走单行。 */
    if (text.length <= 10) {
      var size = 96;
      while (size > 64 && textWidth(text, size) > avail) size -= 2;
      box.style.whiteSpace = 'nowrap';
      box.style.fontSize = size + 'px';
      box.textContent = text;
    } else {
      box.style.whiteSpace = 'normal';
      box.style.fontSize = '80px';
      box.innerHTML = breakAtComma(text) || text;
    }
  }

  /* ============================================================
     四、语音：只调用，不实现
     ============================================================ */

  function bindVoiceEvents() {
    window.addEventListener('voice:play', function () {
      state.voiceStatus = 'playing';
      render();
    });
    window.addEventListener('voice:end', function () {
      state.voiceStatus = 'done';
      render();
    });
    window.addEventListener('voice:degraded', function (e) {
      state.voiceStatus = 'degraded';
      console.warn('[ui] 语音降级：', e && e.detail);
      render();
    });
  }

  function speak(promptId) {
    if (!window.VoicePrompt) {
      state.voiceStatus = 'degraded';
      return;
    }
    /* repeatSec / expireSec / priority / 打断，全部由 voice.js 判定，
       这里拿到 false 也不代表出错，只是"这次不该播"。 */
    window.VoicePrompt.speak(promptId);
  }

  /* ============================================================
     五、播放器
     ============================================================ */

  var rafId = null;
  var lastTs = 0;

  function frameIndexAt(t) {
    var idx = 0;
    for (var i = 0; i < scene.frames.length; i++) {
      if (t >= scene.frames[i].at) idx = i;
    }
    return idx;
  }

  function recompute() {
    var idx = frameIndexAt(state.t);
    var prev = state.frameIndex;

    for (var i = Math.max(prev + 1, 0); i <= idx; i++) {
      var ev = scene.frames[i].event;
      if (ev) {
        state.events.push({ at: scene.frames[i].at, level: ev.level, text: ev.text });
      }
    }
    if (state.events.length > MAX_EVENTS) {
      state.events = state.events.slice(-MAX_EVENTS);
    }

    state.frameIndex = idx;
    state.frame = scene.frames[idx];

    var pid = state.frame.promptId;
    if (pid && pid !== state.lastPromptId) {
      state.lastPromptId = pid;
      speak(pid);
    }
  }

  function tick(ts) {
    if (!state.playing) return;
    if (!lastTs) lastTs = ts;
    state.t += ts - lastTs;
    lastTs = ts;

    if (state.t >= scene.duration) {
      state.t = scene.duration;
      state.playing = false;
    }

    recompute();
    render();

    if (state.playing) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
      lastTs = 0;
    }
  }

  function play() {
    if (!scene) return;
    if (state.t >= scene.duration) reset();
    /* 用户手势里解锁自动播放策略，交给 voice.js 记 */
    if (window.VoicePrompt && window.VoicePrompt.unlock) window.VoicePrompt.unlock();
    state.playing = true;
    state.started = true;
    lastTs = 0;
    if (!rafId) rafId = requestAnimationFrame(tick);
    render();
  }

  function pause() {
    if (!scene) return;
    state.playing = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
    lastTs = 0;
    render();
  }

  function reset() {
    if (!scene) return;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
    lastTs = 0;
    if (window.VoicePrompt && window.VoicePrompt.resetState) window.VoicePrompt.resetState();
    state.t = 0;
    state.frameIndex = 0;
    state.frame = scene.frames[0];
    state.playing = false;
    state.started = false;
    state.events = [];
    state.lastPromptId = null;
    state.voiceStatus = 'idle';
    render();
  }

  /* ============================================================
     六、唯一写 DOM 的地方
     ============================================================ */

  function fmt(ms) {
    var s = Math.floor(ms / 1000);
    var m = Math.floor(s / 60);
    s = s % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function voiceLabel() {
    if (!state.audioReady) return { text: '静音 · 待接入', muted: true };
    var t = {
      idle: '未播报',
      playing: '正在播报',
      done: '已播报',
      degraded: '播报失败 · 请看大字'
    }[state.voiceStatus] || '未播报';
    return { text: t, muted: state.voiceStatus === 'idle' };
  }

  function render() {
    if (!state.frame) return;
    var f = state.frame;
    var st = f.state;

    el.app.dataset.state = st;
    el.stateBadge.textContent = STATE_LABEL[st] || st;
    el.sceneName.textContent = scene.name;
    el.clock.textContent = fmt(state.t);
    el.camLabel.textContent = scene.camera;
    el.camTime.textContent = fmt(state.t);

    /* 左：传感器 */
    SENSOR_META.forEach(function (m) {
      var n = sensorNodes[m.key];
      var v = f.sensors[m.key];
      if (m.binary) {
        n.val.textContent = v ? '有' : '无';
        n.fill.style.width = v ? '100%' : '0%';
        n.root.classList.toggle('hot', !!v);
      } else {
        n.val.textContent = Number(v).toFixed(m.digits);
        n.fill.style.width = Math.min(100, (v / m.max) * 100) + '%';
        n.root.classList.toggle('hot', v / m.max > 0.55);
      }
    });

    /* 中：视觉 */
    var vis = f.vision;
    el.visionBadge.textContent = vis.available ? (VISION_LABEL[vis.label] || '—') : '视觉不可用';
    el.visionBadge.classList.toggle('hit', !!vis.available && vis.label === 'flame');

    visionCells.label.textContent = vis.available ? (VISION_LABEL[vis.label] || '—') : '不可用';
    visionCells.confidence.textContent = vis.available ? Math.round(vis.confidence * 100) + '%' : '—';
    visionCells.latency.textContent = vis.available ? vis.latency + ' ms' : '—';
    visionCells.unit.textContent = vis.available ? '本地推理' : '未连接';
    ['label', 'confidence', 'latency', 'unit'].forEach(function (k) {
      visionCells[k].classList.toggle('mute', !vis.available);
    });

    /* 右：大字指令 */
    renderInstruction(f.promptId ? promptMap[f.promptId] : null);

    /* 语音状态 */
    var v = voiceLabel();
    el.voicePill.textContent = v.text;
    el.voicePill.classList.toggle('muted', v.muted);

    /* 底：事件时间线 */
    if (!state.events.length) {
      el.timeline.innerHTML = '<div class="ev-empty">演示开始后，事件会出现在这里</div>';
    } else {
      el.timeline.innerHTML = state.events.map(function (e) {
        return '<div class="ev lv-' + e.level + '">' +
                 '<div class="ev-time">' + fmt(e.at) + '</div>' +
                 '<div class="ev-text">' + e.text + '</div>' +
               '</div>';
      }).join('');
    }

    el.btnPlay.textContent = state.playing ? '暂停' : (state.started ? '继续' : '开始演示');
  }

  /* ============================================================
     七、事件绑定
     ============================================================ */

  function bindControls() {
    el.btnPlay.addEventListener('click', function () {
      if (state.playing) pause(); else play();
    });
    el.btnReset.addEventListener('click', reset);

    document.addEventListener('keydown', function (e) {
      if (e.code === 'Space') {
        e.preventDefault();
        if (state.playing) pause(); else play();
      }
      if (e.key === 'r' || e.key === 'R') reset();
      if (e.key === 'f' || e.key === 'F') {
        if (!document.fullscreenElement) document.documentElement.requestFullscreen();
        else document.exitFullscreen();
      }
    });
  }

  /* 窗口比 1920 窄时整体等比缩小，只是「看得全」；
     布局仍是 1920 逻辑像素，投影上 scale = 1 完全一致。 */
  function fitToWindow() {
    var s = Math.min(window.innerWidth / 1920, 1);
    document.body.style.transformOrigin = 'top left';
    document.body.style.transform = s < 1 ? 'scale(' + s + ')' : 'none';
  }

  /* ============================================================
     八、入口
     ============================================================ */

  document.documentElement.appendChild(probe);
  cacheDom();
  bindControls();
  boot();

  window.__churan = {
    state: state,
    play: play,
    pause: pause,
    reset: reset,
    render: render,
    prompts: promptMap
  };
})();
