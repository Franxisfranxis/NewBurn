/* ============================================================
   state.js — 有限状态机（FSM）· 集成与节奏
   ------------------------------------------------------------
   契约：docs/contracts.md 第 3 节（state 结构）、第 2 节（promptId 映射）

   铁律（说明书 §3、阶段 2 卡片）：
     1. 全项目只有本文件能决定 state。界面、语音、感知都只能读，不能写。
     2. 不碰 DOM、不播音频、不读文件。纯函数式推进，方便测试页直接跑。
     3. 升级逐级推进，不跳级；降级必须滞回 + 保持时间，防抖动。
     4. 故障锁存，高危传感器撤离优先，只有 reset() 清除锁存。

   用法：
     ChuranFSM.init();                                   // 可选传阈值
     var r = ChuranFSM.ingest({ sensors: {...}, vision: {...} });
     r.state   // 'NORMAL' | 'WARNING' | 'CONFIRM' | 'EVAC' | 'FAULT'
     ChuranFSM.reset();
   ============================================================ */

(function (global) {
  'use strict';

  /* ---------- 默认阈值 ----------
     对齐 data/scenarios-v0.1.json 的量纲（temp ℃、smoke % obs/m、co ppm）。
     ⚠️ 与 src/perception.js 的 DEFAULTS（tempWarn 240、smokeWarn 3.0）不一致，
        已在 docs/contracts.md §7「已知冲突」登记，等感知确认后统一。
        在统一之前，以本文件的阈值为准，因为场景数据是按这一档造的。 */
  var DEFAULTS = {
    /* 预警：任一条件成立 */
    warn: { temp: 40, smoke: 0.06, co: 2, visionLabel: 'smoke' },
    /* 确认：明火已存在 */
    confirm: { temp: 120, visionConf: 0.70, flameSensor: true },
    /* 撤离：视觉高置信 + 高温，两个都要 */
    evac: { temp: 200, visionConf: 0.90, smoke: 1.0, co: 40 },
    /* 降级：全部低于回落线，且持续 downgradeHoldMs */
    recover: { temp: 35, smoke: 0.04, co: 1 },
    downgradeHoldMs: 8000,
    /* 每级至少停留时间，防锯齿 */
    minDwellMs: 2000,
    /* 视觉不可用持续多久判 FAULT */
    faultAfterMs: 3000,
    /* 级联推进上限，防配置错误导致死循环 */
    maxSteps: 5
  };

  /* 等级槽位：数值越大越紧急。FAULT 不在序列里，单独处理。 */
  var RANK = { NORMAL: 0, WARNING: 1, CONFIRM: 2, EVAC: 3 };

  /* 状态 → promptId。与 data/prompts.json 的 state 字段一一对应。 */
  var STATE_PROMPT = {
    NORMAL: null,
    WARNING: 'warn_oil',
    CONFIRM: 'confirm_oil',
    EVAC: 'evac_now',
    FAULT: 'fault_sys'
  };

  var cfg = null;
  var rt = null;

  function nowMs() {
    if (global.performance && global.performance.now) return global.performance.now();
    return Date.now();
  }

  function num(v, dflt) {
    var n = Number(v);
    return isFinite(n) ? n : dflt;
  }

  function merge(base, patch) {
    var out = {}, k, kk;
    for (k in base) {
      if (!Object.prototype.hasOwnProperty.call(base, k)) continue;
      if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
        out[k] = merge(base[k], (patch && patch[k]) || {});
        for (kk in (patch && patch[k]) || {}) {
          if (Object.prototype.hasOwnProperty.call(patch[k], kk) && !(kk in out[k])) out[k][kk] = patch[k][kk];
        }
      } else {
        out[k] = (patch && Object.prototype.hasOwnProperty.call(patch, k)) ? patch[k] : base[k];
      }
    }
    for (k in (patch || {})) {
      if (Object.prototype.hasOwnProperty.call(patch, k) && !(k in out)) out[k] = patch[k];
    }
    return out;
  }

  function blankRuntime() {
    return {
      state: 'NORMAL',
      started: false,     // 第一次 ingest 时用「输入时间」对齐时钟，见 resolveNow()
      enteredAt: 0,
      lastAt: null,       // 上一次输入的时间戳（同一时钟域）
      visionDownSince: null,
      recoverSince: null,
      faultLatched: false,
      evacLatched: false,
      trace: [],          // 完整状态轨迹，供 tests.html 断言与复盘
      lastReason: 'init'
    };
  }

  /* 时间基准必须与输入同源：
     场景帧的 at 是「相对场景起点的毫秒数」，而 performance.now() 是页面绝对时钟。
     两者混用会让 minDwellMs / faultAfterMs 变成负数，状态机直接卡死。
     规则：传了 at 就用 at；没传就沿用上一次 at；都没有才退回真实时钟。 */
  function resolveNow(input) {
    if (input && input.at != null && isFinite(input.at)) {
      var t = Math.max(0, num(input.at, 0));
      rt.lastAt = t;
      return t;
    }
    if (rt.lastAt != null) return rt.lastAt;
    return nowMs();
  }

  /* ---------- 单帧评估：算出「这一帧理论上应该在哪个状态」 ---------- */

  function evaluate(sensors, vision) {
    var s = sensors || {};
    var v = vision || {};
    var visOK = v.available !== false;
    var visLabel = visOK ? String(v.label || 'none') : 'unavailable';
    var conf = num(v.confidence, 0);

    var temp = num(s.temp, 0);
    var smoke = num(s.smoke, 0);
    var co = num(s.co, 0);
    var flame = num(s.flame, 0);

    /* 撤离：视觉高置信确认明火 且 温度已越过撤离线；
       或传感器两路同时越线（视觉失效时的兜底）。 */
    var evacByVision = visOK && visLabel === 'flame' && conf >= cfg.evac.visionConf && temp >= cfg.evac.temp;
    var evacBySensor = temp >= cfg.evac.temp && (smoke >= cfg.evac.smoke || co >= cfg.evac.co);
    if (evacByVision || evacBySensor) {
      return { target: 'EVAC', sensorEvac: evacBySensor, reason: evacBySensor ? 'sensor-高温+烟/co' : 'vision-flame+高温' };
    }

    /* 确认：明火已成立 */
    var confirmBySensor = cfg.confirm.flameSensor && flame === 1;
    var confirmByVision = visOK && visLabel === 'flame' && conf >= cfg.confirm.visionConf;
    var confirmByTemp = temp >= cfg.confirm.temp;
    if (confirmBySensor || confirmByVision || confirmByTemp) {
      return { target: 'CONFIRM', reason: confirmBySensor ? '火焰传感器' : (confirmByVision ? '视觉明火' : '高温') };
    }

    /* 预警：任一路超线 */
    var warn = false, why = '';
    if (temp >= cfg.warn.temp) { warn = true; why = '温度'; }
    else if (smoke >= cfg.warn.smoke) { warn = true; why = '烟雾'; }
    else if (co >= cfg.warn.co) { warn = true; why = 'co'; }
    else if (visOK && visLabel === cfg.warn.visionLabel) { warn = true; why = '视觉烟雾'; }
    if (warn) return { target: 'WARNING', reason: why };

    return { target: 'NORMAL', reason: '全部回落' };
  }

  /* ---------- 一次推进：处理级联、滞回、保持时间 ---------- */

  function step(now, sensors, vision) {
    var cur = rt.state;
    var steps = [];

    /* 视觉失效判定；高危传感器撤离优先于故障字幕。 */
    var ev = evaluate(sensors, vision);
    if (ev.sensorEvac) rt.evacLatched = true;
    var visDown = vision && vision.available === false;
    if (visDown) {
      if (rt.visionDownSince == null) rt.visionDownSince = now;
      if (now - rt.visionDownSince >= cfg.faultAfterMs) rt.faultLatched = true;
    } else {
      rt.visionDownSince = null;
    }

    if (cur === 'EVAC' && rt.faultLatched) rt.evacLatched = true;
    if (cur === 'EVAC' && rt.evacLatched) return { state: cur, steps: steps, reason: 'evac-locked' };
    /* FAULT 不属于等级序列，单独处理进出；普通状态仍逐级升到 EVAC。 */
    if (cur === 'FAULT' || (rt.faultLatched && !rt.evacLatched)) {
      var alarm = rt.evacLatched ? 'EVAC' : 'FAULT';
      if (cur === alarm) return { state: cur, steps: steps, reason: 'fault-locked' };
      rt.state = alarm;
      rt.enteredAt = now;
      rt.lastReason = rt.evacLatched ? ev.reason : '视觉持续不可用 ' + Math.round(now - rt.visionDownSince) + 'ms';
      steps.push({ at: now, from: cur, to: alarm, reason: rt.lastReason });
      return { state: alarm, steps: steps, reason: rt.lastReason };
    }
    var target = rt.evacLatched ? 'EVAC' : ev.target;

    /* 降级需同时满足两关：① 三级全部回落；② 观察窗够长；③ 本级已停留够久。
       升级不加任何延迟——报警晚一拍就是安全问题，宁可快也不能慢。 */
    var wantDown = RANK[target] < RANK[cur];
    if (wantDown) {
      var fullyRecovered =
        !visDown && sensors && Number.isFinite(sensors.temp) && sensors.temp < cfg.recover.temp &&
        Number.isFinite(sensors.smoke) && sensors.smoke < cfg.recover.smoke &&
        Number.isFinite(sensors.co) && sensors.co < cfg.recover.co && sensors.flame === 0;
      if (!fullyRecovered) {
        rt.recoverSince = null;
        return { state: cur, steps: steps, reason: '单路回落但未全回落，保持' + cur };
      }
      if (rt.recoverSince == null) rt.recoverSince = now;
      if (now - rt.recoverSince < cfg.downgradeHoldMs) {
        return { state: cur, steps: steps, reason: '回落观察中' };
      }
      if (now - rt.enteredAt < cfg.minDwellMs) {
        return { state: cur, steps: steps, reason: '降级停留时间不足' };
      }
    } else {
      rt.recoverSince = null;
    }

    /* 逐级推进，不跳级 */
    var guard = 0;
    while (rt.state !== target && guard++ < cfg.maxSteps) {
      var from = rt.state;
      var next;
      if (RANK[target] > RANK[from]) next = rankUp(from);
      else next = rankDown(from);
      if (!next || next === from) break;

      rt.state = next;
      rt.enteredAt = now;
      rt.lastReason = ev.reason;
      steps.push({ at: now, from: from, to: next, reason: ev.reason });
    }

    return { state: rt.state, steps: steps, reason: ev.reason };
  }

  function rankUp(s) {
    if (s === 'NORMAL') return 'WARNING';
    if (s === 'WARNING') return 'CONFIRM';
    if (s === 'CONFIRM') return 'EVAC';
    return null;
  }

  function rankDown(s) {
    if (s === 'EVAC') return 'CONFIRM';
    if (s === 'CONFIRM') return 'WARNING';
    if (s === 'WARNING') return 'NORMAL';
    return null;
  }

  /* ---------- 对外接口 ---------- */

  function init(opts) {
    cfg = merge(DEFAULTS, (opts && opts.thresholds) || opts || {});
    rt = blankRuntime();
    return cfg;
  }

  function ensure() {
    if (!cfg) init();
    if (!rt) rt = blankRuntime();
  }

  /**
   * 喂一帧。
   * @param {Object} input { at?, sensors:{temp,smoke,co,flame}, vision:{available,label,confidence} }
   * @returns {{state:string, prev:string, changed:boolean, promptId:string|null, reason:string, steps:Array}}
   */
  function ingest(input) {
    ensure();
    input = input || {};
    var now = resolveNow(input);

    /* 首帧：把 enteredAt 对齐到输入时钟，否则第一次 minDwell 判断会是负数 */
    if (!rt.started) {
      rt.started = true;
      rt.enteredAt = now;
    }

    var prev = rt.state;

    var res = step(now, input.sensors, input.vision);

    if (res.steps.length) {
      for (var i = 0; i < res.steps.length; i++) {
        rt.trace.push(res.steps[i]);
        if (global.console && console.info) {
          console.info('[fsm]', fmtMs(res.steps[i].at), res.steps[i].from, '→', res.steps[i].to, '｜', res.steps[i].reason);
        }
      }
    }

    return {
      state: rt.state,
      prev: prev,
      changed: rt.state !== prev,
      faultLatched: rt.faultLatched,
      promptId: STATE_PROMPT[rt.state] || null,
      reason: res.reason,
      steps: res.steps
    };
  }

  /* 便捷：直接喂场景帧（字段名与 scenarios-*.json 对齐） */
  function feedFrame(frame) {
    if (!frame) return current();
    return ingest({ at: frame.at, sensors: frame.sensors, vision: frame.vision });
  }

  function current() {
    ensure();
    return {
      state: rt.state,
      promptId: STATE_PROMPT[rt.state] || null,
      reason: rt.lastReason,
      faultLatched: rt.faultLatched,
      enteredAt: rt.enteredAt
    };
  }

  function reset() {
    var cfgKeep = cfg;
    var lastAt = rt ? rt.lastAt : null;
    rt = blankRuntime();
    cfg = cfgKeep;
    rt.lastAt = lastAt;
    rt.trace.push({ at: lastAt || 0, from: 'NORMAL', to: 'NORMAL', reason: 'reset' });
    return current();
  }

  function trace() {
    ensure();
    return rt.trace.slice();
  }

  function config() {
    ensure();
    return cfg;
  }

  function fmtMs(ms) {
    var s = Math.max(0, Math.floor(num(ms, 0) / 1000));
    return (s < 10 ? '0' : '') + Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
  }

  global.ChuranFSM = {
    init: init,
    ingest: ingest,
    feedFrame: feedFrame,
    current: current,
    reset: reset,
    trace: trace,
    config: config,
    /* 常量暴露给测试页与文档校对 */
    STATES: ['NORMAL', 'WARNING', 'CONFIRM', 'EVAC', 'FAULT'],
    RANK: RANK,
    STATE_PROMPT: STATE_PROMPT
  };
})(window);
