# 感知契约 v1.0 · 视觉段（frame / predict）

> 状态：v1.0，2026-12-13。**阈值已与 `src/state.js` 统一**（原 240℃ / 3.0 的口径作废）。
> 对接人：集成（frame 字段、状态映射）、场景与验证（标签定义）。

## 1. frame 对象（predict 的入参）

| 字段 | 类型 | 必填 | 说明 | 量纲 |
|---|---|---|---|---|
| t_ms | number | 是 | 时间戳（毫秒） | ms |
| sensors.temp | number | 是 | 温度 | ℃ |
| sensors.smoke | number | 是 | 烟雾 | % obs/m |
| sensors.co | number | 否 | 一氧化碳 | ppm |
| sensors.flame | number | 是 | 火焰传感器 | 0 / 1 |
| image | HTMLVideoElement / HTMLImageElement / Canvas | 否 | 摄像头或视频帧；规则模式可忽略 | — |

量纲与 `data/scenarios-v0.1.json` 完全一致，感知不再另起一套。

## 2. PerceptionResult（predict 的返回）

`predict()` 永远不抛异常、永远不返回 undefined，最差返回 `label: "uncertain"`。

| 字段 | 类型 | 说明 |
|---|---|---|
| label | string | 见第 3 节，共 5 个值 |
| confidence | number | 0–1 |
| source | string | `model` / `rule` / `fallback` |
| reason | string | 人可读，进日志 |
| latencyMs | number | 本次推理耗时 |

## 3. label 取值表（5 个）

| label | 产出层 | 判定 | 目标状态 |
|---|---|---|---|
| none | 模型 / 规则 | 无火、无烟 | NORMAL |
| smoke | 模型 / 规则 | 烟雾 ≥ 0.06 | WARNING |
| steam | 仅模型 | 水蒸气 | 保持当前状态；触发误报修正 |
| flame | 模型 / 规则 | 火焰传感器 = 1，或 conf ≥ 0.70 | CONFIRM |
| uncertain | 规则 | 传感器缺失 / 遮挡 / conf < 0.50 / 模型未加载 | **状态不变** |

## 4. 阈值（与 state.js §DEFAULTS 同一张表）

| 级别 | 条件 |
|---|---|
| WARNING | temp ≥ 40℃ 或 smoke ≥ 0.06 或 co ≥ 2ppm 或 视觉 smoke |
| CONFIRM | flame 传感器 = 1 或 视觉 flame 且 conf ≥ 0.70 或 temp ≥ 120℃ |
| EVAC | 视觉 flame 且 conf ≥ 0.90 且 temp ≥ 200℃；或 temp ≥ 200℃ 且（smoke ≥ 1.0 或 co ≥ 40） |
| 回落 | temp < 35℃ 且 smoke < 0.04 且 co < 1 |

感知侧只用**视觉相关**的那几条；温度/CO 的判定归 `state.js`，不重复决策。

## 5. 模式与降级

| 模式 | 行为 |
|---|---|
| `rule` | 只用 sensors，不依赖模型和网络。P0 默认 |
| `model` | 需要 image 且模型已加载；任一不满足自动退回规则，`source = fallback` |
| 加载失败 | `loadModel()` reject，emit `perception:degraded`，**不得静默** |

## 6. 状态映射

| label | state |
|---|---|
| none | NORMAL |
| steam | 保持当前状态 |
| smoke | WARNING |
| flame | CONFIRM（是否 EVAC 由 state.js 的传感器条件决定） |
| uncertain | 保持当前状态 |

> 状态机只认 label + confidence；**防抖（连续 N 次采样命中）由 state.js 负责**。

## 7. 验证结果（2026-12-13）

用规则版跑 `data/scenarios-v0.1.json` 全部 8 帧，与场景表期望的 vision.label 对比：

| 场景 | 帧数 | 一致 |
|---|---|---|
| kitchen_oil | 8 | 8/8 |

**8/8 一致，0 例外。**（2026-12-19 第二场景已撤，原 16 帧中 powerbank 8 帧删除）

## 8. 已知限制

1. **火焰不分级**。只有 `flame` 一个值。
2. **烟雾不分浓淡**。只有 `smoke` 一个值。
3. **规则版分不出蒸汽**。蒸汽和油烟在传感器上几乎一样，901 分支必须靠模型。
4. **已接入主流程（2026-12-23）**。`index.html` 现在加载 `src/perception.js`，每个场景帧用规则版实时预测（`?perception=off` 回到场景脚本里的 vision）；`?perception=model` 会加载 `tf.min.js` + 模型，并以摄像头区 `<img>` 作为 `frame.image`。**该图目前是示意画面，不是真实摄像头**，模型结果只作演示，真实摄像头输入仍未接入。
5. **蒸汽训练样本只有 13 张**，且全部同容器同背景。

## 9. 未决项

- [ ] 集成：`frame.image` 字段名与类型定稿（接入模型前置条件）
- [ ] 集成：`vision` 补 `source` / `latencyMs`
- [x] 前端：主流程已接感知模块（2026-12-23，规则版默认；模型模式待真实图像源）
