# 初燃 · 家庭初期火灾 AI 辅助提示装置

原理验证机。不做灭火、不替代 119、不做云端。

本仓库当前为**软件段**：一个以 1920×1080 为设计稿、窄屏自动重排的单页界面，按场景脚本播放状态机、
传感器、视觉判断、大字指令和事件日志，用于课堂演示与受试者测试。
当前没有实体摄像头与传感器：四个传感器数值是 JSON 预设，摄像头区是本地图片轮播，
可点击「AI 识图」对当前图片运行本地 TF.js 模型（分类结果不参与模拟报警）。

---

## 怎么跑

**方式一（推荐）**：VS Code 打开本目录 → 右键 `index.html` → **Open with Live Server**

**方式二**：双击 `start.bat`（需要本机有 Python，会自动开服务器并打开浏览器）

⚠️ **不能直接双击 `index.html`**。页面要读 `data/*.json`，`file://` 协议下会被浏览器
以 CORS 拦截，会看到「需要用本地服务器打开」的提示页。这是预期行为。

## 目录

```
index.html                五区骨架
tests.html                走通骨架自测：状态序列断言 + 主流程六项
styles.css                全部样式，含状态配色
start.bat                 Windows 一键本地预览（依赖 tools/serve.py）
DEMO_CONTRACT.md          演示契约：唯一场景、状态、指令、3 分钟怎么演、P0/P1/P2
src/state.js              状态机 FSM：全项目唯一能决定 state 的地方
src/voice.js              语音引擎（指令与语音）
src/app.js                界面主逻辑：唯一写 DOM 的 render(state)
src/perception.js         感知与模型（规则版 / TF.js 模型 / 降级）
src/ui/gallery.js         本地图片轮播、可选 AI 识图与分类展示（不改 FSM）
data/prompts.json         指令清单（指令与语音）
data/scenarios-v0.1.json  演示场景时间轴（界面与可视化）
data/perception/demo/     8 张本地演示图片 + manifest（主页面轮播素材）
docs/contracts.md         接口契约 v1.0：frame / scenario / prompt / event 四结构
docs/ui-contract.md       界面合同：state / frame / prompt / event 四个字段表
docs/cadence.md           每周节奏手册：查进度、合并五步、卡壳处理
docs/runbook.md           演示当天运行手册 + 故障 10 秒预案
docs/backup-matrix.md     备份矩阵 + 六行交接模板
docs/TEST_REPORT.md       硬化与测试报告（模板，阶段 5 填）
docs/DECISIONS.md         决策记录
docs/demo-script.md       90 秒演示脚本 + 翻车预案 + 彩排清单
docs/handoff.md           交接包
docs/role-scenarios/       历史交接材料（S1 阶段，只读，不要改）
assets/audio/             指令音频（WAV 母版 + MP3）

tests/index.html          测试入口索引：四个入口各测什么、怎么跑
tests/voice.html          语音模块测试：单条播报 + 三组自动序列
tests/model.html          感知模型测试：加载 TF.js 模型，选图看分类
tests/fault-probe.html    自动探针：驱动主界面到指定毫秒并抓 DOM（脚本用）
tests/gallery.html        本地图片轮播 + AI 识图 + 互不影响的回归检查
tests/display.html        8 个视口的按钮、图片、指令边界显示检查
```

## 四个测试页怎么选

| 入口 | 测什么 | 谁点 |
|---|---|---|
| `tests.html`（根目录） | 状态机断言 + 主流程六项 | 断言自动跑，六项需人工确认 |
| `tests/voice.html` | 语音：优先级、打断、重复、过期 | 人点，先解锁声音 |
| `tests/model.html` | 感知：模型能不能加载、分类对不对 | 人点，先加载模型并选图 |
| `tests/gallery.html` | 本地轮播、AI 识图、分类不改变模拟报警状态 | 浏览器自动跑 |
| `tests/display.html` | 320 手机到 4K/超宽 8 个视口的布局边界 | 浏览器自动跑 |
| `tests/fault-probe.html` | 自动探针，输出 JSON 给脚本抓 | 机器 |

