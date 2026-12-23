/* 模拟剧情负责选图，独立分类只读已解码的照片，不反向影响 FSM。 */
(function (global) {
  'use strict';
  const root = 'data/perception/demo/';
  const labels = Object.freeze({none:'无明火', smoke:'疑似烟雾', steam:'蒸汽', flame:'明火', uncertain:'不确定'});
  const groups = new Map();
  const cache = new Map();
  let current, model, enabled = false, image, badge, status, button;

  function loadModel() {
    if (!global.Perception) return Promise.reject(new Error('缺少感知模块'));
    if (!model) model = new Promise((resolve, reject) => {
      if (global.tf) return resolve();
      const script = document.createElement('script');
      script.src = 'data/perception/vendor/tf.min.js';
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    }).then(() => global.Perception.loadModel()).catch(error => { model = null; throw error; });
    return model;
  }

  async function classify(item) {
    if (!enabled || !item) return;
    badge.textContent = '识别中';
    try {
      await loadModel();
      if (!enabled || current !== item) return;
      if (!cache.has(item)) cache.set(item, global.Perception.classifyImage(item.photo));
      const result = cache.get(item);
      badge.textContent = 'AI ' + labels[result.label] + ' ' + Math.round(result.confidence * 100) + '%';
    } catch (error) {
      if (enabled && current === item) badge.textContent = 'AI 不可用';
      console.warn('[gallery]', error);
    }
  }

  function draw() {
    button.setAttribute('aria-pressed', String(enabled));
    button.textContent = enabled ? '关闭识图' : 'AI 识图';
    button.disabled = !current;
    image.src = current ? current.photo.src : 'assets/camera-placeholder.svg';
    image.alt = current ? '本地样例：' + labels[current.label] : '静态占位图';
    status.textContent = current ? '本地图片 · 非实时' : '无可用示例';
    badge.textContent = current ? '样例 · ' + labels[current.label] : '占位图';
    classify(current);
  }

  function show(frame, time) {
    const list = groups.get(frame.vision && frame.vision.label) || [];
    const item = list.length ? list[Math.floor(time / 2500) % list.length] : null;
    if (item !== current) { current = item; draw(); }
  }

  async function init(state, auto) {
    image = document.getElementById('cameraImg');
    badge = document.getElementById('visionBadge');
    status = document.getElementById('photoStatus');
    button = document.getElementById('btnAI');
    enabled = auto;
    button.onclick = () => { enabled = !enabled; draw(); };
    try {
      const response = await fetch(root + 'manifest.json');
      if (!response.ok) throw new Error('缺少本地图片清单');
      const entries = await response.json();
      const photos = await Promise.allSettled(entries.map(async ({src, label}) => {
        if (!Object.hasOwn(labels, label) || !/^[\w-]+\.(jpg|png|webp)$/i.test(src)) throw new Error('无效图片');
        const photo = new Image();
        photo.src = root + src;
        await photo.decode();
        return {photo, label};
      }));
      for (const entry of photos) {
        if (entry.status !== 'fulfilled') continue;
        const item = entry.value;
        if (!groups.has(item.label)) groups.set(item.label, []);
        groups.get(item.label).push(item);
      }
      show(state.frame, state.t);
    } catch (error) { console.warn('[gallery]', error); }
  }
  global.PhotoGallery = {init, show, labels};
})(window);
