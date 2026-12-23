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

  /* 四张传感器卡的默认展示配置（纯展示，不属于数据）。
     场景可在 scenarios 里用 sensorMeta 覆盖单项（名称、量程）。 */
  var DEFAULT_SENSOR_META = [
    { key: 'temp',  name: '灶台温度',   unit: '℃',      max: 320, digits: 1 },
    { key: 'smoke', name: '烟雾浓度',   unit: '% obs/m', max: 2,   digits: 2 },
    { key: 'co',    name: '一氧化碳',   unit: 'ppm',    max: 120, digits: 0 },
    { key: 'flame', name: '火焰传感器', unit: '',       max: 1,   digits: 0, binary: true }
  ];

  function resolveSensorMeta(sc) {
    var over = (sc && sc.sensorMeta) || {};
    return DEFAULT_SENSOR_META.map(function (m) {
      var o = over[m.key] || {};
      return {
        key: m.key,
        name: o.name || m.name,
        unit: o.unit !== undefined ? o.unit : m.unit,
        max: o.max != null ? o.max : m.max,
        digits: o.digits != null ? o.digits : m.digits,
        binary: !!m.binary
      };
    });
  }

  /* docs/contracts.md 第 2 节 */
  var STATE_LABEL = {
    NORMAL:  '正常',
    WARNING: '预警',
    CONFIRM: '确认',
    EVAC:    '撤离',
    FAULT:   '故障'
  };

  var VISION_LABEL = {
    none: '无明火', smoke: '疑似烟雾', steam: '蒸汽', flame: '明火', uncertain: '不确定'
  };
  var CAMERA_INTERVAL = 800;
  var CAMERA_STATE_LABEL = {
    NORMAL: 'none',
    WARNING: 'smoke',
    CONFIRM: 'flame',
    EVAC: 'flame',
    FAULT: 'flame'
  };

  /* ---------- 运行时 ---------- */

  var scene = null;
  var scenes = [];         /* data/scenarios 里的全部场景 */
  var promptMap = {};      /* id -> prompt 对象，来自 data/prompts.json */
  var cameraImagesByLabel = {}; /* 视觉标签 -> data/perception/demo/ 下的示意照片 */

  var state = {
    t: 0,
    frameIndex: 0,
    frame: null,
    playing: false,
    started: false,
    events: [],
    log: [],               /* 全量事件，供 CSV 导出；events 只留最近 5 条给界面 */
    lastPromptId: null,
    voiceStatus: 'idle',   /* idle | playing | done | degraded */
    audioReady: false,     /* voice.js 是否已声明具备真实播放能力 */
    fsmOn: true,           /* ?fsm=off 可回退到「场景直驱」，见下方 USE_FSM */
    fsmState: 'NORMAL',
    fsmReason: '',
    currentPromptId: null,  /* 当前应显示/播报的 promptId，由状态机 + 场景映射决定 */
    vision: null,           /* 当前视觉结果：来自 Perception.predict 或场景脚本 */
    perceptionKey: null,    /* 感知结果缓存键：同一帧不重复推理 */
    sensorMeta: [],         /* 当前场景的传感器展示配置（见 resolveSensorMeta） */
    sceneIndex: 0,
    validation: null        /* 启动时契约校验结果 */
  };

  /* 特性开关（docs/contracts.md §8）：
     默认由 src/state.js 决定状态；现场若状态机出问题，加 ?fsm=off 立刻回到
     「状态直接读场景帧」的老路径，主流程照样能演完。这是降级，不是修复。 */
  var USE_FSM = (function () {
    var q = new URLSearchParams(location.search).get('fsm');
    return q !== 'off' && q !== '0';
  })();

  /* 故障注入开关（docs/TEST_REPORT.md §2）：本期视觉是模拟数据，没法真去拒摄像头，
     ?novision=1 把所有帧的 vision.available 强制置 false，用来验证「视觉挂了仍能跑」。 */
  var INJECT = {
    novision: new URLSearchParams(location.search).get('novision') === '1'
  };

  /* 感知模块接线（docs/perception-contract.md）：
     默认开：每个场景帧用 Perception.predict({sensors, image}) 实时算视觉结果，
     再喂给状态机与界面；?perception=off 回到读场景脚本里的 vision。
     ?perception=model 会额外加载 tf.min.js 与模型（需要真实图像源，见 enableModelMode）。 */
  var PERCEPTION = (function () {
    var q = new URLSearchParams(location.search).get('perception');
    return { on: q !== 'off' && q !== '0', mode: q === 'model' ? 'model' : 'rule' };
  })();

  var el = {};
  var sensorNodes = {};
  var visionCells = {};

  /* ============================================================
     零、数据校验（契约不是写着好看的）
     ============================================================ */

  var REQUIRED_PROMPT = ['id', 'state', 'text', 'audio', 'priority', 'repeatSec', 'expireSec'];

  function validateData(prompts, sceneDoc) {
    var bad = [];
    var ids = {};

    (prompts || []).forEach(function (p, i) {
      if (!p || typeof p !== 'object') { bad.push('prompts[' + i + '] 不是对象'); return; }
      var name = p.id || ('prompts[' + i + ']');
      REQUIRED_PROMPT.forEach(function (k) {
        if (p[k] === undefined || p[k] === null || p[k] === '') bad.push(name + ' 缺字段 ' + k);
      });
      if (p.state && !STATE_LABEL[p.state]) bad.push(name + ' 的 state 非法：' + p.state);
      if (p.id) ids[p.id] = true;
    });

    var frames = (sceneDoc && sceneDoc.scenes && sceneDoc.scenes[0] && sceneDoc.scenes[0].frames) || [];
    var lastAt = -1;
    frames.forEach(function (f, i) {
      if (f.at <= lastAt) bad.push('frames[' + i + '] 的 at 非升序（' + f.at + '）');
      lastAt = f.at;
      if (!STATE_LABEL[f.state]) bad.push('frames[' + i + '] 的 state 非法：' + f.state);
      if (f.promptId && !ids[f.promptId]) bad.push('frames[' + i + '] 引用了不存在的 promptId：' + f.promptId);
    });

    if (frames.length && frames[0].state !== 'NORMAL') bad.push('首帧必须是 NORMAL，实际 ' + frames[0].state);

    if (bad.length) {
      console.error('[data] 契约校验失败 ' + bad.length + ' 项（详见 docs/contracts.md）：\n  ' + bad.join('\n  '));
    } else {
      console.info('[data] 契约校验通过：' + (prompts || []).length + ' 条指令 / ' + frames.length + ' 帧');
    }
    return { ok: bad.length === 0, problems: bad };
  }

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
    ['app', 'sceneTabs', 'stateBadge', 'clock', 'camLabel', 'camTime',
     'visionBadge', 'visionInfo', 'instructionText', 'voicePill', 'cameraImg',
     'timeline', 'btnPlay', 'btnReset', 'btnExport'].forEach(function (id) {
      el[id] = document.getElementById(id);
    });
  }

  function buildCameraImages(manifest) {
    var map = {};
    (manifest || []).forEach(function (item) {
      if (!item || !item.src) return;
      var label = item.label || 'none';
      if (!map[label]) map[label] = [];
      map[label].push('data/perception/demo/' + item.src);
    });
    cameraImagesByLabel = map;
  }

  /* 主流程的视觉标签来自场景脚本；这里只换示意画面，不做模型推理。
     同一标签下的照片按演示时间轮换，暂停/重置/跳转都由 state.t 决定。 */
  function cameraSrcAt(frame, t) {
    var vision = state.vision || (frame && frame.vision);
    var label = (vision && vision.available && vision.label) ||
                CAMERA_STATE_LABEL[state.fsmState] || 'none';
    var list = cameraImagesByLabel[label] || cameraImagesByLabel.none;
    if (!list || !list.length) return null;
    return list[Math.floor(t / CAMERA_INTERVAL) % list.length];
  }

  /* ?perception=model：按需加载 tf.min.js → 模型 → 切到 model 模式。
     模型推理需要 frame.image；这里用摄像头区的 <img>（当前是示意画面/示意照片）。
     加载失败或没有图像时保持规则模式，不阻塞主流程。 */
  function enableModelMode() {
    if (!window.Perception) return;
    function loadModel() {
      window.Perception.loadModel('data/perception/model/tm/model.json').then(function () {
        window.Perception.setMode('model');
        state.perceptionKey = null;
        console.info('[perception] 模型模式已启用（输入：摄像头区图片）');
        if (state.frame) { recompute(); render(); }
      }).catch(function (e) {
        console.warn('[perception] 模型加载失败，保持规则模式：', e && e.message);
      });
    }
    if (window.tf) { loadModel(); return; }
    var sc = document.createElement('script');
    sc.src = 'data/perception/vendor/tf.min.js';
    sc.onload = loadModel;
    sc.onerror = function () { console.warn('[perception] tf.min.js 加载失败，保持规则模式'); };
    document.head.appendChild(sc);
  }

  function boot() {
    Promise.all([
      loadJSON('data/prompts.json'),
      loadJSON('data/scenarios-v0.1.json'),
      loadJSON('data/perception/demo/manifest.json').catch(function () { return []; })
    ]).then(function (res) {
      var promptList = res[0];
      var sceneDoc = res[1];

      promptList.forEach(function (p) { if (p && p.id) promptMap[p.id] = p; });
      buildCameraImages(res[2]);

      /* 契约字段校验：docs/contracts.md §5 说这些字段必填，代码就必须真的盯着。
         缺字段不会崩，只会静默变差（比如 priority 缺失 → 退化成 0 → 谁都能打断它），
         这种"看不出来的坏"比直接报错更危险，所以启动时吵一次。 */
      state.validation = validateData(promptList, sceneDoc);

      if (window.VoicePrompt) {
        window.VoicePrompt.init(promptList);
        /* 必须显式预热：init() 只登记清单，不建 Audio 对象。
           漏掉这一步，speak() 会一直以 not-preloaded 降级——有音频也播不出来。 */
        if (window.VoicePrompt.preload) window.VoicePrompt.preload();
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

      scenes = sceneDoc.scenes;

      /* 感知与模型：默认规则版；模型模式只在 ?perception=model 时加载 */
      if (window.Perception) {
        window.Perception.init({ modelUrl: 'data/perception/model/tm/model.json' });
        if (PERCEPTION.on && PERCEPTION.mode === 'model') enableModelMode();
      } else if (PERCEPTION.on) {
        console.warn('[ui] 未找到 Perception，视觉结果继续读场景脚本。');
      }

      /* 状态机：全项目唯一能决定 state 的地方 */
      if (window.ChuranFSM && USE_FSM) {
        window.ChuranFSM.init();
        state.fsmOn = true;
      } else {
        state.fsmOn = false;
        console.info('[ui] 状态机未启用（?fsm=off 或 state.js 未加载），状态改为直接读场景帧。');
      }

      buildSceneTabs(scenes);
      /* 彩排用：?scene=2 直接开第二个场景（1 起算，和界面上的顺序一致） */
      var qs = parseInt(new URLSearchParams(location.search).get('scene'), 10);
      var startIdx = (!isNaN(qs) && qs >= 1 && qs <= scenes.length) ? qs - 1 : 0;
      applyScene(startIdx);

      buildSensors(state.sensorMeta);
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

  function buildSensors(meta) {
    var host = document.getElementById('sensors');
    host.innerHTML = '';
    sensorNodes = {};
    (meta || state.sensorMeta).forEach(function (m) {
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
     二·五、场景切换
     ============================================================ */

  function buildSceneTabs(list) {
    if (!el.sceneTabs) return;
    el.sceneTabs.innerHTML = '';
    list.forEach(function (sc, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'scene-tab';
      b.textContent = sc.name;
      b.addEventListener('click', function () { switchScene(i); });
      el.sceneTabs.appendChild(b);
    });
  }

  /* 只换数据，不动状态机：boot 时用，切换时另有 switchScene 负责重置 */
  function applyScene(i) {
    state.sceneIndex = i;
    scene = scenes[i];
    state.sensorMeta = resolveSensorMeta(scene);
    state.frame = scene.frames[0];
    state.frameIndex = 0;
    state.t = 0;
    state.playing = false;
    state.started = false;
    state.events = [];
    state.log = [];
    state.lastPromptId = null;
    state.currentPromptId = null;
    state.voiceStatus = 'idle';
    state.vision = null;
    state.perceptionKey = null;
    if (el.sceneTabs) {
      Array.prototype.forEach.call(el.sceneTabs.children, function (b, n) {
        b.classList.toggle('is-active', n === i);
      });
    }
  }

  function switchScene(i) {
    if (!scenes.length || i === state.sceneIndex || !scenes[i]) return;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
    lastTs = 0;
    if (window.VoicePrompt) {
      if (window.VoicePrompt.stop) window.VoicePrompt.stop('scene-switch');
      if (window.VoicePrompt.resetState) window.VoicePrompt.resetState();
    }
    if (window.ChuranFSM && state.fsmOn) window.ChuranFSM.reset();
    warnedFrames = {};
    applyScene(i);
    buildSensors(state.sensorMeta);
    recompute();
    render();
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

    /* 10 字以内尽量单行（88→64 按实测收），超过 10 字折两行 76px。
       上限从 96 收到 88：右栏高度降到 730 后，96px 在红底上显得压。
       契约规定 text ≤12 字，现有五条都在 10 字以内，走单行。 */
    if (text.length <= 10) {
      var size = 88;
      while (size > 64 && textWidth(text, size) > avail) size -= 2;
      box.style.whiteSpace = 'nowrap';
      box.style.fontSize = size + 'px';
      box.textContent = text;
    } else {
      box.style.whiteSpace = 'normal';
      box.style.fontSize = '76px';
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

  var warnedFrames = {};

  /* 场景脚本里写死的视觉结果：Perception 不可用 / ?perception=off / 预测异常时兜底 */
  function scriptedVision(f) {
    return (f && f.vision) || { available: false, label: 'unavailable', confidence: 0, latency: 0 };
  }

  function recompute() {
    var idx = frameIndexAt(state.t);
    var prev = state.frameIndex;

    for (var i = Math.max(prev + 1, 0); i <= idx; i++) {
      var ev = scene.frames[i].event;
      if (ev) {
        var row = { at: scene.frames[i].at, level: ev.level, text: ev.text };
        state.events.push(row);
        state.log.push(row);       /* 全量另存一份，界面只显示 5 条，导出要全量 */
      }
    }
    if (state.events.length > MAX_EVENTS) {
      state.events = state.events.slice(-MAX_EVENTS);
    }

    state.frameIndex = idx;
    state.frame = scene.frames[idx];

    /* 状态由 src/state.js 决定；?fsm=off 时退回直读场景帧 */
    var f = state.frame;

    /* 感知 → 界面：视觉结果不再只读脚本，而是由 Perception.predict 按当前传感器
       （模型模式再加图像）算出来；同一帧结果缓存，避免 60fps 重复推理。 */
    var vis = scriptedVision(f);
    if (PERCEPTION.on && window.Perception) {
      try {
        var pKey = state.sceneIndex + '|' + state.frameIndex + '|' + PERCEPTION.mode + '|' +
                   (PERCEPTION.mode === 'model' && el.cameraImg ? el.cameraImg.src : '');
        if (state.perceptionKey === pKey && state.vision) {
          vis = state.vision;
        } else {
          var pr = window.Perception.predict({
            t_ms: state.t,
            sensors: f.sensors,
            image: PERCEPTION.mode === 'model' ? el.cameraImg : undefined
          });
          vis = {
            available: true,
            label: pr.label,
            confidence: pr.confidence,
            latency: Math.round(pr.latencyMs * 10) / 10,
            source: pr.source,
            reason: pr.reason
          };
          state.perceptionKey = pKey;
          state.vision = vis;
        }
      } catch (e) {
        console.warn('[perception] 预测失败，退回场景脚本 vision：', e && e.message);
        vis = scriptedVision(f);
      }
    }
    state.vision = vis;

    /* 故障注入：视觉强制失效，用于验证降级（docs/TEST_REPORT.md F2） */
    if (INJECT.novision) {
      vis = { available: false, label: 'unavailable', confidence: 0, latency: 0 };
      state.vision = vis;
    }

    if (state.fsmOn && window.ChuranFSM) {
      var r = window.ChuranFSM.ingest({ at: state.t, sensors: f.sensors, vision: vis });
      state.fsmState = r.state;
      state.fsmReason = r.reason;
      /* 不一致就报一次，不刷屏，也不改变渲染——测试时要看到它，演示时不许它捣乱 */
      if (r.state !== f.state && !warnedFrames[f.at]) {
        warnedFrames[f.at] = true;
        console.warn('[fsm] 与场景期望不一致 @' + f.at + 'ms：场景写 ' + f.state +
                     '，状态机判 ' + r.state + '（' + r.reason + '）');
      }
    } else {
      state.fsmState = f.state;
      state.fsmReason = '';
    }

    /* 状态 → 文案：场景自己声明了 promptByState 就用它（多场景必需），
       没声明的场景（油锅）沿用状态机里那张默认表，FAULT 永远走 fault_sys。 */
    var pid;
    if (state.fsmOn && window.ChuranFSM) {
      var smap = (scene && scene.promptByState) || null;
      pid = (smap && smap[state.fsmState]) || window.ChuranFSM.STATE_PROMPT[state.fsmState];
    } else {
      pid = f.promptId;
    }
    state.currentPromptId = pid || null;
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

  /* 跳到指定毫秒（彩排定位用；同时也是确定性测试的驱动入口）。
     不走 rAF，直接推进时间再重算一次，所以结果可复现。 */
  function seek(ms) {
    if (!scene) return state.fsmState;
    state.t = Math.max(0, Math.min(Number(ms) || 0, scene.duration));
    recompute();
    render();
    return state.fsmState;
  }

  function reset() {
    if (!scene) return;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
    lastTs = 0;
    if (window.VoicePrompt && window.VoicePrompt.resetState) window.VoicePrompt.resetState();
    if (window.ChuranFSM && state.fsmOn) window.ChuranFSM.reset();
    state.t = 0;
    state.frameIndex = 0;
    state.frame = scene.frames[0];
    state.playing = false;
    state.started = false;
    state.events = [];
    state.log = [];
    state.lastPromptId = null;
    state.voiceStatus = 'idle';
    state.fsmState = 'NORMAL';
    state.fsmReason = '';
    state.currentPromptId = null;
    state.vision = null;
    state.perceptionKey = null;
    warnedFrames = {};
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

  /* 导出文件的命名时间戳：20261209_2117 */
  function fmtStamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' +
           p(d.getHours()) + p(d.getMinutes());
  }

  /* ============================================================
     六之二、导出 CSV（docs/contracts.md §4）
     ------------------------------------------------------------
     两个来源分开标 source，绝不混：
       scenario = 场景作者写的剧情叙述
       fsm      = 状态机真发生的转移
     混在一列就分不清「人编的」和「机器发生的」，数据不能拿去写报告。
     ============================================================ */

  /* 生成 CSV 文本（纯函数，便于单独验证） */
  function buildCSV() {
    var rows = [];
    var lines = [];

    state.log.forEach(function (e) {
      lines.push({
        at: e.at,
        cells: [e.at, fmt(e.at), 'scenario', e.level, '', '', e.text]
      });
    });

    if (state.fsmOn && window.ChuranFSM) {
      window.ChuranFSM.trace().forEach(function (t) {
        /* reset 那条 from/to 都是 NORMAL，没有信息量，跳过 */
        if (t.reason === 'reset' && t.from === t.to) return;
        lines.push({
          at: t.at,
          cells: [Math.round(t.at), fmt(t.at), 'fsm', '', t.from || '', t.to || '', t.reason || '']
        });
      });
    }

    lines.sort(function (a, b) { return a.at - b.at; });

    rows.push(['time_ms', 'time', 'source', 'level', 'state_from', 'state_to', 'text']);
    lines.forEach(function (l) { rows.push(l.cells); });

    return '\ufeff' + rows.map(function (r) {          /* BOM：Excel 打开不乱码 */
      return r.map(function (c) {
        var s = String(c == null ? '' : c);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    }).join('\r\n');
  }

  function exportCSV() {
    var csv = buildCSV();
    var dataRows = csv.split('\r\n').length - 1;

    if (dataRows <= 0) {
      el.btnExport.textContent = '还没有数据';
      setTimeout(function () { el.btnExport.textContent = '导出 CSV（全量）'; }, 1500);
      return;
    }

    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'churan_log_' + fmtStamp() + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);

    el.btnExport.textContent = '已导出 ' + dataRows + ' 行';
    setTimeout(function () { el.btnExport.textContent = '导出 CSV（全量）'; }, 2000);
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
    var st = state.fsmState || f.state;

    el.app.dataset.state = st;
    el.stateBadge.textContent = STATE_LABEL[st] || st;
    el.clock.textContent = fmt(state.t);
    el.camLabel.textContent = scene.camera;
    el.camTime.textContent = fmt(state.t);
    var camSrc = cameraSrcAt(state.frame, state.t);
    if (el.cameraImg && camSrc && el.cameraImg.getAttribute('src') !== camSrc) {
      el.cameraImg.src = camSrc;
    }

    /* 底：传感器（配置随场景变，见 resolveSensorMeta） */
    state.sensorMeta.forEach(function (m) {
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
    var vis = state.vision || f.vision;
    el.visionBadge.textContent = vis.available ? (VISION_LABEL[vis.label] || '—') : '视觉不可用';
    el.visionBadge.classList.toggle('hit', !!vis.available && vis.label === 'flame');

    visionCells.label.textContent = vis.available ? (VISION_LABEL[vis.label] || '—') : '不可用';
    visionCells.confidence.textContent = vis.available ? Math.round(vis.confidence * 100) + '%' : '—';
    visionCells.latency.textContent = vis.available ? (vis.latency < 1 ? '<1 ms' : vis.latency + ' ms') : '—';
    var srcText = vis.source === 'rule' ? '规则判定'
                : vis.source === 'fallback' ? '规则回退'
                : '本地推理';
    visionCells.unit.textContent = vis.available ? srcText : '未连接';
    ['label', 'confidence', 'latency', 'unit'].forEach(function (k) {
      visionCells[k].classList.toggle('mute', !vis.available);
    });

    /* 右：大字指令。必须用状态机给出的 promptId，不能用场景帧上的。
       否则转 FAULT 以后徽章写着「故障」，大字却还在喊「马上撤离」——自相矛盾。 */
    renderInstruction(state.currentPromptId ? promptMap[state.currentPromptId] : null);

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
    if (el.btnExport) el.btnExport.addEventListener('click', exportCSV);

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
      /* 数字键切换场景，现场比点按钮稳 */
      if (e.key === '1' || e.key === '2') {
        switchScene(parseInt(e.key, 10) - 1);
      }
    });
  }

  /* 把 1920×1080 的设计稿整体等比缩放到视口：小屏缩小、大屏放大，居中显示。
     布局始终按 1920 逻辑像素渲染，只有 #app 的 transform 随视口变化；
     16:9 的投影/大屏会正好铺满；比例不同时等比留边，不裁切不变形。 */
  function fitToWindow() {
    var app = document.getElementById('app');
    if (!app) return;
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var s = Math.min(vw / 1920, vh / 1080);
    if (!isFinite(s) || s <= 0) return;
    app.style.transform = 'translate(-50%, -50%) scale(' + s + ')';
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
    seek: seek,
    render: render,
    prompts: promptMap,
    exportCSV: exportCSV,
    buildCSV: buildCSV,
    fsm: window.ChuranFSM || null,
    perception: window.Perception || null,
    get validation() { return state.validation; },
    /* 用 getter：fsmOn 在 boot() 的异步回调里才会定稿，值拷贝会永远读到初始的 true */
    get fsmOn() { return state.fsmOn; }
  };
})();
