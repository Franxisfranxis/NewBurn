/* perception.js — 感知与模型模块
 * 契约：docs/perception-contract.md
 * 阈值口径：与 src/state.js 一致（temp ℃ / smoke % obs/m / co ppm / flame 0|1）
 * 模式：rule（规则版）/ model（TF.js 模型）/ fallback
 * 模型：data/perception/model/tm/{model.json, weights.bin, metadata.json}
 */
(function (global) {
  'use strict';

  /* 阈值与 state.js §默认阈值 对齐，2026-12-13 统一 */
  var DEFAULTS = {
    tempWarn: 40,        // ℃
    smokeWarn: 0.06,     // % obs/m
    coWarn: 2,           // ppm
    confirmTemp: 120,    // ℃
    evacTemp: 200,       // ℃
    evacSmoke: 1.0,
    evacCo: 40,
    confMin: 0.50,       // 低于此值 → uncertain
    confConfirm: 0.70,
    confEvac: 0.90,
    modelUrl: 'data/perception/model/tm/model.json',
    imageSize: 224
  };

  var state = {
    mode: 'rule',
    ready: false,
    opts: {},
    model: null,
    labels: [],
    modelError: null,
    lastResult: null
  };

  function nowMs() {
    return (global.performance && global.performance.now) ? global.performance.now() : Date.now();
  }
  function log() { console.log.apply(console, ['[perception]'].concat([].slice.call(arguments))); }
  function emit(name, detail) {
    try { global.dispatchEvent(new CustomEvent(name, { detail: detail })); } catch (e) {}
  }
  function num(v, dflt) { var n = Number(v); return isFinite(n) ? n : dflt; }
  function merge(a, b) {
    var o = {}, k;
    for (k in a) if (Object.prototype.hasOwnProperty.call(a, k)) o[k] = a[k];
    for (k in b) if (Object.prototype.hasOwnProperty.call(b, k)) o[k] = b[k];
    return o;
  }
  function result(label, confidence, source, reason) {
    return { label: label, confidence: confidence, source: source, reason: reason, latencyMs: 0 };
  }

  /* ---------- 生命周期 ---------- */

  function init(opts) {
    state.opts = merge(DEFAULTS, opts || {});
    state.ready = true;
    state.lastResult = null;
    log('init', 'mode=' + state.mode);
    emit('perception:ready', { mode: state.mode });
    return true;
  }

  function resetState() {
    state.lastResult = null;
    log('reset');
  }

  function setMode(mode) {
    if (mode !== 'model' && mode !== 'rule') return false;
    state.mode = mode;
    log('setMode', mode);
    emit('perception:mode', { mode: mode });
    return true;
  }
  function getMode() { return state.mode; }

  /* ---------- 模型加载 ---------- */

  function loadModel(url) {
    url = url || state.opts.modelUrl;
    if (!global.tf) {
      state.modelError = 'tfjs-not-loaded';
      emit('perception:degraded', { reason: state.modelError });
      return Promise.reject(new Error(state.modelError));
    }
    var base = url.replace(/model\.json$/, '');
    return Promise.all([
      global.tf.loadLayersModel(url),
      fetch(base + 'metadata.json').then(function (r) { return r.json(); })
    ]).then(function (res) {
      state.model = res[0];
      state.labels = (res[1] && res[1].labels) || [];
      state.modelError = null;
      log('model ready:', url, 'labels=', state.labels.join(','));
      emit('perception:model-ready', { url: url, labels: state.labels });
      return state.model;
    }).catch(function (e) {
      state.model = null;
      state.modelError = (e && e.message) ? e.message : String(e);
      log('model load failed:', state.modelError);
      emit('perception:degraded', { reason: state.modelError });
      throw e;
    });
  }

  /* ---------- 推理 ---------- */

  function predict(frame) {
    if (!state.ready) init();
    var t0 = nowMs();
    var res;

    if (state.mode === 'model') {
      if (!state.model) {
        res = rulePredict(frame);
        res.source = 'fallback';
        res.reason = 'model-not-loaded | ' + res.reason;
      } else {
        try {
          res = modelPredict(frame);
        } catch (e) {
          res = rulePredict(frame);
          res.source = 'fallback';
          res.reason = 'model-error: ' + ((e && e.message) || e) + ' | ' + res.reason;
        }
      }
    } else {
      res = rulePredict(frame);
      res.source = 'rule';
    }

    res.latencyMs = Math.round((nowMs() - t0) * 100) / 100;
    state.lastResult = res;
    emit('perception:result', res);
    return res;
  }

  /* ---------- 规则版 ----------
     只负责「视觉能看见的东西」：火焰传感器、烟雾。
     温度/CO 的判断归 state.js，这里不重复决策。 */

  function rulePredict(frame) {
    var s = (frame && frame.sensors) || {};
    var o = state.opts;

    if (!frame || !frame.sensors) {
      return result('uncertain', 0.2, 'rule', 'sensors-missing');
    }

    var flame = num(s.flame, NaN);
    var smoke = num(s.smoke, NaN);
    var temp = num(s.temp, NaN);
    var co = num(s.co, 0);

    if (!isFinite(smoke) && !isFinite(flame) && !isFinite(temp)) {
      return result('uncertain', 0.2, 'rule', 'sensors-missing');
    }

    // 火焰传感器 = 1，或高温 + 烟/CO 同时越线
    if (flame === 1) {
      return result('flame', 0.85, 'rule', 'flame-sensor=1');
    }
    if (isFinite(temp) && temp >= o.evacTemp && (smoke >= o.evacSmoke || co >= o.evacCo)) {
      return result('flame', 0.80, 'rule', 'temp=' + temp + ',高烟/CO');
    }

    // 烟雾越线
    if (isFinite(smoke) && smoke >= o.smokeWarn) {
      return result('smoke', 0.72, 'rule', 'smoke=' + smoke);
    }

    // 高温但无烟：视觉上仍是「无火」，温度判断交给状态机
    if (isFinite(temp) && temp >= o.confirmTemp) {
      return result('none', 0.6, 'rule', 'temp=' + temp + '，视觉无火');
    }

    return result('none', 0.85, 'rule', 'smoke=' + smoke + ',flame=' + flame);
  }

  /* ---------- 模型版 ---------- */

  function modelPredict(frame) {
    if (!frame || !frame.image) throw new Error('no-image');
    var o = state.opts;
    var size = o.imageSize;

    var probs = global.tf.tidy(function () {
      var raw = global.tf.browser.fromPixels(frame.image);
      raw = global.tf.image.resizeBilinear(raw, [size, size]);
      var input = raw.toFloat().div(127.5).sub(1).expandDims(0);
      return Array.prototype.slice.call(state.model.predict(input).dataSync());
    });

    var labels = state.labels;
    var best = 0;
    for (var i = 1; i < probs.length; i++) if (probs[i] > probs[best]) best = i;

    var cls = labels[best] || 'none';
    var conf = probs[best];

    if (conf < o.confMin) {
      return result('uncertain', conf, 'model', cls + ' 置信度 ' + (conf * 100).toFixed(0) + '%');
    }
    return result(cls, conf, 'model', cls + ' ' + (conf * 100).toFixed(0) + '%');
  }

  global.Perception = {
    // 独立识图不修改回放的规则模式，也不把规则结果冒充模型输出。
    classifyImage: function (image) {
      if (!state.model || !image.naturalWidth) throw new Error('image-or-model-not-ready');
      return modelPredict({ image: image });
    },
    init: init,
    predict: predict,
    setMode: setMode,
    getMode: getMode,
    loadModel: loadModel,
    resetState: resetState,
    getLast: function () { return state.lastResult; },
    getLabels: function () { return state.labels.slice(); },
    getConfig: function () { return merge(state.opts, {}); },
    _state: state
  };
})(window);
