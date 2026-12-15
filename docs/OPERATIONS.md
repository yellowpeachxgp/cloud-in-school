# Campus Cloud Operations & Deployment Runbook

> **脱敏与目录约定（D16）**：本文档仅描述通用架构、发布规范与安全红线。所有运维目录与入口均使用占位符（如 `<deploy-root>`、`<release-dir>`、`<backup-dir>`、`<data-dir>`、`<cloud-base-url>`、`<console-base-url>`），严禁在仓库文档、脚本、提交、PR 或日志中写入具体生产主机路径、备份时间戳目录、真实 IP、账号、环境变量实值或线上业务数据统计。

## 1. Deployment Topology & Service Units (`【已停用的历史后端地址】`)

- Domestic Campus Cloud runs behind a TLS reverse proxy (`campus.yellowpeachxgp.com`) via either Docker Compose (`docker-compose.yml`) or managed host service units (e.g. `systemd`), with API bound locally (such as `127.0.0.1:18080`) and Operations Console bound locally (such as `127.0.0.1:18081`).
- XPEACH SSO runs on `【已停用的历史公网入口】` (`sso.xpeach.codes/t/acme`).
- Current release runs **4 managed service units**:
  - `api` (`apps/api/src/main.mjs`): 核心 HTTP API、三阶段调度扫描器（`PRECHECK`/`FINAL_CHECK`/`FIRE`）、独立扣费重试工作循环及 E2EE 同步生命周期清理循环；**唯一允许读写快照/主状态存储的写者**。
  - `console` (`apps/console/src/main.mjs`): 运营与管理控制台。
  - `finance-bridge` (`apps/finance-bridge/src/main.mjs`): 隔离资金桥接服务，唯一允许持有内部服务凭证对接 SSO 钱包调账的组件。
  - `mock-school` (`apps/mock-school/src/main.mjs`): Mock / 沙箱学校适配服务（用于 `MOCK_ONLY` 模式与受控验收）。
- Runtime directory placeholders:
  - `<deploy-root>`: 当前生效部署入口目录（切流后指向当前 `<release-dir>`）。
  - `<release-dir>`: 不可变的版本化发布产物目录（不含 `.git`）。
  - `<data-dir>`: 持久化状态目录（例如存放 `CLOUD_SNAPSHOT_PATH` 指向的 `<data-dir>/cloud-state.json` 及配套状态文件）。
  - `<backup-dir>`: 升级前或回滚前创建的完整成套备份归档目录。

## 2. Emergency School Kill-Switch

To immediately halt all automated library operations for a school and downgrade to `MOCK_ONLY`:

```bash
curl -X POST https://campus.yellowpeachxgp.com/api/v1/admin/schools/haut/kill-switch \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"kill_switch": true}'
```

## 3. Place-Status Operations Moderator Grants

`place.status.moderate` is never implied by a global role, SECURITY_AUDITOR, or an ordinary campus binding. Deployment operators provision it only through startup-managed configuration in the store the API reads:

```bash
CLOUD_OPERATIONS_SCHOOL_GRANTS='[{"cloud_user_id":"<cloud-user-uuid>","school_id":"haut","permission":"place.status.moderate","granted_by_ref":"<change-ref>"}]'
```

Keep the value as one-line JSON, then restart the API. Startup reconciles entries before opening the socket. Removing an entry and restarting revokes that bootstrap-managed grant; manually written active grants with the same scope are not revoked. Every grant/revoke is audit-recorded without exposing a public moderation-provisioning API.

## 4. 无 `.git` 发布目录与版本核对

受管发布目录 `<deploy-root>` 与版本目录 `<release-dir>` 应保持为无 `.git` 元数据的纯净发布包，**不得依赖 `git rev-parse` 或 git 工作树状态判断线上版本**：

- **版本标记文件**：构建/解包 `<release-dir>` 时必须写入 `<release-dir>/RELEASE_COMMIT`（记录目标发布的 Git Commit SHA，建议完整 40 位 SHA）。
- **已部署提交核对**：切流后通过读取 `<deploy-root>/RELEASE_COMMIT` 核验当前运行版本，并与发布单和目标分支提交对齐：

```bash
cat <deploy-root>/RELEASE_COMMIT
```

- **离线演练备注**：在无 `.git` 的发布目录副本上运行全量回归测试时，少数调用 `git` 命令检查仓库元信息的测试项可能因缺少 `.git` 目录而失败，排障时需与业务/迁移缺陷严格区分。

## 5. Database Migrations (`0001`–`0011`)

迁移文件位于 `packages/db/migrations/`，按文件名排序依次加载；运行时快照存储与 PostgreSQL schema 均跟踪对应的迁移版本基名（去掉 `.sql` 后缀，共 **11** 项）。

