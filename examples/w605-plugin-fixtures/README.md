# W6-05 插件端到端夹具

本目录保存由 cloud-in-school `tools/plugin-w605/build-example-plugins.mjs` 真实调用 W6-01b `dis-plugin` 工具链（keygen/init/sign/pack/verify/simulate/doctor）生成的验收包。

- `cn.edu.haut.repair-club-*`：官方示例「计算机服务社维修预约」v1.0.0/v1.1.0；v1.1.0 新增 `storage.scoped` 权限，用于验收升级权限确认。
- `org.thirdparty.study-room-*`：第二个发布者密钥签名的非官方示例，用于 AC-35 零修改宿主验收。
- `publisher-keys.json` 只含公钥。生成用私钥位于临时 keyring，已在构建结束时删除；仓库与测试都不得包含私钥。
- ZIP 以 base64 单行文本入库，避免把二进制传输格式误当宿主源码；测试解码后走正式严格 ZIP/签名/摘要安装链。

重新生成：

```bash
node tools/plugin-w605/build-example-plugins.mjs --out <输出目录>
```

每次生成都会使用新的临时密钥，因此字节和公钥会变化；验收语义依赖签名链与权限状态机，而不是固定密钥值。
