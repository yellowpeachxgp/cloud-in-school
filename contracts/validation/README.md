# 插件清单正式校验

在 Node.js 中导入 `plugin-extension-v2.mjs` 的 `validatePluginManifestContract`，传入未经转换的 JSON 文本及可选的 `hostApiVersion`。默认宿主版本由 Schema 的 `x-dis-validation.hostApi.defaultVersion` 指定。

```js
import { readFileSync } from "node:fs";
import { validatePluginManifestContract } from "./contracts/validation/plugin-extension-v2.mjs";

const source = readFileSync("manifest.json", "utf8");
const verdict = validatePluginManifestContract(source, { hostApiVersion: 2 });
console.log(verdict.valid, verdict.code, verdict.phase);
```

通过时 `valid` 为 true，`code`、`phase` 为 null。拒绝时 `code` 是统一的运行时错误码，`phase` 为 `json_source`、`schema`、`host_api` 或 `legacy_projection`，`issues` 说明失败位置和规则。

- bare Schema 依据 JSON Schema 2020-12 检查解析后的值，覆盖安全相对路径、非空白字符串、字段形状及范围。`validateBarePluginManifestSchema(value)` 用发布文件中的关键字子集执行同一结构校验。调用方也可直接使用所支持的标准 JSON Schema 校验器。
- 正式入口读原始文本，按 `x-dis-validation` 检查重复键、数字记号长度和指定字段的整数字面量，并比较宿主版本区间及当前宿主版本。
- 云端和 Android 各自保留纯 v1 适配器。云端在投影前检查输入字段，拒绝混入 `hostApi` 或 `uiContributions` 的旧草案。正式入口用于 v2 清单；纯 v1 按宿主原有格式适配后，再校验投影得到的 v2 清单。

使用已解析对象的 SDK 调用可检查结构和宿主区间；词法判定只适用于原始文本或解析器保留的数字记号。文件内容完整性、密码学验签与授权由安装和执行链路继续校验。
