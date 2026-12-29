# Inwit 鸿蒙版

这是一套使用 ArkTS、ArkUI 和 Stage 模型的 HarmonyOS 客户端，适配手机、折叠屏和平板。默认连接 `https://inwit.aimo.plus`，与 Expo 端共用账号、资料、卡片、任务和复习进度。

登录后从「今日」开始。写下笔记或问题，点「导入」选取资料。点开一篇文档，选中原句就能批注、制卡或提问。回到「复习」，想好答案再翻面，选择「忘了」「模糊」或「想起来了」。

[界面设计规范与组件用法](DESIGN.md) · [验收结果与后续工作](VALIDATION.md)

## 页面与操作

以 [Expo 路由](../mobile/app) 的 19 个页面为对照，两个布局文件不计入。鸿蒙入口在 [Index.ets](entry/src/main/ets/pages/Index.ets)。手机底部有六个常用入口。窗口宽度达到 700 vp 后导航移到左侧，今日、复习和我的利用双栏显示。明暗配色、品牌标识和图标与移动端共用来源。

| Expo 页面 | 鸿蒙入口 | 可用操作 |
| --- | --- | --- |
| `login` | 登录 | 邮箱密码、注册、个人接口令牌、服务端启用的统一登录 |
| `(tabs)/index` | 今日 | 快速记录、识别提问、切换主题、拍照、导入、写文档、复习提醒、最近文档、主题建议和批注回顾 |
| `(tabs)/docs` | 文档 | 速记、提问、本机草稿、导入、按主题和消化状态筛选、分页、摘要开关、更多菜单与长按管理、重命名、移动和回收 |
| `search` | 今日或文档右上角 | 搜索文档、卡片、批注并定位原文 |
| `docs/[id]` | 文档详情 | 页签切换、目录、阅读进度、字号与行距、编辑与自动保存、图片、公式、表格、PDF 翻页与摘录、批注、选段制卡、确认或跳过卡片、编辑问答、脑图节点和版本恢复 |
| `chat` | 今日右上角或文档内提问 | 引用选段和最多 5 篇文档、选择模型、查看回复和操作记录、停止、重试、历史对话 |
| `(tabs)/review` | 复习 | 任务量、近期统计、到期预测、打卡、薄弱卡片、周报、复习参数 |
| `review/session` | 开始复习 | 问答和挖空、翻面、三档反馈、原文跳转、暂停和回收卡片 |
| `(tabs)/topics` | 主题 | 新建、编辑、归档、恢复、处理建议 |
| `topics/[id]` | 主题详情 | 知识地图、节点卡片和文档、补充空白节点、查看任务进度 |
| `(tabs)/jobs` | 任务 | 队列、历史筛选、详情和日志、用量、按任务状态取消或重试 |
| `(tabs)/me` | 我的 | 账号、复习设置、应用版本和退出登录 |
| `me/profile` | 个人资料 | 用户名、邮箱和头像 |
| `me/appearance` | 外观 | 浅色、深色和跟随系统，冷启动恢复选择 |
| `me/memory` | 记忆 | 记忆集合、条目和整理历史 |
| `me/archive` | 回收站 | 分别恢复或永久删除文档、卡片、批注 |
| `me/models` | 模型配置 | 选择供应商、模型和默认配置，设置密钥、测试连接和删除 |
| `me/ocr` | 文档解析 | 配置、测试和移除 OCR |
| `me/tokens` | 接口令牌 | 创建、查看、复制、撤销、查询使用记录 |

还有一些功能适配了触屏操作。脑图用可选取、调整上下级的树形大纲呈现。聊天消息由 ArkUI 渲染常用 Markdown 元素。富文本和 PDF 使用随包的本地阅读器，统一登录在独立的隐私浏览窗口里完成。

## 从文章回到原句

正文顶部可直接切换卡片、批注和脑图。点目录展开章节，选择后滚动到对应位置。点击「更多」可以选择小、标准、大、特大四档字号和宽行距，也可以回到开头、写想法或更换主题。编辑时标题下方显示暂存或同步状态。

<p align="center">
  <img src="../../docs/screenshots/harmony/outline.jpg" alt="深色模式下展开的文章章节目录" width="40%" />
  <img src="../../docs/screenshots/harmony/settings.jpg" alt="顶部展开的文档操作菜单，可以调整字号和行距" width="40%" />
</p>

两幅示例使用 ArkUI 预览器和本地文档引擎组合渲染。阅读进度仅在当前进程和账号内保留。文档版本更新后从开头读，点击原文链接则优先定位到引用位置。

## 找回未提交的内容

「今日」和「文档 → 新建」共用速记草稿，保留文字、主题和输入模式。想记录一道带问号的题目时，先选「保存为笔记」。输入暂停约 0.3 秒会尝试写入本机，提交成功后清理对应速记。

