# 接口契约 v1.0 · frame / scenario / prompt / event

> 维护：集成与节奏　｜　冻结日期：2026-12-09
> **冻结的含义**：字段名、类型、单位不能再改。要加字段可以，但必须先改本文档、再改代码、再在群里说一句。
> 谁先改代码后改文档，谁负责把别人的代码修回来。

本契约覆盖四个结构，全部成员通过这四种结构交换数据，不允许"私下约定"。

| 结构 | 谁生产 | 谁消费 | 载体 |
|---|---|---|---|
| `state` | `src/state.js`（唯一） | 界面、语音 | 内存 + 事件 |
| `frame` | 场景播放器（`data/scenarios-*.json`） | 状态机、界面 | JSON |
| `scenario` | 场景与验证 | 场景播放器 | JSON |
| `prompt` | 指令与语音 | 语音引擎、界面 | `data/prompts.json` |
| `event` | 状态机 | 界面日志、CSV 导出 | 内存数组 |

---

## 1. state（状态）

字符串枚举，**只有五个值**。不在这个表里的一律视为 bug。

| 值 | 中文 | 主色 | 含义 |
|---|---|---|---|
| `NORMAL` | 正常 | 灰 `#6B7280` | 待机，不播报 |
| `WARNING` | 预警 | 橙 `#D97706` | 温升/烟雾异常，尚未确认明火 |
| `CONFIRM` | 确认 | 深橙 `#C2410C` | 明火已确认，给处置动作 |
| `EVAC` | 撤离 | 红 `#DC2626` | 判定无法自行处置 |
| `FAULT` | 故障 | 深灰 `#374151` | 视觉或传感器失效 |

**约定：红色只给 `EVAC`。** 确认级用深橙，避免和撤离抢注意力。

### 1.1 转移表（`src/state.js` 实现，本文档为准）

| 从 | 到 | 条件 |
|---|---|---|
| NORMAL | WARNING | 温度 ≥40℃ ／ 烟雾 ≥0.06 ／ CO ≥2ppm ／ 视觉判 `smoke` |
| WARNING | CONFIRM | 火焰传感器 =1 ／ 视觉 `flame` conf ≥0.70 ／ 温度 ≥120℃ |
| WARNING | NORMAL | 三路全回落（<35℃、<0.04、<1ppm）且持续 8s |
| CONFIRM | EVAC | 视觉 `flame` conf ≥0.90 **且** 温度 ≥200℃；或温度 ≥200℃ 且（烟雾 ≥1.0 或 CO ≥40） |
| CONFIRM | WARNING | 三路全回落且持续 8s |
| 非撤离态 | FAULT | 视觉 `available=false` 持续 ≥3s，且未满足传感器撤离条件 |
| FAULT | EVAC | 温度 ≥200℃ 且（烟雾 ≥1.0 % obs/m 或 CO ≥40 ppm），优先于视觉故障 |
| FAULT | NORMAL | **仅人工 `reset()`**，不自动恢复 |
| EVAC | — | 不回落（安全单向阀） |

三条实现规则：

1. **常规升级逐级推进**：从 NORMAL 一帧到 EVAC，留下 `NORMAL→WARNING→CONFIRM→EVAC` 三次转移。故障态按上表单独处理。
2. **降级要过三关**：三路全回落 → 观察窗 8s → 本级停留 2s。缺一关就不降，防锯齿。
3. **升级零延迟**：报警晚一拍就是安全问题，升级路径不加任何时间门槛。

---

## 2. frame（一帧）

场景时间轴的最小单位，只读，不依赖上一帧。

| 字段 | 类型 | 单位 | 必填 | 说明 | 谁定义 |
|---|---|---|---|---|---|
| `at` | number | ms | 是 | 相对场景起点的毫秒数，严格升序 | 场景与验证 |
| `state` | string | — | 是 | 期望状态，取值见 §1 | 场景与验证 |
| `promptId` | string \| null | — | 是 | `null` = 本帧不该有指令 | 场景与验证 |
| `sensors.temp` | number | ℃ | 是 | 灶台上方温度 | 感知与模型 |
| `sensors.smoke` | number | % obs/m | 是 | 烟雾遮光率 | 感知与模型 |
| `sensors.co` | number | ppm | 是 | 一氧化碳浓度 | 感知与模型 |
| `sensors.flame` | 0 \| 1 | — | 是 | 火焰传感器，二值 | 感知与模型 |
| `vision.available` | boolean | — | 是 | 视觉链路是否可用 | 感知与模型 |
| `vision.label` | string | — | 是 | `none` / `smoke` / `steam` / `flame` / `uncertain` | 感知与模型 |
| `vision.confidence` | number | 0–1 | 是 | 置信度，两位小数 | 感知与模型 |
| `vision.latency` | number | ms | 是 | 单帧推理耗时 | 感知与模型 |
| `event` | object \| null | — | 是 | 只在这一帧值得记日志时给，见 §4 | 场景与验证 |

