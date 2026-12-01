# 1.2.0 验收记录

**状态：候选验收通过。** 更新于 2026-12-01，正式发行与市场展示以 Release 和各目录实际结果为准。本页只记录本轮结果，不沿用 1.1.2 的测试数量或原生环境作为新版本证据。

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
| 公开发行、更新清单与第三方市场 | 待发行后独立核实 |

本轮代码回归覆盖生产启动不再依赖 Windows 专用 Edge、下载目录的平台位置、POSIX 路径大小写和未完成下载排除。四平台 CI 执行同一套回归与构建；Linux 本轮没有原生 Zotero 验收，不据此声明 Linux 原生功能已验证。

## 原生检查范围

三组原生检查均使用空白隔离文库和真实安装的候选 XPI，核对插件启用、单一设置注册、内嵌设置页挂载，以及任务、设置、科研通和消息四个标签的存在与切换。使用本地合成 PDF 运行真实 Zotero PDFWorker，再调用安装包中的论文身份核验，结果匹配；检查结束没有生成文献任务。

Windows 记录对应源码 `7bb17419f2c4e0850a8f720a295c9f26bfb652ef`，测试包 SHA-256 与上表及两组 Mac 包完全一致。它证明同一运行包在 Windows 的上述行为，不代表后来修改的 Mac 测试脚本曾在 Windows 运行。后续只改文档时仍须重新构建源码资产并核对 XPI 哈希。

Mac 检查分别在两种原生架构运行，未使用 ARM64 结果代替 Intel。PDF 提取使用合成文件；上表所列网站和系统交互项目仍为未验证，不由这些检查推定。

功能见 [更新说明](release-v1.2.0.md)，使用见 [macOS 兼容说明](macos.md)。
