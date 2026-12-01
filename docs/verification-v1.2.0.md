# 1.2.0 验收记录

**状态：已正式发布，公开下载与原生升级验证通过；第三方市场待采集。** 更新于 2026-12-01。本页只记录本轮结果，不沿用 1.1.2 的测试数量或原生环境作为新版本证据。

| 项目 | 当前记录 |
| --- | --- |
| 版本 | 1.2.0；manifest、package 与锁文件同步 |
| 代码与 Mac 测试提交 | `976516bbf715911b8fc10eefcf3ec4f53f9fabfa`；后续文档更新不改变下列 XPI 字节 |
| 验收 XPI SHA-256 | `1f9daf09b7cd5330e4de99012df4fad537e0d245af4ae93ac6acb8ca898e7fca` |
| 安装范围 | Zotero 10.0.7–10.0.*；插件 ID 与更新入口不变 |
| 本地回归、设置 DOM 与发行测试 | Windows 本机：857 项 Node 回归、设置 DOM 测试、32 项 Python 构建/发行测试通过 |
| 四平台回归与构建 | [CI 46609890907](https://github.com/zhangyehao/zotero-fulltext-assistant/actions/runs/46609890907)：Windows、Linux、macOS ARM64 与 Intel 四组全部通过 |
| Windows 原生检查 | Zotero 10.0.8 / `WINNT` / `x86_64-msvc`，**22/22 通过**；隔离进程正常关闭，未单独取得子进程退出码 |
| macOS ARM64 原生检查 | macOS **15.8.2** / `arm64`，Zotero 10.0.8 / `aarch64-gcc3`，**22/22 通过**，进程退出码 **0** |
| macOS Intel 原生检查 | macOS **15.7.9** / `x86_64`，Zotero 10.0.8 / `x86_64-gcc3`，**22/22 通过**，进程退出码 **0** |
| Mac 原生工作流 | [macOS native smoke 46609890939](https://github.com/zhangyehao/zotero-fulltext-assistant/actions/runs/46609890939)，两组使用官方 Zotero 与同一验收 XPI |
| Mac 文件夹权限、原生文件选择器与默认浏览器真实交接 | 未验证 |
| Mac 真实网站登录、跨进程会话恢复与受限 PDF 下载 | 未验证 |
| 公开发行 | `v1.2.0` 于 2026-12-01 16:58:14（北京时间）发布为稳定 latest，标签提交 `451566ce9cb093d39b29b02239973571c68f9cc5` |
| 公开下载与更新清单 | 未使用 GitHub 凭据或 Cookie 下载全部 5 份资产，与标签本地构建逐字节一致；latest 更新清单一致 |
| Windows 原生公开升级 | 全新空文库，Zotero 10.0.8，原版 1.1.2 → 1.2.0，**17/17 通过** |
| 第三方市场 | 2026-12-01 17:01:15（北京时间），syt2 与中文社区生成数据仍为 1.1.2，待自动采集；既有条目没有操作系统限制字段 |

本轮代码回归覆盖生产启动不再依赖 Windows 专用 Edge、下载目录的平台位置、POSIX 路径大小写和未完成下载排除。四平台 CI 执行同一套回归与构建；Linux 本轮没有原生 Zotero 验收，不据此声明 Linux 原生功能已验证。

## 原生检查范围

三组原生检查均使用空白隔离文库和真实安装的候选 XPI，核对插件启用、单一设置注册、内嵌设置页挂载，以及任务、设置、科研通和消息四个标签的存在与切换。使用本地合成 PDF 运行真实 Zotero PDFWorker，再调用安装包中的论文身份核验，结果匹配；检查结束没有生成文献任务。

Windows 记录对应源码 `7bb17419f2c4e0850a8f720a295c9f26bfb652ef`，测试包 SHA-256 与上表及两组 Mac 包完全一致。它证明同一运行包在 Windows 的上述行为，不代表后来修改的 Mac 测试脚本曾在 Windows 运行。后续只改文档时仍须重新构建源码资产并核对 XPI 哈希。

Mac 检查分别在两种原生架构运行，未使用 ARM64 结果代替 Intel。PDF 提取使用合成文件；上表所列网站和系统交互项目仍为未验证，不由这些检查推定。

## 发行后检查

[候选准备 46611387051](https://github.com/zhangyehao/zotero-fulltext-assistant/actions/runs/46611387051) 和 [正式发布 46611796150](https://github.com/zhangyehao/zotero-fulltext-assistant/actions/runs/46611796150) 均通过。发行标签的 [四平台 CI 46611133543](https://github.com/zhangyehao/zotero-fulltext-assistant/actions/runs/46611133543) 通过，XPI 与原生验收包哈希一致。2026-12-01 17:00:48（北京时间）经现有本机代理完成匿名 HTTPS 核验，公开资产与更新清单均匹配；该测试未使用 GitHub 登录状态。

Windows 原生升级于 16:59:37–16:59:55（北京时间）执行：使用未改更新地址的 1.1.2 原包，由原生 `findUpdates` 发现、下载并安装 1.2.0，验证安装字节、运行版本、唯一设置注册、语言与悬赏测试设置保留，以及空任务/消息和未登录状态。使用 Zotero 默认系统代理设置，未另设代理；独立测试进程正常退出，未捕获子进程退出码。没有读取或修改正式文库，也未测试真实文献任务迁移、账号登录或冷重启。

这次发行后的文档补记仅更新 `main`，不替换已发布标签或任何发行资产。市场沿用既有自动采集条目，目录显示旧版时可先使用 GitHub Release 或 Zotero 原生更新入口。

功能见 [更新说明](release-v1.2.0.md)，使用见 [macOS 兼容说明](macos.md)。
