# 本机后台全文接口

从 1.3.0 起，已获 Zotero 本机 API 授权的工具可以把个人文库中的指定条目交给全文助手，在后台排队获取 PDF，并查询结果。适合 RIS 导入后继续补全文等场景。插件提供全文接口，不负责解析或导入 RIS；外部导入 helper 单独维护，不包含在 XPI 或本仓库源码包内。

**Node.js 内置 `fetch` 调用最低要求 1.3.1。** 已发布的 1.3.0 会把 Node 默认附带的 `Sec-Fetch-Mode: cors` 误判为网页并返回 `403 BROWSER_REQUEST_REJECTED`；它并不能证明授权失败。请升级至含修复的 1.3.1 或更新正式版。1.3.1 对此请求头作兼容处理，原生 key、Server-ID 和网页请求限制继续保留。

Windows 和 macOS 使用同一个接口和安装包，Zotero 安装范围保持 **10.0.7–10.0.***。本版实际测试与发行状态见 [验收记录](verification-v1.3.1.md)；1.3.0 的发现过程保留在 [历史验收记录](verification-v1.3.0.md)。

## 调用前提

Zotero 正在运行、全文助手已启用，且 Zotero 自带的本机 API 已由用户开启。调用方需要已经获准访问该实例的本机 API key 与匹配的 Server-ID；需要持续轮询时，应使用用户此前允许持续使用的原生授权。它们不是 OpenAlex、CORE、Semantic Scholar 的 key，也不是直接拿 Zotero 网站 API key 来替代。

插件继承 Zotero 的 `LocalAPI.Root`，沿用原生 API 版本、实例身份、写权限和文库检查。它不启动额外服务、不修改本机 API 开关、不打开另一套授权界面，也不读取授权注册表。未授权时由调用方处理已有的原生授权流程；下面的示例只使用已具备的授权，不自动申请授权。

默认地址为 `http://127.0.0.1:23119`。接口仅供本机工具调用，拒绝普通网页环境的请求；不要从网页控制台尝试调用。两种操作都使用 `POST`，包括状态查询，因此查询也需要同一套原生写授权。

请求头：

| 请求头 | 值 |
| --- | --- |
| `Content-Type` | `application/json` |
| `Zotero-API-Version` | `3` |
| `Zotero-API-Key` | 调用方已有的本机授权 key |
| `Zotero-Server-ID` | 已授权 Zotero 实例的身份值 |

不要把 key 放入 URL、命令行参数、源码或公开日志；插件拒绝 URL 中的 `key` 参数。调用方应从自己的安全存储读取，或由启动程序通过环境变量传入。状态响应包含原生 Server-ID，以及 `Fulltext-Assistant-API-Version: 1`、`Fulltext-Assistant-Version` 和 `Cache-Control: no-store`。

## 提交全文请求

`POST /api/users/0/fulltext-assistant/v1/capture`

```json
{
  "requestId": "02f4c2da-7827-4ca1-8078-d28fd8725de5",
  "itemKeys": ["ABCD1234", "EFGH5678"],
  "allowAssist": false
}
```

示例 key 仅演示格式，应换成调用方已导入或查重确认的真实条目 key。`0` 表示当前个人文库，不需要同步账号；不支持群组文库。

| 字段 | 规则 |
| --- | --- |
| `requestId` | 建议使用新生成并在提交前保存的 UUID。实际接受 16–80 位 ASCII 字母、数字、下划线或连字符，首位须为字母或数字。 |
| `itemKeys` | 1–100 个不重复的条目 key，每个为 8 位大写字母或数字。必须是当前个人文库中未删除的普通文献条目，不能直接传附件或笔记。 |
| `allowAssist` | 只能省略或传 `false`；`true` 会被拒绝。 |

请求中的条目会先逐一检查；存在无效 key 或不合格条目时，本次请求不入队。不要为修正一个 key 而在不确定原请求结果的情况下反复生成新 ID；先查询原请求。

接受请求返回 **HTTP 202**。这表示请求被接收，不表示 PDF 已取得。后台处理遵循以下规则：

