# 指令与语音 · 交接包（handoff）

> 规则：离开超过半天，先更新本页再走。只写事实，不写口号。

## 1. 当前状态
- 已完成：
- 未完成：
- 阻塞（等谁、等什么）：

## 2. 文件位置
- 接口契约：docs/contracts.md
- 指令清单：data/prompts.json
- 音频母版 WAV：assets/audio/（44.1kHz / 16bit / 单声道）
- 网页版 MP3：assets/audio/（192kbps / 单声道）
- 播放引擎：src/voice.js

## 3. 如何运行
1. VS Code 打开项目，右键 index.html → Open with Live Server
2. 页面点「开启声音」，解锁自动播放
3. 控制台调用 speak("warn_oil") 验证

## 4. 已知 bug
- （暂无，发现即记）

## 5. 下一步
1. 4 条文案定稿（待安全审查）
2. 录 4 段音频，导出 WAV 与 MP3
3. 写 src/voice.js：预加载、优先级、打断、重复、过期、降级

## 6. 需要谁签字
- 集成：prompt 字段与 speak() 签名
- 场景与验证：4 条文案安全审查
- 界面与可视化：字幕与音频同步规则
## 2026-12-09 状态更新

- main 上两处语音修复已确认：`src/voice.js` 含 `capabilities`，`src/app.js` 调用 `preload()`。
- 本地因 hosts 劫持（`github.com` → `127.0.0.1`）无法 fetch，已在本地手工补齐等价改动。
- 回归结论：`start.bat` 打开 index.html，触发状态可出声，胶囊显示「正在播报」，控制台无 `voice:degraded`。
- 待办：网络恢复后执行 `git fetch upstream && git merge upstream/main`，以主仓库版本为准。
