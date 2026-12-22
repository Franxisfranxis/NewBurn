/* voice.js — 指令与语音模块 v0.4（真实播放 + 失败降级 + 状态自愈）
 * 契约：docs/contracts.md
 */
(function (global) {
  'use strict';
  var state = { prompts: {}, order: [], current: null, lastPlayedAt: {}, firstTriggeredAt: {}, audio: {}, failed: {}, basePath: '', unlocked: false };
  function nowSec() { return Date.now() / 1000; }
  function log() { console.log.apply(console, ['[voice]'].concat([].slice.call(arguments))); }
  function emit(name, detail) {
    try { global.dispatchEvent(new CustomEvent(name, { detail: detail || {} })); } catch (e) {}
  }
  function resolve(path) {
    if (!path) return '';
    if (/^(https?:|data:|\/)/.test(path)) return path;
    return (state.basePath ? state.basePath.replace(/\/$/, '') + '/' : '') + path;
  }
  function init(prompts, basePath) {
    state.prompts = {}; state.order = []; state.audio = {}; state.failed = {};
    state.basePath = basePath || '';
    (prompts || []).forEach(function (p) {
      if (!p || !p.id) return;
      state.prompts[p.id] = p; state.order.push(p.id);
    });
    log('init', state.order.length, 'prompts');
    return state.order.length;
  }
  function preload() {
    var tasks = state.order.map(function (id) {
      var p = state.prompts[id];
      var el = new Audio(resolve(p.audio));
      el.preload = 'auto';
      el.addEventListener('error', function () {
        state.failed[id] = true;
        /* 预加载失败只记账，不立刻发 degraded：
           待机时就显示「播报失败」会让观众困惑，正确的降级时机是「真的该播却播不出来」。 */
        console.warn('[voice] 音频预加载失败，播到时将降级到字幕：', id);
      });
      el.addEventListener('ended', function () {
        if (state.current && state.current.id === id) {
          state.current = null;
          emit('voice:end', { promptId: id });
        }
      });
      state.audio[id] = el;
      return new Promise(function (done) {
        if (el.readyState >= 3) return done(id);
        el.addEventListener('canplaythrough', function () { done(id); }, { once: true });
        el.addEventListener('error', function () { done(id); }, { once: true });
      });
    });
    return Promise.all(tasks);
  }
  function isPlaying(entry) {
    if (!entry) return false;
    var el = state.audio[entry.id];
    return !!(el && !el.paused && !el.ended);
  }
  function unlock() {
    state.unlocked = true;
    var keys = Object.keys(state.audio).filter(function (k) { return !state.failed[k]; });
    if (keys.length) {
      var el = state.audio[keys[0]];
      var v = el.volume;
      el.volume = 0;
      var pr = el.play();
      if (pr && pr.then) {
        pr.then(function () { el.pause(); el.currentTime = 0; el.volume = v; })
          .catch(function () { el.volume = v; });
      }
    }
    log('unlock');
    emit('voice:unlock', {});
    return true;
  }
  function stop(reason) {
    if (!state.current) return;
    var cur = state.current;
    var el = state.audio[cur.id];
    if (el) { try { el.pause(); el.currentTime = 0; } catch (e) {} }
    state.current = null;
    log('stop', cur.id, reason || '');
    emit('voice:stop', { promptId: cur.id, reason: reason || '' });
  }
  function speak(promptId, opts) {
    opts = opts || {};
    var p = state.prompts[promptId];
    if (!p) {
      console.warn('[voice] unknown promptId', promptId);
      emit('voice:degraded', { promptId: promptId, reason: 'unknown-prompt' });
      return false;
    }
    if (state.failed[promptId] || !state.audio[promptId]) {
      log('降级（无可用音频）', promptId);
      emit('voice:degraded', { promptId: promptId, reason: state.failed[promptId] ? 'load-error' : 'not-preloaded' });
      return false;
    }
    var t = nowSec();
    if (!opts.force) {
      var last = state.lastPlayedAt[promptId] || 0;
      if (last && (t - last) < (p.repeatSec || 0)) { log('skip repeat', promptId); return false; }
      var first = state.firstTriggeredAt[promptId] || 0;
      if (first && p.expireSec && (t - first) > p.expireSec) { log('skip expired', promptId); return false; }
      if (state.current && isPlaying(state.current) && state.current.priority >= (p.priority || 0)) {
        log('skip lower priority', promptId);
        return false;
      }
      if (state.current && !isPlaying(state.current)) {
        log('清理已结束的 current', state.current.id);
        state.current = null;
      }
    }
    stop('interrupt');
    if (!state.firstTriggeredAt[promptId]) state.firstTriggeredAt[promptId] = t;
    state.lastPlayedAt[promptId] = t;
    state.current = { id: promptId, priority: p.priority || 0, text: p.text || '' };
    emit('voice:play', { promptId: promptId, priority: p.priority, text: p.text });
    var el = state.audio[promptId];
    try { el.currentTime = 0; } catch (e) {}
    var pr = el.play();
    if (pr && pr.catch) {
      pr.catch(function (err) {
        log('play 失败', promptId, err && err.name);
        if (state.current && state.current.id === promptId) state.current = null;
        emit('voice:degraded', { promptId: promptId, reason: (err && err.name) || 'play-error' });
      });
    }
    return true;
  }
  function resetState() {
    stop('reset');
    state.lastPlayedAt = {}; state.firstTriggeredAt = {};
  }
  global.VoicePrompt = { init: init, preload: preload, unlock: unlock, speak: speak, stop: stop, resetState: resetState, _state: state };

  /* 能力声明：界面靠这个位决定显示「静音 · 待接入」还是正常播报状态。
     音频文件与真实播放都就位了才置 true；换回 stub 版本时必须删掉这一行，
     否则界面会在没声音时假装一切正常——那比降级更危险。 */
  global.VoicePrompt.capabilities = { audio: true };
})(window);