**注意**：`frame.state` 是「期望值」，`state.js` 的输出是「实际值」。两者不一致时
`tests.html` 判失败、`app.js` 打 `console.warn`——这是故意的，是集成阶段的主要纠错手段。

---

## 3. scenario（场景）

`data/scenarios-v0.1.json` 的根结构。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `version` | string | 是 | 与文件名一致，如 `0.1` |
| `note` | string | 否 | 给下一个人看的说明，不参与逻辑 |
| `scenes` | array | 是 | 本期只有 1 个元素，索引 0 用于演示 |
| `scenes[].id` | string | 是 | snake_case，如 `kitchen_oil` |
| `scenes[].name` | string | 是 | 中文场景名，界面上角显示 |
| `scenes[].camera` | string | 是 | 摄像头标注，如 `CAM-01 · 灶台上方` |
| `scenes[].duration` | number | 是 | 总时长（ms），最后一帧 `at` 不得超过它 |
| `scenes[].frames` | array | 是 | 见 §2，至少 3 帧 |

校验规则（`tests.html` 会跑）：

- `frames` 按 `at` 严格升序，无重复
- 每帧 `state` 在 §1 枚举内
- 每帧 `promptId` 要么为 `null`，要么存在于 `data/prompts.json`
- 首帧 `at === 0` 且 `state === NORMAL`
- 最后一帧 `at <= duration`

---

## 4. event（事件）

一条日志。由状态机在**状态真正变化时**产生，不由界面产生。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `at` | number | 是 | 毫秒，与 `frame.at` 同一时钟 |
| `level` | string | 是 | `normal` / `warn` / `confirm` / `evac` / `fault` |
| `text` | string | 是 | ≤24 字，中文，陈述事实不带建议 |

**分工**：

- `frame.event` 是**场景作者**写的叙述（"灶台温升 3.1℃/s，超过阈值"），用于演示叙事
- 状态机的 `trace` 是**机器产生**的转移记录（`from` / `to` / `reason`），用于复盘与算指标

两者都进 Log，但 CSV 里分两列：`source=scenario` / `source=fsm`。
**不要混用**——混了就分不清"人编的剧情"和"机器真发生的事"，数据就没法拿去写报告。

---

## 5. prompt（指令）

`data/prompts.json` 的数组元素，冻结版。

| 字段 | 类型 | 必填 | 取值 / 说明 | 使用者 |
|---|---|---|---|---|
| `id` | string | 是 | promptId，snake_case，与音频文件名一致（去掉 `_vN`） | 全部 |
| `state` | string | 是 | 触发状态，取值见 §1 | 状态机 |
| `text` | string | 是 | 屏幕大字文案，≤12 字，口语、可执行 | 前端 |
| `audio` | string | 是 | 相对路径，如 `assets/audio/warn_oil_v2.mp3`；文件名版本号随音频内容变更递增，避免浏览器缓存旧音频 | 语音 |
| `priority` | number | 是 | 100 撤离 / 90 故障 / 80 确认 / 50 提示 / 20 播片 | 语音 |
| `repeatSec` | number | 是 | 重复间隔（秒），0 = 不重复 | 语音 |
| `expireSec` | number | 是 | 超过该秒数视为过期，不再播 | 语音 |

## 2. P0 状态映射（状态口径已冻结：4 个业务状态 + 1 个故障态）

> **口径**：NORMAL / WARNING / CONFIRM / EVAC 为四个业务状态；**FAULT 为降级兜底态**，任何状态都可跳入。SHELTER 归 P1，不在本期范围。P0 共 5 条指令。
### 2.1 状态 → promptId 映射

| 状态 | promptId | 定稿文案 | priority | repeatSec | expireSec |
|---|---|---|---|---|---|
| NORMAL | — | 不播报（安静才是正常） | — | — | — |
| WARNING | `warn_oil` | 油温太高了，快关火！ | 80 | 7 | 10 |
| WARNING | `false_alarm` | 只是油烟，虚惊一场，不用撤离。 | 50 | 8 | 20 |
| CONFIRM | `confirm_oil` | 快盖上锅盖！ | 80 | 6 | 15 |
| EVAC | `evac_now` | 火太大了，马上撤离！马上撤离！ | 100 | 7 | 20 |
| FAULT | `fault_sys` | 系统出故障了，请看屏幕！ | 90 | 8 | 30 |
| SHELTER | — | P1，不在本期范围 | — | — | — |

**FAULT 触发条件**：传感器、模型或音频任一环节异常（加载失败、置信度过低、设备被拒）时直接进入，界面退到「规则模式 + 字幕」，语音播「系统出故障了，请看屏幕！」，不得白屏或静默。

## 3. speak() 签名与行为

    speak(promptId, opts?) -> boolean