| 编号 | 正向迁移脚本 (`packages/db/migrations/`) | 回滚脚本 (`packages/db/migrations/`) | 用途说明 |
|---|---|---|---|
| `0001` | `0001_initial_campus_cloud.sql` | `0001_initial_campus_cloud.down.sql` | 核心身份与设备会话（`cloud_users`、`user_identities`、`cloud_device_sessions`）、学校集成与绑定、授权同意与加密凭据库、预约计划/任务/订单、资金操作 Saga、Outbox、安全审计、通知与管理员角色绑定 |
| `0002` | `0002_triple_schedule_and_parcel_hub.sql` | `0002_triple_schedule_and_parcel_hub.down.sql` | ADR-005 三阶段调度事件（`booking_schedule_events` 及计划/任务调度字段）、ADR-006 签名插件基础表（`installed_plugins`）、ADR-007 包裹中心（`parcel_*`） |
| `0003` | `0003_three_axis_reservation_state_and_attempts.sql` | `0003_three_axis_reservation_state_and_attempts.down.sql` | 预约三轴状态模型（用户意图、外部执行、校方取消、计费状态）、授权版本 `auth_version` 溯源及持久化执行尝试表（`reservation_attempts`） |
| `0004` | `0004_cloud_users_status_check_forward.sql` | `0004_cloud_users_status_check_forward.down.sql` | 向前升级 `cloud_users.status` 域 `CHECK` 约束以支持 `'DELETED'`（保留复合约束与已有行；`.down.sql` 具备防误降级保护，见下文回滚说明） |
| `0005` | `0005_community_groups.sql` | `0005_community_groups.down.sql` | 校内范围社区群组、成员任期周期与单活跃约束、邀请码（`groups`、`group_members`、`group_invites`，CT-01） |
| `0006` | `0006_availability_polls.sql` | `0006_availability_polls.down.sql` | 隐私最小化忙闲共享（限时量化时间块 `availability_shares`、`busy_blocks`）、时间投票与确认群日程（`meeting_polls`、`poll_options`、`poll_votes`、`confirmed_group_events`，CT-02） |
| `0007` | `0007_ledger_dorm_collaboration.sql` | `0007_ledger_dorm_collaboration.down.sql` | 仅追加整数分群账本与双边结算（`ledger_*`、`settlements`，不执行支付）、宿舍值日轮换与调班（`duty_*`）、非官方报修协作（`repair_*`，CT-03） |
| `0008` | `0008_place_status.sql` | `0008_place_status.down.sql` | 校园地点图谱（`campus_graph_places`，引导数据标记 `UNVERIFIED`）、带 TTL 的用户实况上报/聚合/订阅/举报及显式按校运营审核授权（`place_reports`、`place_status_view`、`place_report_flags`、`place_status_subscriptions`、`operations_school_grants`，CT-04） |
| `0009` | `0009_content_pack_catalog.sql` | `0009_content_pack_catalog.down.sql` | 公开资料签名内容包目录、不可变版本、维护者审核分离与频控窗口（`content_pack_submissions`、`content_pack_reviews`、`content_pack_versions`、`content_pack_rate_windows`，CT-06） |
| `0010` | `0010_e2ee_sync_block_storage.sql` | `0010_e2ee_sync_block_storage.down.sql` | 端到端加密纯密文同步块存储、设备会话、游标、反复活墓碑与配额频控（`sync_*`，零明文/零密钥列，CT-07） |
| `0011` | `0011_plugin_security_foundation.sql` | `0011_plugin_security_foundation.down.sql` | 插件安全底座：发布者信任、不可变签名版本、账号+学校隔离安装与权限授权、隔离存储/缓存及熔断/Kill-Switch 运行态（`plugin_publishers`、`plugin_versions`、`plugin_installations`、`plugin_permission_grants`、`plugin_storage_entries`、`plugin_cache_entries`、`plugin_runtime_states`） |

## 6. Post-Deploy Read-Only Verification (`readyz` 与核心端点核验)

每次发布、重启或恢复后，按以下清单执行只读核验（不产生业务写入）：

1. **就绪检查 `GET <cloud-base-url>/readyz`**
   - 预期 HTTP `200`，响应 `code = "READY_OK"` 且 `data.ready = true`（服务正在排空或 KMS 离线时返回非 `200` 及 `READINESS_UNAVAILABLE`，用作反向代理/负载均衡摘流依据）。
   - 核对 `data.migrations_applied` **恰好包含 `0001`–`0011` 共 11 项**版本基名：
     `0001_initial_campus_cloud`、`0002_triple_schedule_and_parcel_hub`、`0003_three_axis_reservation_state_and_attempts`、`0004_cloud_users_status_check_forward`、`0005_community_groups`、`0006_availability_polls`、`0007_ledger_dorm_collaboration`、`0008_place_status`、`0009_content_pack_catalog`、`0010_e2ee_sync_block_storage`、`0011_plugin_security_foundation`。
   - 核对 `data.school_providers`（如 `["school.haut.library"]`）及 `data.redis_buffer.connected` 符合部署预期。
