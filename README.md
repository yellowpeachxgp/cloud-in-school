# Cloud in School (`cloud-in-school`)

Domestic Campus Cloud Backend, XPEACH SSO Confidential Web BFF, ADR-005 Dynamic Target `T` (`T-30m / T-5m / T`) Triple-Schedule Library Reservation Engine, Parcel Hub Multi-Source Express Aggregation API, Sandboxed Plugin Ecosystem (`dis-extension/v2`), and Operations Console for **Day in School (日在校园)**.

## Architecture & Core Subsystems

1. **Contract-First API (`contracts/openapi/cloud-v1.yaml`)**: 200 项 OpenAPI 3.1.2 操作，其中 188 项注册、12 项预留 (`contracts/endpoints/endpoint-inventory.yaml`).
2. **Confidential Web OIDC BFF (`packages/identity`)**: Zero modification to XPEACH SSO (`https://sso.xpeach.codes/t/acme/.well-known/openid-configuration`). Implements S256 PKCE, single-use `app_ticket` (`<= 60s` TTL), and Refresh Token Family rotation with replay detection (`SESSION_REPLAY_DETECTED`).
3. **KMS Envelope Credential Vault (`packages/crypto`)**: AES-256-GCM with unique 256-bit DEKs wrapped by KEK (`kms_key_id`), strict AAD binding, key rotation, and short-lived HMAC `CredentialAccessPermit`.
4. **School SPI & HAUT Library Provider (`packages/school-spi`)**: SSRF outbound guard, scoped cookie vault, daily window `07:00:00`–`21:30:00` (`Asia/Shanghai`), `SIGN_IN` automation prohibition, and authoritative readback verification.
5. **ADR-005 Dynamic Target `T` Triple-Schedule Engine (`packages/reservations`)**: User-selected target time `T` within official school hours, scheduling `PRECHECK` at `T-30m`, `FINAL_CHECK` at `T-5m`, and `FIRE` at `T`, with CAS state transitions and `RESULT_UNKNOWN` readback-first safety.
6. **Zero-SSO-Change Finance Bridge (`packages/finance`)**: Post-confirmation idempotent debit (`dis:reservation:<orderUUID>:debit:v1`), `PAYMENT_DUE` handling without cancelling confirmed seats, and dual-person refund approval (`dis:reservation:<orderUUID>:refund:v1`).
7. **Parcel Hub (`packages/parcel-hub`)**: Enforces `PROVIDER_AUTHORITY_MATRIX`, OTP/verification SMS blacklist filtering, canonical tracking number deduplication, field-level provenance merge, and opt-in AI assistant consent gates.
8. **Plugin SDK & CLI (`packages/plugin-sdk`)**: `dis-plugin` CLI (`init | validate | package | sign | verify | test`), Ed25519 manifest signature + SHA-256 artifact digest verification, `dis-campus-plugin/v1` legacy adapter, and zero-host-code-change installation.

## Quick Verification

```bash
npm run contract:check
npm test
```


## 上游项目与鸣谢

感谢 [Halo0sama/ExpressAssistant](https://github.com/Halo0sama/ExpressAssistant) 的作者和贡献者。云端快递聚合使用了该项目的领域建模、多来源去重与取件状态处理思路。具体复用范围见[快递模块来源映射](docs/provenance/PARCEL_HUB_UPSTREAM.md)和 [MIT 许可原文](licenses/ExpressAssistant-MIT.txt)。

服务运行和测试使用 [Node.js](https://github.com/nodejs/node)，数据库迁移以 [PostgreSQL](https://github.com/postgres/postgres) 为目标。感谢 [Redis](https://github.com/redis/redis) 社区提供的缓冲服务基础设施。

[配套 Android 客户端](https://github.com/yellowpeachxgp/day-in-school) 的宿舍水电、馆藏、专注计时等功能参考了 [HAUTPocket](https://github.com/rainthink-vanilla/HAUTPocket)，并沿用其对 [ZZUPocket](https://github.com/3beuml/ZZUPocket) 和 [univ-timetable](https://github.com/rainthink-vanilla/univ-timetable) 的传递鸣谢。客户端的界面、端侧识别、教务和水电资料来源见[客户端上游清单](https://github.com/yellowpeachxgp/day-in-school#上游项目与鸣谢)。云端与客户端的具体使用范围见[第三方声明](THIRD_PARTY_NOTICES.md)。

### 构建与交付工具

感谢 [Docker](https://github.com/docker/cli)、[Docker Compose](https://github.com/docker/compose) 和 [Alpine Linux](https://github.com/alpinelinux/aports) 社区。容器构建使用 [Node.js 官方镜像](https://github.com/nodejs/docker-node)。持续集成通过 [actions/checkout](https://github.com/actions/checkout) 获取源码，通过 [actions/setup-node](https://github.com/actions/setup-node) 配置运行时。数据库约束测试还通过 Node.js 内置模块使用 [SQLite](https://github.com/sqlite/sqlite) 内存数据库。上述工具用于构建、测试或部署，不作为业务代码改编来源。

项目采用的 Apache License 2.0 见[授权声明](LICENSE)与[完整许可文本](licenses/Apache-2.0.txt)。

### 控制台与校园服务

控制台使用仓内 [XPeach Web 组件](apps/console/src/ui-sdk.mjs)。正文和等宽字体优先选择系统已安装的 [Inter](https://github.com/rsms/inter) 与 [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono)，缺少时回退到系统字体，未打包这两套字库。校园适配参考[河南工业大学图书馆](https://lib.haut.edu.cn/)及其空间预约系统的公开服务入口。

### 公开协议与数据规范

双仓接口说明采用 [OpenAPI](https://github.com/OAI/OpenAPI-Specification)、[AsyncAPI](https://github.com/asyncapi/spec) 和 [JSON Schema](https://github.com/json-schema-org/json-schema-spec)。数据包规范化参考 [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785)。感谢相关规范的作者与维护者。