- 入参 promptId 必须在 `prompts.json` 中存在；不存在时返回 `false`，不抛异常。
- 优先级：数字大的打断数字小的；同级不打断。
- 重复：同一 promptId 在 `repeatSec` 内不重复播。
- 过期：距首次触达超过 `expireSec`，不再播。
- 降级：音频缺失或自动播放被拦截时，**不得静默**——返回 `false`，发 `voice:degraded`，
  由前端退到「大字 + 字幕」。
- 状态变化：旧指令立即停止（不叠音），再播新指令。

### 5.3 语音 → 界面的三个事件

界面只监听事件，不读 voice.js 内部状态。

| 事件 | 界面动作 |
|---|---|
| `voice:play` | 语音胶囊 →「正在播报」 |
| `voice:end` | 语音胶囊 →「已播报」 |
| `voice:degraded` | 语音胶囊 →「播报失败 · 请看大字」，大字保留 |

能力声明（已落地，`src/voice.js` 末尾）：

```js
VoicePrompt.capabilities = { audio: true };
```

未声明该字段时，界面一律按「无音频」处理并显示「静音 · 待接入」，避免出现
「没出声却写着已播报」的假状态。**换回 stub 版本时必须删掉这一行。**

---

## 6. 特性开关（feature flag）

标准做法，任何一块出问题都能现场关掉，不用改代码。

| 参数 | 作用 | 关掉后的行为 |
|---|---|---|
| `?fsm=off` | 停用状态机 | 状态直接读 `frame.state`（旧路径） |
| 无参数 | 规则感知 + 本地图片轮播 | 模拟传感器推导标签；图片只作演示，不接实时摄像头 |
| `?perception=off` | 停用规则感知 | 读取场景 `vision` |
| `?perception=model` | 自动启用本地图片 AI 识图 | 真正加载 TF.js 并对当前图片分类；报警仍用规则/脚本，不反向影响 FSM |
| `?novision=1` | **故障注入**：强制视觉不可用 | 播放至 3 秒转 `FAULT`，33 秒转 `EVAC` |
| `?t=33000` | 跳到第 33 秒 | 彩排定位用 |

开关是**降级**，不是修复。用完必须在 `DECISIONS.md` 记一笔。

---

## 7. 口径核对

| # | 冲突 | 双方 | 现状 | 处理 |
|---|---|---|---|---|
| 1 | 预警默认值 | `src/perception.js`、`src/state.js` | 已对齐 | 40℃、烟雾 0.06 % obs/m、CO 2 ppm |
| 2 | 烟雾单位 | 场景与感知 | 已对齐 | `% obs/m` |
| 3 | 状态数是 4 还是 5 | 说明书说"4 个状态"；实际有 FAULT | FAULT 只在故障时出现，不参与场景推进 | 已记 `DECISIONS.md`，答辩时按"四状态 + 一个故障态"讲 |
| 4 | 说明书的目录结构 | `/src /js /data /model /assets /docs` vs 实际 `src/ data/ docs/ assets/ scenarios/ tests/ tools/` | 以实际为准 | 已记 `DECISIONS.md`，不再追改 |

> 默认值一致不代表已做消防安全验证。参数仅用于场景演示。

---

## 8. 未决项

- [x] 集成：P0 就这四个状态？→ 是，外加 FAULT（P0，故障用）
- [x] 集成：state.js 怎么通知语音？→ 不直接调，由 `app.js` 读 `STATE_PROMPT` 后调 `speak()`
- [x] 前端：字幕与音频同步方式？→ 整句同步，同源触发，不设毫秒指标
- [ ] 验证：5 条文案的安全审查回执（`confirm_oil` 已定稿，仍缺正式签字）
- [x] 感知：代码默认值与烟雾单位对齐（见 §7 第 1、2 条）
- [ ] 集成：CSV 的列定义（`source` 列怎么分 scenario / fsm）

---

## 9. 变更记录

| 日期 | 变更 | 人 |
|---|---|---|
| 2026-12-01 | 初版：prompt 结构与 speak 行为 | 指令与语音 |
| 2026-12-01 | 前端回执：整句同步、三个事件、能力位约定 | 界面与可视化 |
| 2026-12-03 | 五条文案定稿；`CONFIRM` 语义为「火已确认、进入初期处置」 | 集成 + 语音 |
| 2026-12-09 | 扩为四结构契约；补 state 转移表、frame、scenario、event；登记 §7 四条冲突 | 集成与节奏 |
| 2026-12-23 | 五条文案按厨房场景口语化改稿，换 Xiaoxiao 女声重合成音频（待安全复审） | 指令与语音 |

### 9.1 历史备注（原文保留）

`confirm_oil` 由「关火了吗？请回答」改为「盖上锅盖。」（2026-12-03）。
原因：原文是一个需要回答的问题，但装置无麦克风、界面无回答入口，等于多给了一个
无法执行的动作。新文案取自立项说明表 1 原文。

`EVAC` 在音频内重复两遍，因为 `app.js` 只在 `promptId` 变化时调用一次 `speak()`；
`repeatSec` 统一按「音频时长 + 3 秒」设定，避免重复时掐掉尾音。