2. **存活检查 `GET <cloud-base-url>/healthz`**
   - 预期 HTTP `200`，`code = "HEALTH_OK"`，`data.status = "ok"`。
3. **契约与路由登记核对 `GET <cloud-base-url>/api/v1/openapi.json`**
   - 预期 HTTP `200`，`code = "OPENAPI_SPEC"`，`data.registered_operations` 与当前发布基线一致。
4. **预留论坛与私信端点检查（D2 / CT-05）**
   - `GET <cloud-base-url>/api/v1/boards` 必须返回 HTTP `501`，错误码 `code = "FEATURE_NOT_ENABLED"`（`detail.feature = "community.forum"`）；不得返回 `404`（路由缺失）或 `200`（误开启）。
5. **受保护业务路由存在性检查（匿名只读探测）**
   - 对 `GET /api/v1/me`、`GET /api/v1/groups`、`GET /api/v1/sync/devices`、`GET /api/v1/content-packs` 发起未携带令牌的只读请求，预期全部返回 HTTP `401`（确认路由已注册且鉴权守卫生效，非 `404`）。
6. **服务单元与控制台状态**
   - 核对 `api`、`console`、`finance-bridge`、`mock-school` 4 个服务单元均处于 `active` 健康态，重启计数无异常递增，启动日志无未处理报错。
   - 核对 `<console-base-url>` 返回 HTTP `200`。
   - 核对 `<deploy-root>/RELEASE_COMMIT` 与目标发布提交一致。

## 7. Upgrade & Rollback Safety Red Lines (升级与回滚安全红线)

### 7.1 单 API 写者原则（严禁双活）

- 任何时刻只能有**唯一一个** `api` 实例挂载并写入同一个 `<data-dir>`（快照文件 `cloud-state.json`）或主状态库。
- **严禁双活写同一快照/数据库**，禁止在新旧版本同时运行期间共享 `<data-dir>`，防止后写覆盖、三阶段预约重复触发或资金扣费状态分裂。

### 7.2 升级前停旧写者、离线演练与成套备份

1. **窗口与调度前置确认**：升级前确认维护窗口内无临近到期的预约调度事件（`PRECHECK`/`FINAL_CHECK`/`FIRE`）；必要时先启用学校级 `kill_switch` 阻断自动写入。
2. **离线副本迁移演练**：将 `<data-dir>` 快照复制到隔离的临时演练目录，配合 `<release-dir>` 新版代码执行离线加载演练，核对已有实体记录数与业务关键字段保持一致且 `migrations_applied` 完整补齐至 `0011`；**严禁直接拿线上 `<data-dir>` 做演练**。
3. **停止旧写者并验证排空**：
   - 先停止旧 `api` 服务单元，触发优雅停机控制器（`draining_started` → 停后台扫描/重试定时器与新 HTTP 写入 → 等待在途任务 `drained: true` → 同步落盘 `flushSnapshotStrictSync` → 关闭监听退出）。
   - 核对停机日志与进程列表，确认旧 `api` 已完全退出、无残留写者，且未出现 `drain_deadline` 或 `persist_failed` 异常。
4. **创建完整成套备份（`<backup-dir>`）**：在旧写者完全停止且快照已落盘后，将以下内容成套归档至 `<backup-dir>`：
   - 停机后的完整 `<data-dir>`（含快照文件）；
   - 旧版代码归档与旧目录树；
   - 对应版本的服务单元定义与运行环境配置归档（妥善存放在受控运维备份区，绝不入库）；
   - 覆盖以上全部备份文件的校验清单 `SHA256SUMS`，并立即执行 `sha256sum -c SHA256SUMS` 校验通过。
5. **切换、拉起与核验**：将 `<deploy-root>` 切换至 `<release-dir>`，确认 `<deploy-root>/RELEASE_COMMIT` 无误后按序启动 4 个服务单元，并执行第 6 节全部只读核验项。

### 7.3 回滚不可逆规则与受控恢复流程