详细说明见 `tests/index.html`。

## 网址参数（彩排与排障用）

| 参数 | 作用 |
|---|---|
| `?t=33000` | 直接跳到第 33 秒（撤离段） |
| `?fsm=off` | 停用状态机，状态改回直读场景帧 |
| `?perception=off` | 视觉结果不调用感知模块，回到场景脚本里写死的值 |
| `?perception=model` | 主页面启用当前本地图片的 AI 识图；报警仍只由模拟规则和 FSM 决定 |
| `?novision=1` | 故障注入：播放至 3 秒转 FAULT；33 秒高危传感器触发 EVAC |

以上为彩排和排障参数。现场如使用降级开关，请记入 `docs/DECISIONS.md`。

| 键 | 作用 |
|---|---|
| `空格` | 播放 / 暂停 |
| `R` | 重置 |
| `F` | 全屏 |

彩排时可以带参数直接跳到某一秒：`index.html?t=34000` → 第 34 秒（撤离段）。

## 当前状态

| 模块 | 状态 | 负责人 |
|---|---|---|
| 界面与可视化 | 五区 + 播放器 + 降级，可用 | — |
| 状态机 state.js | **已接入**：五态、逐级升级、降级滞回；传感器撤离条件优先于视觉故障 | 集成与节奏 |
| 语音引擎 | **真实播放已启用**（能力位 + preload 已补），失败自动退到「大字 + 字幕」 | — |
| 指令文案 | 五条已口语化改稿（12-23）；待场景与验证安全复审 | — |
| 音频 | 5 条 MP3/WAV 已按新文案重生成（Xiaoxiao 女声） | — |
| 感知与模型 | TF.js 模型 + 规则版 + 降级，已提交 | — |
| 集成文档 | `DEMO_CONTRACT.md`、`docs/contracts.md` v1.0、`cadence`、`runbook`、`backup-matrix`、`TEST_REPORT` 已就位 | 集成与节奏 |

> 表格里「负责人」一栏请各自补上。

## 已知限制

- **播报失败时显示「播报失败 · 请看大字」是正常降级**：浏览器没有用户手势时会拒绝
  自动播放（`NotAllowedError`），现场必须先点一次「开始演示」再讲。点了还不响，
  检查系统输出设备与外接音箱，不要现场排查代码。
- 预警阈值为 40℃、烟雾 0.06 % obs/m、CO 2 ppm，仅为演示设定，非经验证的消防标准。
- 摄像头区是本地图片轮播，不是实时摄像头：按脚本视觉标签每 2.5 秒换图，
  随播放、暂停、重置和跳转同步。默认视觉标签由模拟传感器按规则推导。
  点击「AI 识图」或使用 `?perception=model` 会真正运行本地 TF.js 模型，但该分类
  与报警分离，不构成独立视觉证据；模型对演示图的准确率不代表真实火场泛化。
- 宽屏按 1920×1080 等比缩放；≤1279px、矮屏或窄竖屏改为可滚动的双栏/单栏。
  可在目标浏览器打开 `tests/display.html` 复测，已记录 8 个视口的实测结果。
- 场景时间轴目前只有一个「厨房油锅起火」，插播/回放/倍速不在本期范围。
- 红色只用于 `EVAC`；`CONFIRM` 用深橙，避免和撤离抢注意力。

## 演示

课堂展示的 90 秒脚本、三种翻车预案、上台前检查清单，都在 `docs/demo-script.md`。

**答辩前必须录一份 `backup-demo.mp4` 放桌面**——现场白屏、断网、投影不认，都靠它。
录一次十分钟，别拖到最后一天。

## 不做什么

不灭火、不自动喷放、不做全屋疏散导航、不做后端与独立 App。
装置不输出「可以待在原地」这类结论，只给明确的下一步动作。