正文停笔约 0.6 秒后尝试本机暂存，约 2 秒后尝试在线保存。看到「已暂存到本机」时，最新一份修改已写到当前设备。若同步失败，可返回并选择「暂存并退出」。重新登录同一账号，在「今日」或「文档」打开「本机草稿」，继续编辑后点「保存副本」。这一步新建文档，保留原件。如果上次提交成功但没收到回执，在支持请求去重的服务上用同一草稿重试，会取回已保存的文档。若修改后出现冲突，可保留本机内容并另存副本。

<p align="center">
  <img src="../../docs/screenshots/harmony/create.jpg" alt="文档新建菜单，示例文字以问号结尾，手动选择笔记后仍显示记下" width="40%" />
  <img src="../../docs/screenshots/harmony/drafts.jpg" alt="深色模式下的本机草稿列表，可继续编辑或删除草稿" width="40%" />
</p>

两图均为 ArkUI 预览器使用示例数据生成的画面。草稿在应用目录中按账号隔离。退出登录后保留在这台设备，清除应用数据或卸载会删除草稿。未完成暂存时强制结束进程，最后几次输入仍有可能丢失。冷启动时需要联网核对账号。

## 构建

使用 Node 22.19+、pnpm 10、HarmonyOS Command Line Tools 26 和 JDK 17 或 21。这里验证过 macOS 上的 CLT 26.0.1 和 DevEco Studio 自带 JBR 21。最低兼容 HarmonyOS 5.1（API 18），目标 API 26。真机验收使用 API 26。

在仓库根目录执行以下命令。`DEVECO_CLI_CLT_PATH` 指向含 `bin/hvigorw` 和 `sdk` 的工具目录，也可用 `HARMONY_CLI_26`。如未设置 `JAVA_HOME`，脚本会尝试 macOS 上 DevEco Studio 的默认 JBR。

```bash
export DEVECO_CLI_CLT_PATH="$HOME/harmony-cli-26/command-line-tools"
export JAVA_HOME="/Applications/DevEco-Studio.app/Contents/jbr/Contents/Home"

pnpm --filter @inwit/harmony... install --frozen-lockfile --ignore-scripts
pnpm --filter @inwit/dto... build
pnpm --filter @inwit/harmony build:hap
pnpm --filter @inwit/harmony build:release
```

两个构建命令默认都不签名，结果在 `apps/harmony/entry/build/default/outputs/default/entry-default-unsigned.hap`。后一次构建会覆盖前一次。用 DevEco Studio 打开 `apps/harmony` 前，先完成依赖安装和 DTO 构建，再运行 `pnpm --filter @inwit/harmony prepare:assets`。

- [contracts.mjs](scripts/contracts.mjs) 读取 Expo 请求模块和共享 Zod 契约，生成原生请求函数、传输类型、常量及可跨端复用的纯逻辑。修改共享 DTO 后先重建 DTO 包。
- [resources.mjs](scripts/resources.mjs) 从品牌、移动端配色和 Lucide 生成原生资源。[viewers.mjs](scripts/viewers.mjs) 内嵌 PDF.js、worker、字符映射、字体和许可文件。文档引擎使用 Expo 同一份 HTML。修改引擎后按顺序执行 `pnpm --filter @inwit/doc-engine build` 和 `pnpm --filter @inwit/mobile sync:engine`。
- `entry/src/main/ets/generated/`、`entry/src/main/resources/rawfile/` 和 `ic_*.svg` 由构建生成。手写的页面、控件和服务在 [pages](entry/src/main/ets/pages)、[ui](entry/src/main/ets/ui) 和 [core](entry/src/main/ets/core)。

## 本地测试和界面预览

```bash
pnpm --filter @inwit/harmony typecheck
pnpm --filter @inwit/harmony test
pnpm --filter @inwit/harmony test:viewers
pnpm --filter @inwit/harmony lint
pnpm --filter @inwit/harmony preview today 360x780 820x780 1080x750
DARK=1 pnpm --filter @inwit/harmony preview session 360x780
```

- `typecheck` 严格检查纯 TypeScript 和生成代码，ArkTS 页面由 Hvigor 编译。`test` 使用独立模拟传输，覆盖页面与 API 的对应关系、会话切换、同步、编辑冲突、上传恢复、复习评分及消息渲染。路由检查只能验证入口和调用存在。
- `test:viewers` 通过临时 Chrome 配置加载本地 HTML，检查输入、撤销、划线和卡片定位、PDF 文本层、标记、跳转和暗色模式。非默认 Chrome 安装位置可通过 `CHROME_BIN` 指定。`lint` 需要 `devecocli` 在 PATH 内。
- `preview` 用 SDK Previewer 编译和渲染临时工程，示例数据来自 [tests/preview.ets](tests/preview.ets) 和 [tests/preview-drafts.ets](tests/preview-drafts.ets)。尺寸单位为 vp。图像及可独立打开的 `index.html` 保存到 `apps/harmony/build/previews/`。只更新图册时运行 `pnpm --filter @inwit/harmony gallery`。可预览 `docs`、`create`（新建）、`drafts`（本机草稿）、`review`、`session`（问题）、`answer`（翻面）、`topics`、`topic`、`chat`、`jobs`、`me`、`login` 等。`reader`、`readerMenu`、`readerIndex`、`readerCards`、`readerNotes` 和 `filters` 覆盖阅读与筛选。阅读预览组合原生控件与浏览器渲染的本地正文，实际 ArkWeb 交互还需真机验收。

