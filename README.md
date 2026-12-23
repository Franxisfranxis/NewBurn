# 初燃 · 家庭初期火灾 AI 辅助提示装置

原理验证机。不做灭火、不替代 119、不做云端。

本仓库当前为**软件段**：一个固定 1920×1080 的单页界面，按场景脚本播放状态机、
传感器、视觉判断、大字指令和事件日志，用于课堂演示与受试者测试。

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
start.bat                 Windows 一键本地预览
DEMO_CONTRACT.md          演示契约：唯一场景、状态、指令、3 分钟怎么演、P0/P1/P2
src/state.js              状态机 FSM：全项目唯一能决定 state 的地方
src/voice.js              语音引擎（指令与语音）
src/app.js                界面主逻辑：唯一写 DOM 的 render(state)
src/perception.js         感知与模型（规则版 / TF.js 模型 / 降级）
data/prompts.json         指令清单（指令与语音）
data/scenarios-v0.1.json  演示场景时间轴（界面与可视化）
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
```

## 四个测试页怎么选

| 入口 | 测什么 | 谁点 |
|---|---|---|
| `tests.html`（根目录） | 集成层：状态机 15 条断言 + 主流程六项 | 点开自动跑 |
| `tests/voice.html` | 语音：优先级、打断、重复、过期 | 人点，先解锁声音 |
| `tests/model.html` | 感知：模型能不能加载、分类对不对 | 人点，先加载模型 |
| `tests/fault-probe.html` | 自动探针，输出 JSON 给脚本抓 | 机器 |

详细说明见 `tests/index.html`。

## 网址参数（彩排与排障用）

| 参数 | 作用 |
|---|---|
| `?t=33000` | 直接跳到第 33 秒（撤离段） |
| `?fsm=off` | 停用状态机，状态改回直读场景帧 |
| `?perception=off` | 视觉结果不调用感知模块，回到场景脚本里写死的值 |
| `?perception=model` | 加载 TF.js 模型（以摄像头区图片为输入；当前为示意画面） |
| `?novision=1` | 故障注入：强制视觉不可用，3 秒后转 FAULT |

这些都是**降级开关**，不是修复。现场用完之后要记进 `docs/DECISIONS.md`。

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
| 状态机 state.js | **已接入**：五态、级联不跳级、降级滞回、FAULT 锁死；`tests.html` 15 条断言全绿 | 集成与节奏 |
| 语音引擎 | **真实播放已启用**（能力位 + preload 已补），失败自动退到「大字 + 字幕」 | — |
| 指令文案 | 五条定稿；`confirm_oil` 仍缺安全审查正式签字 | — |
| 音频 | 5 条 MP3/WAV 已提交 | — |
| 感知与模型 | TF.js 模型 + 规则版 + 降级，已提交 | — |
| 集成文档 | `DEMO_CONTRACT.md`、`docs/contracts.md` v1.0、`cadence`、`runbook`、`backup-matrix`、`TEST_REPORT` 已就位 | 集成与节奏 |

> 表格里「负责人」一栏请各自补上。

## 已知限制

- **播报失败时显示「播报失败 · 请看大字」是正常降级**：浏览器没有用户手势时会拒绝
  自动播放（`NotAllowedError`），现场必须先点一次「开始演示」再讲。点了还不响，
  检查系统输出设备与外接音箱，不要现场排查代码。
- **阈值有两套口径**：`src/state.js` 用 40℃ / 0.06 / 2ppm（对齐场景数据），
  `src/perception.js` 用 240℃ / 3.0（感知模块自己的默认值）。两套并存是已知冲突，
  登记在 `docs/contracts.md` §7，等感知与模型给权威口径后只改一处。
- 摄像头区为示意画面轮播：按当前视觉标签从 `data/perception/demo/` 取示意照片，
  每 800ms 在同一标签的两张图之间切换，随演示暂停、重置和跳转同步；清单加载不到时
  退回本项目自绘的 `assets/camera-placeholder.svg`。并标注「示意画面 · 非实时轮播」。
  它不是实时摄像头画面，也不代表感知模型输出；主流程视觉值仍来自场景脚本。
  这批演示图片的来源尚待核实，公开 gh-pages 发布版目前不包含它们。
- 场景时间轴目前只有一个「厨房油锅起火」，插播/回放/倍速不在本期范围。
- 红色只用于 `EVAC`；`CONFIRM` 用深橙，避免和撤离抢注意力。

## 演示

课堂展示的 90 秒脚本、三种翻车预案、上台前检查清单，都在 `docs/demo-script.md`。

**答辩前必须录一份 `backup-demo.mp4` 放桌面**——现场白屏、断网、投影不认，都靠它。
录一次十分钟，别拖到最后一天。

## 不做什么

不灭火、不自动喷放、不做全屋疏散导航、不做后端与独立 App。
装置不输出「可以待在原地」这类结论，只给明确的下一步动作。