1. 已有可用本地 PDF：跳过，不创建或修改全文任务。
2. 已有全文任务：关联并保持现状；不重新执行已停止的任务、不覆盖旧任务的科研通授权。已有求助继续按此前用户授权处理。
3. 没有 PDF、没有任务：添加到现有队列，按已配置的全文来源与额度获取；不会弹出设置页、自动打开网站或新增科研通求助。

新任务显示在现有的 **全文助手 → 任务** 面板中；后台提交不会自动弹开该页面。多次导入的任务追加到同一全局队列，“进行中／需网页登录／待兜底／已获取”四个筛选显示最近一次提交的批次，“未完成／全部历史”跨批次保留。已有 PDF 的条目仅计入跳过统计，不新增任务行。当前没有专门的 RIS 批次列表或导入来源标记。

仍需登录、验证或人工核对时，调用方展示对应状态，由用户回到全文助手处理。

## 查询结果与重试

`POST /api/users/0/fulltext-assistant/v1/status`

```json
{
  "requestId": "02f4c2da-7827-4ca1-8078-d28fd8725de5"
}
```

成功返回 **HTTP 200**。提交和查询返回相同结构：`apiVersion`、`pluginVersion`、`requestId`、`libraryID`、请求状态 `status`、`settled`、提交时间、提交计数 `summary`、逐条结果 `items` 与当前计数 `counts`。提交仍在进行时 `summary` 可以为空。

`items` 每项包含 `itemKey`、`taskID`、提交时的 `outcome`、当前 `status`、底层任务 `state`、`attachmentID`、`source`、`discoveryProvider` 和 `pdfHost`。它不会返回题名、完整下载网址、本地文件路径、凭据或其他请求的任务。

| 条目 `status` | 含义与下一步 |
| --- | --- |
| `available` | 已重新检查并找到实际可用的本地 PDF，`attachmentID` 是对应附件 ID。 |
| `pending` / `running` | 提交或获取仍在处理；可稍后查询。 |
| `needs_login` | 需要网页访问、登录、验证或手动下载；后台查询不会打开网页。 |
| `needs_review` | 需要人工核对，或原已获取记录对应的文件现已缺失；不能按已成功处理。 |
| `waiting_assistance` | 关联的已有科研通任务仍在等待或检查应助文件；不代表此次接口新发起了求助。 |
| `paused` | 原任务处于暂停状态；接口不自动恢复。 |
| `not_found` | 当前任务未找到全文或已关闭；需要用户决定下一步。 |
| `missing_item` / `interrupted` / `error` | 条目已不存在、提交中断或处理失败；保留原请求 ID 供诊断。 |

请求状态为 `starting`、`running`、`completed`、`needs_action`、`interrupted` 或 `error`。`settled: true` 只表示当前无需继续等待自动处理，**不等于全部取得全文**；只有全部条目的当前状态均为 `available` 时才返回 `completed`。`counts` 分别给出总数、可用数、运行数、需操作数和失败数。

请求先持久化再交给队列。同一 `requestId` 搭配**完全相同、顺序一致**的 `itemKeys` 再次提交，只读取原请求结果；不会重新排队。换了列表或顺序却复用该 ID，返回 `409 REQUEST_CONFLICT`。连接超时后先查询原 ID，必要时以同一 ID、同一列表重发；不要把超时直接当成“没有提交成功”。

重启后回执仍可查询；提交过程中断时会尝试关联已经存在的任务，并报告中断，不悄悄再次执行剩余条目。需要重试的旧任务由用户在插件中操作；换一个请求 ID 也不会强制重启已有任务。

请求回执最多 500 条。提交已结束且超过 30 天的回执，在下一次新请求时清理；清理不影响全文任务和附件。近期记录达到上限时，新请求返回 `429 REQUEST_LIMIT_REACHED`，不会为了接收新请求而删除近期回执。回执清理后不再保证原 ID 可查，不应把它当作永久历史存储。

## 跨平台 Node.js 示例

