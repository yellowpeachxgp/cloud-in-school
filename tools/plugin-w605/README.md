# W6-05 云端插件验收工具

## 执行环境与写入边界

- 设计执行环境只有 devbox；本机 Mac 不跑测试。Node 工具本身无第三方依赖，但验收执行、
  证明与证据收集统一放在 campus 专用区域。
- `zero-host-proof.mjs` 在 `--work-dir` 内创建并清理一次性 git worktree，在
  `--evidence-dir` 写出 `cloud-zero-host-proof-evidence.json`；运行脚本时另用 tee 写
  `cloud-zero-host-proof-run.log`。灵敏度对照只改写该一次性 worktree 里的 `package.json`
  （追加一个换行后立即恢复），不写入被审分支源码树。
- `build-example-plugins.mjs` 在系统临时目录生成插件工程与 keyring，结束时删除；仓库只保存
  base64 文本 ZIP、公钥和 manifest，绝不保存私钥。验收测试则在仓库外临时目录重新生成 zip，
  模拟第三方发布者的真实位置。
- campus 验收应把 work/evidence 放在 campus-root 内 build/artifacts 区域，便于审计和清理；
  省略 `--work-dir` 时使用系统临时目录，证据结论不变但不在 campus 内留存 scratch。

## 证明入口

```bash
node tools/plugin-w605/zero-host-proof.mjs \
  --main-sha <不含 W6-05 的 main 提交> \
  --plugin-dir <含插件 zip 的目录> \
  --evidence-dir <证据输出目录> \
  --work-dir <campus-build-scratch目录>
```