- **前向不可逆约束**：新版快照格式与 `0003`–`0011` 迁移新增了集合、字段与约束。**一旦新版运行并产生新写入，旧版代码严禁直接接管当前快照或已升级数据库**，否则可能导致新字段静默丢失、结构不兼容或业务状态损坏。
- **回滚前必须执行“先停、先备、再对账”**：
  1. **停写者**：先停止新版 `api`（及需要协同停机的从属单元），验证完全排空退出，确保零并发写者。
  2. **备份现态**：在执行任何恢复前，先将当前 `<data-dir>` 与运行态完整备份至新的现场留存目录并生成 `SHA256SUMS`，严禁直接覆盖销毁故障现态。
  3. **业务对账**：比对当前停机快照与升级前 `<backup-dir>` 基线，逐项核查升级窗口内是否存在新增的预约计划/任务/执行尝试、订单或资金操作（`reservation_*`、`finance_operations`、`refund_requests`）等关键写入。服务社排班、群成员变更和账号擦除也须按第 7.4 节核对。
  4. **判定恢复策略**：
     - **仅在确认无新增预约/资金写入，且第 7.4 节的排班、身份与擦除检查全部通过时**：先校验 `<backup-dir>/SHA256SUMS`，随后将旧版代码、停机基线 `<data-dir>` 与旧版服务单元/配置**成套恢复**，核对 `<deploy-root>/RELEASE_COMMIT` 与旧版提交一致后再拉起单个 `api` 写者，并复跑第 6 节只读核验。
     - **若已存在新增预约、资金、排班、群成员或擦除写入，或无法确认写入范围**：**禁止用旧备份直接覆盖恢复**。应保持停写，转为向前修复（roll-forward）或先完成人工对账迁移方案。学校级 `kill_switch` 无法阻止群排班、考勤和擦除写入。
- **PostgreSQL 迁移 `.down.sql` 回退补充**：
  - 仅在遵循上述对账前提下按严格逆序（`0011` → `0001`）执行对应 `.down.sql`。
  - 回退 `0004_cloud_users_status_check_forward.down.sql` 时，若 `cloud_users` 中存在 `status = 'DELETED'` 行且存在复合 `CHECK` 约束，脚本默认 fail-closed 拒绝回退；必须在同一事务中显式设置 `SET LOCAL cloud.migration_0004_confirm_deleted_demotion = 'ARCHIVE_DELETED_AT_TO_AUDIT';`，将原状态与删除时间归档至 `cloud_users_0004_rollback_audit` 后再降级状态，严禁手工删除复合约束。

### 7.4 服务社排班快照的降级与恢复（J23）

服务社按群将数据保存到 `cloud-state.json` 的 `shiftOrganizations` 数组，每项为群编号与组织记录组成的键值对。排班没有新增 SQL 迁移。旧写者即使能成功启动，也可能在正常保存或停机落盘时丢弃不认识的字段。**禁止把现态目录交给不认识排班字段的版本试启动。**

1. **停写并分开留存。** 按第 7.2 节排空唯一写者，关闭自动拉起。分别保留升级前备份、当前完整数据目录的只读留存件和隔离演练副本。保留原快照、存在的 `cloud-state.json.intent`、`.ciphertext` 与 `.content-artifacts` 侧车目录，以及对应代码、配置和提交号。为两套留存件分别生成并核对 `SHA256SUMS`。禁止删除提交意图、手改 JSON 或用单个快照覆盖整套目录。
2. **确认最后一次提交。** 若存在提交意图、停机超时或存储结果未知，保持停写。只用识别排班字段的版本在隔离副本上执行恢复和摘要核验。摘要不匹配、侧车缺失或无法确定最后耐久版本时停止切换，保留原件交由存储负责人处理。不要另起幂等键重发报名、审批或考勤。
3. **比较业务状态。** 核对两套快照的排班字段有无、完整内容摘要及各组版本。逐组核对规则版本、任期、周状态、班次与容量、正选与候补顺序、请假与代班审核、本人核对、周结更正历史、幂等回执，并与群身份和擦除记录交叉核对。总数不变也可能发生交接、更正或擦除。只记录版本、汇总数与核验结论，禁止将身份证明、考勤理由、完整回执或快照内容写入日志。
4. **选择恢复版本。** 只要存在应保留的排班数据、升级后发生过业务变更或擦除、或者差异无法解释，就保持停写并使用兼容版本向前修复。不能把新字段摘出后交给旧写者，也不能用升级前的旧成员或旧说明恢复已擦除的数据。仅当升级前备份与旧版成套、无需保留排班字段、没有任何需保留的新写入且校验全部通过时，按第 7.3 节在独立目录恢复整套旧版。
5. **恢复前复验。** 兼容版本先在隔离副本上核对当前周及已封账周，严格保存后重启再读。确认人数、候补顺序、审核状态、更正前后值和原键回执一致，已撤销的成员无权访问，擦除过的标识与说明在当前行和历史前后值中均为零。旧格式重复的理由字段由兼容版本加载时清理，清理须在再次落盘后核实。复验失败时禁止切换。通过后仅启动一个写者并执行第 6 节只读核验。