## 设备调试

源码包名为 `plus.aimo.inwit`。当前调试包使用单独的 `plus.aimo.inwit.test`，签名过程只修改临时副本。调试包仅适用于其 Profile 登记的设备。普通构建和单元测试无需任何签名资料。

[device.py](scripts/device.py) 适用于本地调试证书布局，默认目录为 `~/.config/aimo/harmony-debug`，也可用 `INWIT_SIGN_DIR` 指定。需有 `aimo-debug.p12`、`aimo-debug-chain.cer`、本地口令文件及 `device-test/plus.aimo.inwit.test.p7b`。所有材料留在仓库外。脚本检查 Profile 类型和有效期、证书、目标设备、包名、权限、测试代码隔离、签名与文件内容。它只生成调试包，安装和启动分别执行。

```bash
cd apps/harmony
HDC="$DEVECO_CLI_CLT_PATH/sdk/default/openharmony/toolchains/hdc"
"$HDC" list targets
TARGET='替换为目标设备的连接标识'
python3 scripts/device.py --target "$TARGET"
"$HDC" -t "$TARGET" install -r build/device/Inwit-test-signed.hap
"$HDC" -t "$TARGET" shell aa start -a EntryAbility -b plus.aimo.inwit.test
```

需要在空白测试设备做离线验收时，可先以 `--offline-reader` 构建 `Inwit-offline-signed.hap`。该包使用同一测试包名和较低的版本号，移除联网权限，禁用对象存储上传，并隔离令牌、草稿和外观设置。只在安装常规调试包之前使用，避免降级或清空已有应用。启动后检查本应用进程下 `InwitSmoke` 的各项结果，冷启动一次确认外观恢复。自动测试返回「今日」后进入复习，翻面并选「想起来了」，应显示「今天刷完了」。最后用上面的常规调试包覆盖安装。

## 同步和数据边界

- 邮箱或统一登录成功后创建或复用名为 `inwit-harmony` 的个人令牌，核对账号后用 AssetStoreKit 保存到设备解锁时可读的区域。也可直接使用个人令牌。退出清除本地登录状态，撤销令牌会使使用同一令牌的其他设备失效。
- 常规调试包只声明 `ohos.permission.INTERNET`。文件、相册和拍照使用系统选择器。上传用服务端预签名的 HTTPS 地址，单独发送存储请求。每账号保留一份文件导入进度。重选原文件后校验大小、类型和内容摘要。合并响应丢失时可检查文档或重试合并，避免误删已经完成的导入。
- 前台按 `/api/sync` 的游标合并变更。切换账号或进入后台会停止轮询并舍弃过期响应。同一次复习中重试评分会复用原凭据和请求 ID。
- 保存已有文档前重读远端，仅提交修改字段与 `expectedUpdatedAt`。服务端在同一事务内核对版本并写入。内容已相同时直接确认。版本冲突或原文删除时可另存副本。旧客户端仍可省略该字段。新建笔记、提问和文档可使用 `requestId` 重试，同一账号的同一操作与内容只创建一次。

## 分版本验收

**0.1.3** 顶部状态栏、页面主体和底部手势区共用纸色。文章正文沿用原生页面背景，随「跟随系统」「浅色」「深色」切换。见[真机取色记录](VALIDATION.md)。

**0.1.2** 统一了导航、字号、按钮和列表密度。切换「今日」和「文档」时保留筛选与滚动位置。阅读栏可以直接切换正文、卡片、批注和脑图，右上角的更多菜单提供排版设置。同一次登录期间，重新打开未修改的文档可接着上次的位置阅读。退出账号或进程结束后清空位置记录。新版服务端支持有条件的文档更新和创建去重。[设计规范](DESIGN.md)列出界面用法和验收步骤。

**0.1.1** 已用常规调试包从 0.1.0 覆盖升级，在 Mate 80 Pro Max 上核对了账号首页、六个导航入口、速记和复习入口。分页、弱网、草稿、请求合并与续传异常已通过模拟测试。[完整验收记录](VALIDATION.md)区分了真机、预览器和自动化测试的覆盖范围。

**0.1.0** 使用 Mate 80 Pro Max 和离线测试包，已验证富文本编辑与模拟保存、PDF 双页渲染和跳转、文件分段读取与续传记录、令牌安全存储、外观冷启动恢复以及翻卡评分。常规调试包已覆盖安装并启动到登录页。线上只读验证包括登录能力发现、账号信息、复习设置和增量同步。真实账号登录后的写入、相机与对象存储上传、实际模型及 OCR 调用仍需使用专门的测试账号验收。