以下代码可保存为 `fulltext-request.mjs`，使用带内置 `fetch` 的 Node.js 20 或更新版本，以及全文助手 **1.3.1 或以后**。由调用方的启动程序从安全存储设置 `ZOTERO_LOCAL_API_KEY` 和 `ZOTERO_SERVER_ID` 两个环境变量；示例不输出它们，也不自动授权。不要把真实 key 复制到下面的运行命令中。

```javascript
const [operation, requestId, ...itemKeys] = process.argv.slice(2);
const key = process.env.ZOTERO_LOCAL_API_KEY;
const serverID = process.env.ZOTERO_SERVER_ID;

async function main() {
  if (!key || !serverID) {
    throw new Error("Missing existing Zotero local API authorization.");
  }
  if (!["capture", "status"].includes(operation) || !requestId) {
    throw new Error("Usage: node fulltext-request.mjs capture|status requestId [itemKeys...]");
  }
  if (operation === "status" && itemKeys.length) {
    throw new Error("Status accepts a request ID only.");
  }
  const body = operation === "capture"
    ? { requestId, itemKeys, allowAssist: false }
    : { requestId };
  const response = await fetch(
    `http://127.0.0.1:23119/api/users/0/fulltext-assistant/v1/${operation}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Zotero-API-Version": "3",
        "Zotero-API-Key": key,
        "Zotero-Server-ID": serverID,
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (response.headers.get("Zotero-Server-ID") !== serverID) {
    throw new Error("Zotero instance identity changed; verify it before retrying.");
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}; keep the same request ID when checking the result.`);
  }
  const result = await response.json();
  console.log(JSON.stringify({
    requestId: result.requestId,
    status: result.status,
    settled: result.settled,
    counts: result.counts,
    items: result.items,
  }, null, 2));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
```

命令只传非敏感请求 ID 和目标条目 key。先生成并保留本批次 UUID，然后提交和查询同一个 ID：

```sh
node fulltext-request.mjs capture 02f4c2da-7827-4ca1-8078-d28fd8725de5 ABCD1234 EFGH5678
node fulltext-request.mjs status 02f4c2da-7827-4ca1-8078-d28fd8725de5
```

调用方可每隔数秒查询一次，遇到 `settled: true` 或达到自己的等待上限就停止轮询，保留请求 ID 以便之后查询。这里只演示一次提交或查询，不替调用方创建持续轮询进程。

## 常见问题

| 结果 | 处理 |
| --- | --- |
| 连接被拒绝或没有接口 | 检查 Zotero 是否运行、本机 API 是否由用户启用、插件是否为支持此接口的版本；不自动更改开关。 |
| 原生授权或 Server-ID 错误 | 在调用方核对当前实例与已有授权；不要改用旧实例的凭据或绕过原生检查。 |
| Node 在 1.3.0 收到 `403 BROWSER_REQUEST_REJECTED` | 这是已知默认请求头兼容缺陷，升级至含修复的 1.3.1 或以后；不要把它当作 401 而反复重新授权。 |
| `400 INVALID_ITEM_KEYS` / `404 ITEM_NOT_FOUND` | 核对个人文库条目 key、普通文献类型、删除状态；附件与笔记不能直接提交。 |
| `403 ASSIST_NOT_ALLOWED` | 只提交 `allowAssist: false`；科研通求助由用户在插件中明确操作。 |
| `409 REQUEST_CONFLICT` | 使用原始列表查询旧请求；确为另一批次时创建另一个请求 ID。 |
| `404 REQUEST_NOT_FOUND` | 请求未被保存或回执已清理；结合本地提交记录核对，不能仅因此推断全文任务不存在。 |
| `429 REQUEST_LIMIT_REACHED` | 近期回执已达上限，停止新增请求；不要自动删除数据或循环换 ID。 |
| `503 AUTOMATION_UNAVAILABLE` | 请求记录不可读、保存失败或服务正在停止；普通插件可继续工作。保留记录，勿用空文件覆盖。 |

本机存储与隐私见 [隐私说明](../PRIVACY.md)；维护约束见 [UPDATING.md](UPDATING.md)。
