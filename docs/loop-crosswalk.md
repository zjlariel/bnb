# LOOP 管线与外部实现的交叉分析

LOOP：`bnb-game-delivery`（泡泡堂游戏交付 LOOP），节点：clarify → design → rules → room → client → qa → review → accept → mr → deliver。
判定规则：外部实现已覆盖且经实测有效的节点内容 → **跳过（复用外部实现）**；部分覆盖 → **跳过但记录增量**；未覆盖 → **保留该节点产出**。

| 节点 | 该节点原定内容 | 外部实现对应物 | 实测证据 | 判定 |
| --- | --- | --- | --- | --- |
| clarify 需求定稿 | requirement.md | `README.md`（功能/角色/道具/规则/技术全量）+ `docs/game-design.md`（初稿基线） | 文档对照，见本文末增量表 | **跳过**（以 README 为需求事实源，增量表补差） |
| design 规则与架构设计 | design.md（共享规则契约、同步模型、地图/结算顺序） | `server/protocol.js`（协议注释）、`server/map.js`（地图与序列化）、README「技术」节 | 协议、地图、30Hz 权威模型齐备 | **跳过**（契约以 protocol.js 为准） |
| rules 规则内核实现 | implementation.md + 规则回放验证 | `server/game.js`、`characters.js`、`mounts.js`、`map.js` | `test/game.test.js` 28 用例全过：爆炸/连锁/推箱/踢泡/道具/坐骑/陷阱/胜负 | **跳过** |
| room 房间联机服务 | server.md | `server/lobby.js`、`server/index.js` | `test/room.test.js`、`test/smoke.test.js` 全过（建房/加入/准备/选角/聊天/补位/断线/房主移交） | **跳过** |
| client 客户端实现 | client.md（Phaser 3、输入序号、快照插值、断线重连） | `client/*.js`（Canvas + ES Module，无构建） | 渲染插值（`render.js` pushState/prev-curr）、321 倒计时、插值/音效/结算齐备；**无输入序号、无重连** | **跳过 + 增量**：P1 重连令牌与席位居留；P2 输入序号/预测（可选） |
| qa 联调验证 | test-report.md（双浏览器全流程、四客户端延迟/断线/重连） | `test/smoke.test.js`（真实起服务双客户端全流程）、`tools/perf-sim.js`（6 人压测，手动） | `npm test` 30/30；浏览器实机跑通主流程 | **部分跳过**：主流程与延迟压测已有；**重连场景无实现可测**，转为增量需求验证 |
| review 独立评审 | review.md | 无外部评审文档；本次分析（docs/external-analysis.md）代为评审 | 代码通读 + 测试结果 | **保留**（以本分析作为评审结论，问题已分级） |
| accept 人工验收 | 人工确认 | — | — | **保留**（需真人点验收） |
| mr 发起 MR | mr-body.md | 本次导入分支 + PR | 见仓库 PR | **由本次导入完成**（PR 即交付载体） |
| deliver 交付汇总 | delivery.md | 本文件 + 分析文档 | — | **保留**（汇总增量与遗留风险） |

## 需求增量表（外部实现 vs 初稿 game-design.md）

| 项 | 初稿 | 外部实现（采纳） | 处理 |
| --- | --- | --- | --- |
| 人数 | 2~4 人 | 最多 6 人，真人不足自动 Bot 补位 | 采纳 6 人 + Bot |
| 加入方式 | 房间码 | 大厅房间列表 / 快速加入 / 练习模式 | 采纳（无房间码） |
| 被困时长 | 3 秒 | 4 秒 | 采纳 4 秒 |
| 水泡引信 | 2 秒 | 2.5 秒 | 采纳 2.5 秒 |
| 模拟/广播频率 | 20Hz / 10Hz 快照 | 30Hz 模拟 + 30Hz 快照（grid 按版本增量） | 采纳 30Hz |
| 断线恢复 | 保留 10 秒 + 令牌恢复 | 断线即死亡，重连刷新页面 | **增量 P1**：令牌 + 席位居留 |
| 输入 | 递增序号意图 | 按住方向状态同步（无序号） | 增量 P2（可选）：序号 + 去重 |
| 客户端 | TypeScript + Phaser 3 | 原生 JS + Canvas，无构建 | 采纳；如需 TS 契约另立 P3 |
| 共享规则模块 | 共享 TS 模块 | 协议注释 + 字符串字面量 | 采纳；P3 协议契约测试 |
| 素材 | 原创占位 | 盛大原版素材（学习用途，版权归盛趣/Nexon） | 采纳（已在 README 致谢声明） |

## 结论

主流程（需求 → 规则 → 房间 → 客户端 → 联调）由外部实现完整覆盖并实测通过，可直接作为交付基线；剩余工作收敛为三项增量（重连、输入序号、协议契约），不阻塞当前交付。
