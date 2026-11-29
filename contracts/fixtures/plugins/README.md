# 插件清单共享夹具

云端 SDK 与 Android 从 `valid/` 和 `invalid/` 读取同一批 `dis-extension/v2` 清单。

- `valid-*.json` 必须通过正式 Schema 和两端运行时校验。
- `invalid-<runtime_validation_code>-*.json` 必须在两端得到文件名中的错误码。

现有 72 份夹具覆盖必填字段、兼容别名与迁移标记、整数和字符串边界、六个公开槽位、保留槽位、权限、HTTPS 来源、声明式命令、路径安全和签名结构。安全相对路径、空白及长度由 Schema 检查。正式契约入口读原始 JSON，并执行声明的词法、宿主 API 区间和云端旧版投影前检查。门禁逐件输出 bare Schema 与正式入口的判定。签名夹具验证清单结构，密码学验签由签名包测试覆盖。
