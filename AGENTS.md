# AGENTS.md

给**维护者与 AI agent** 的文档。终端用户请看 [README.md](README.md)。

这份文档只回答两件事：**为什么这样写**（设计决策与不变量）和**怎么验证**（测试、打包、排查手段）。
功能怎么用不在这里 —— 那在 README。

## 目录

| 章节 | 内容 |
| --- | --- |
| [快速开始](#快速开始) | 安装、运行、测试、打包 |
| [项目结构](#项目结构) | 模块划分与依赖方向 |
| [不变量](#不变量) | 改代码前必须先读的硬约束 |
| [设计决策](#设计决策) | 为什么这样实现 |
| [恢复机制](#恢复机制) | 三类"页面坏了"的处理方式 |
| [测试](#测试) | 单元与端到端 |
| [打包与发布](#打包与发布) | 构建、清理、发布 |
| [排查手册](#排查手册) | 症状 → 手段 |

## 快速开始

```console
npm install
npm start          # 开发运行；改动源码后重启生效
npm test           # 单元测试
npm run test:e2e   # 端到端测试（自带桩服务器，不需要外网）
npm run dist       # 打包安装版（NSIS）到 dist/
```

窗口顶部 **抖音优化** 菜单可启用 / 停用脚本、打开配置界面（`Ctrl+,`）、导出 / 导入配置。

> 只发布安装版（曾经也发便携版，已停掉 —— 便携版每次启动要自解压，约多花 12 秒，见
> 「[启动耗时](#启动耗时日志从哪一刻开始算)」）。
>
> 安装版可以自选安装目录，数据放在安装目录下的 `data\` —— 见
> 「[数据目录](#数据目录打包后的版本自带数据)」。**首次启动会把已有的 `%APPDATA%` 数据复制过去**，
> 登录态与脚本配置一并保留。

## 项目结构

`app/main.js` 只是入口，短到能当目录读；每层入口文件也都是一次能读完的长度。

```
app/
  main.js                    入口：只负责启动
  main/                      主进程编排
    lifecycle.js             启动顺序、单实例锁、UA、下载策略挂载、退出刷盘
    profile-location.js      把数据目录指到应用旁边（必须最先跑）
    on-screen.js             窗口有没有露在屏幕上（给观看统计用）
    window.js                主窗口（可以有多个），以及挂在每个页面上的所有 watcher
    titles.js                修复状态对应的窗口标题（纯函数，可单测）
    title-state.js           每个窗口当前的修复状态；两个标题写入方共用同一份
    menu.js                  应用菜单
    ipc.js                   与页面侧的全部 IPC 通道
    actions.js               工具菜单里的恢复动作
    userscript-config.js     脚本配置的导入导出
    presets.js               套用预设配置（先备份当前配置）
    userscript-menu.js       脚本自己注册的菜单项与加载状态
    broadcast.js             向所有 frame 广播
    spark-share.js           续火花：一轮后台分享（隐藏窗口、时限、验证码、失败现场）
    spark-scheduler.js       续火花：每分钟检查、状态读写、补发重试、通知
  preload/                   页面侧桥接
    index.js                 入口：判断 frame 与站点后分派（实际只在顶层 frame 运行）
    gm-api.js                GM_* API 实现
    inject.js                注入 vendor 依赖与用户脚本
    video-visibility-guard.js 移除脚本里会连播放器一起藏掉的 :has 规则
    style-cost-guard.js      移除脚本里当前页面不可能命中的 :has 分支（重算代价）
  recovery/                  一类问题一个模块
    blank-page.js            服务器不给页面（黑屏）
    stuck-dialog.js          弹窗点不动
    responsiveness.js        渲染进程真卡住
  platform/                  Chromium / Electron 平台层
    script-meta.js           主进程与 preload 共用的名称（不依赖 electron）
    constants.js             路径等（主进程专用）
    profile-dir.js           数据目录规则与搬家复制（不依赖 electron，可单测）
    loading-document.js      加载页（不依赖 electron，可单测）
    dom-ready.js             等 <html> 出现再注入
    url-policy.js            哪些 URL 能交给系统
    web-contents-guard.js    跳转与弹窗策略（挂在 webContents 上）
    downloads.js             下载策略与 GM_download（挂在 session 上）
    external-links.js        唯一允许调 shell.openExternal 的地方
    http.js                  GM_xmlhttpRequest 的实现
  storage/                   持久化
    settings.js              应用设置
    userscript-store.js      GM 值存储实例
    gm-store.js              存储实现
    harmful-settings.js      已知会让页面坏掉的脚本开关（不依赖 electron，可单测）
    config-transfer.js       备份格式与校验
    presets.js               读取预设文件（不依赖 electron，可单测）
  spark/                     续火花的页面步骤与纯逻辑（不依赖 electron）
    schedule.js              北京日、发送时间段、计划与补发/重试决策（可单测）
    panel.js                 火花徽标解析、好友名单合并（可单测）
    chat.js                  「今天发过没有」与分享核对，按 IM 模型的真实时间戳（可单测）
    history.js               每日结果 spark-history.json，保留 60 天（可单测）
    page-steps.js            在隐藏窗口里执行的页面步骤，与带备选的选择器表
  diagnostics/               诊断
    logger.js                应用日志实例
    log-file.js              轮转文件
    page-diagnostics.js      页面事件采集与去重
    player-probe.js          播放器状态记录器（工具菜单开关，默认关闭）
test/                        单元测试（node --test，不需要 Electron）
  helpers/electron-stub.js   替身夹具；唯一需要它的测试见「测试」
assets/
  presets/                   内置预设配置（与导出的备份同格式，放文件即可新增）
tools/
  build/                     构建辅助：清理 dist 与历史构建目录
  e2e/                       端到端测试与桩服务器
  inspect/                   连到运行中 app 的排查探针（索引见 tools/inspect/README.md）
```

依赖方向单向：`main/` 依赖 `recovery|storage|platform|diagnostics`，反向不成立。
`userscript-menu.js` 通过注入 builder 拿到 `menu.js`，避免两者成环。

**想找某个行为在哪**：先看 `app/main.js` 的目录，再进对应模块。

## 不变量

改代码前先确认不破坏这几条。每一条都是踩过坑之后立的，删掉之前先读理由。

| 不变量 | 为什么 |
| --- | --- |
| `platform/script-meta.js` 不得 `require('electron')` | preload 跑在渲染进程里，没有 `app`；而脚本名与版本两边都要用 |
| 清理站点存储时**永不含 `cookies`** | 清 cookie 会掉登录；且实测证明 cookie 不是黑屏的原因（把出问题的 55 个 cookie 注入全新 profile，页面照常加载） |
| 每个 e2e 窗口显式写 `sandbox: false` | 不写会默认启用沙箱渲染进程；在创建不了 Chromium 子进程沙箱的环境里，渲染进程会在加载途中被杀 —— `ERR_FAILED` 加一个永不返回的 `executeJavaScript`，用例挂住且什么都不报告 |
| watcher 的定时器必须 `unref()` | 会自续的定时器（如验证码重查）会让进程永不退出 —— 单元测试里没人调 `stop()` |
| 但"为答复调用方而存在"的定时器**不得** `unref()` | 与上一条相反。`unref` 之后事件循环会在调用方仍在等待时退出（实测让 10 个用例被判为 `cancelled`）。它要在结算时 `clearTimeout`，而不是 unref —— 它存在的意义就是把事件循环**留住**到给出答复 |
| 每个跨进程调用都要设时限 | `cookies.*`、`clearStorageData`、`clearCache` 都由 Chromium 的**网络服务**执行；该服务崩溃时 promise 永不 settle，修复会卡在半路 —— 比失败更糟 |
| `will-download` 只能挂在 `session` 上 | 它是 **Session** 事件，不是 WebContents 事件。挂在 `webContents` 上不报错、只是永不触发 —— 自定义协议下载防护曾因此完全失效（见「下载策略」） |
| 持有 GM 值的对象必须是 null 原型 | 普通对象字面量上 `obj['__proto__'] = v` 走的是继承来的 setter，会**换掉原型**而不是加一个键：值读得到、`has()` 说没有、也不会落盘 |
| 从渲染进程来的载荷先校验形状 | 页面与 preload 共享同一作用域（`contextIsolation: false`），IPC 参数不是可信输入；GM 值还可能是用户手改或从 Tampermonkey 导入的 |
| 加载页必须是 `data:`，且带 body 子元素 | 两个方向都会静默出事：`file:` 会被 `web-contents-guard.js` 的导航白名单拦掉（用户又看到黑窗）；而没有 body 子元素会被空文档判定命中，**每次启动清掉用户的站点数据**。两条都由 `test/loading-document.test.js` 钉住 |
| 打包版本的数据目录必须在可写位置 | 数据随应用放置（`<exe 目录>\data`），所以装进 `Program Files` 这类受保护目录就写不进去。安装器是 per-user，启动时还会**实测**一次可写性并回退到 `%APPDATA%` —— 但别把"能装上"当成"能写数据" |
| 数据目录只能由 `main/profile-location.js` 决定，且必须最先执行 | `platform/constants.js` 在加载期解析全部路径，所以晚一步就锁定到旧目录了。`app/main.js` 里那两行在 logger 之前，不是排版问题 |
| 搬家用复制，不用移动 | 源目录不动，最坏结果是多一份 profile，而不是少一份。反过来做，一次失败的搬家就等于用户的登录没了 |
| 脚本的开关名是**接口**，不是内部细节 | 应用靠 `GM_Panel.dy-cookie-remove__ac__` 和 `__ac_signature` 这些字符串判断，而上游 bundle 我们并不控制。上游一改名就静默失效：警告不再响、一键关闭也点不动，而故障照旧。`test/harmful-settings.test.js` 会去 bundle 里核对这几个字符串 |
| 判定页面状态不能只看"元素是否存在" | 站点会预建隐藏元素：抖音在**正常页面**上就有一个隐藏的验证 iframe |
| 状态必须"清得掉"和"设得上"一样可靠 | 否则提示会永久留在窗口标题上（曾经如此） |
| 注入等 `<html>` 出现，而不是等 `DOMContentLoaded` | 早于 `<html>` 注入会让脚本抛错并**整体中断**（见「注入时机」） |
| 改脚本注入的样式只能改写选择器，不能删规则，而且必须可逆 | 样式表的顺序和内容都是它含义的一部分：`deleteRule` 会让它后面每条规则上移，恢复时插错位置就是另一种坏法；而单页导航会让门控迟到（从推荐页进直播间），永久改写等于悄悄关掉直播间样式。见「样式重算代价」 |
| 单元测试的 teardown 失败不得判测试失败 | 清理与断言是两件事；沙箱的删除垫片会让"断言全过"的测试随机失败 |
| **永不滚动分享面板的好友列表** | 它是虚拟列表，每渲染一个还没有会话的联系人就当场建一个空会话。2026-12-18 滚完 87 人，私信列表顶上多出约 40 个「对方回复或关注你之前…」的空会话，而且是服务器端的：换窗口还在，还把真实好友挤出了私信页只加载的那约 45 个会话。找人只用面板初始的几行或搜索框（见「续火花」） |
| **续火花不点开任何会话** | 点开会把对方的消息标成已读。要的信息（发送者、真实时间、分享的视频 id）都在会话列表行背后的 IM 模型上，经 React fiber 读 |
| 判断"是不是我发的"用 `sender === 我的 uid`，不用 `isSelf` | 实测从手机发出的分享，`isSelf` 是 false |


## 设计决策

### 脚本配置由主进程持有

脚本的 GM 值落盘在 `userData/userscript-config.json`（`app/storage/gm-store.js`），**不放网页的 `localStorage`**。
放在站点存储里有三个问题：`clearStorageData()` 会把脚本配置一起清掉（两个「清除」分不开）；
抖音页面自己能读改清；以及快照式整体覆盖写会丢更新 —— 每个持有副本的执行环境都读一次全量、改一处、
整体写回，两处并发就互相抹掉。

最后一条今天还不会发生（preload 只在顶层 frame 运行，只有一个副本），但它是这套存储**不能**留在页面的
结构性原因：Tampermonkey 下的同一份脚本会注入到每个匹配的 iframe，而桌面端只要哪天打开
`nodeIntegrationInSubFrames` 也会变成多副本。真源只有主进程里那一份。

preload 通过同步的 `gm-store-read` 一次取回全量数据缓存在内存（`GM_getValue` 是同步调用），
写入走 `gm-store-set`，主进程再广播 `gm-store-changed` 让持有副本的 frame 同步。
首次运行会把旧版留在 `localStorage` 里的配置迁移过来。

于是两项清除互不影响：

| 菜单项 | 清除 | 保留 |
| --- | --- | --- |
| 清除抖音网页数据 | 登录状态、Cookie、网页缓存与本地数据 | 脚本配置 |
| 清除脚本配置数据 | `userscript-config.json` | 登录状态、网页数据 |

脚本配置的导入导出由 `app/storage/config-transfer.js` 负责。导入同时接受包装格式和**裸的
`{ key: value }`** —— 后者正是脚本自身「导出至文件」的格式，所以桌面端与 Tampermonkey 的备份可以互相通用。
导入会先确认再整体覆盖，并校验非空、是 JSON 对象、体积不超过 8 MB。

包装格式靠 `app` 标记**加上 `format` 字段**共同识别。只看 `app` + `values` 会把一份恰好用了这两个
键名的裸配置读成包装格式：实测三键进、一键出 —— `values` 被当成载荷，其余设置被静默丢掉。
带标记但没有 `format` 的文件现在**明确报错**而不是猜，因为猜错的代价是用户的配置。

### 注入时机：等 `<html>`，不等 `DOMContentLoaded`

Electron 的 preload 在**文档创建之前**执行，那时 `document.documentElement` 是 `null`。
内置脚本的 `DOMUtils.addStyle()` 在没有 `<head>` 时会回退到 `document.documentElement.childNodes`，
于是抛 `TypeError: Cannot read properties of null (reading 'childNodes')`。

该异常发生在脚本顶层入口（`DouYin.init() → removeAds() → addStyle()`），会让**整个脚本中断**：
优化逻辑全部不生效，而更早注册的菜单命令仍然可用 —— 表现为"配置界面能打开也能保存，但设置永远不生效"。

`app/platform/dom-ready.js` 因此等解析器插入 `<html>` 后再注入。该时机仍在页面自身脚本之前
（测试断言 `pageScriptsRanAtInject === 0`），保留 `document-start` 语义。

### `contextIsolation: false` 的取舍

窗口用 `contextIsolation: false` + `nodeIntegration: false` + `sandbox: false`。这不是随手写的默认值，
是这套方案的前提：

- 内置脚本是 Tampermonkey 脚本，**必须**跑在页面自己的全局作用域里才能改页面 —— `inject.js` 依赖
  这一点（用的是间接 `eval`）。
- `contextIsolation: true` 会把 preload 关进隔离世界，脚本就改不到页面；`sandbox: true` 则不让
  preload 用 `node:fs` 读内置脚本与 `vendor/` 里的依赖。

代价要说清楚：preload 与页面**共享同一个 `window`**，所以页面能摸到 GM_* 的实现。
兜底不是"信任页面"，而是把应用侧的能力面收窄：

| 措施 | 收窄了什么 |
| --- | --- |
| `nodeIntegration: false` | 页面拿不到 `require`，只能用 preload 显式暴露的那几个函数 |
| GM_* 是一份固定的 API 面 | 没有"任意通道"可用；新增能力必须显式写进 `gm-api.js` |
| 每个 IPC 载荷都校验形状 | 页面传进来的不是可信输入（见「不变量」） |
| 对外打开只走 `openExternalSafely()` | 页面无法让应用去执行本地程序或自定义协议 |

> 分寸是"信任抖音的页面，但不假设它永远不作恶"：站点本来就能读写自己的存储与网络，真正的边界在
> **应用侧的能力**，那部分必须显式收口。

### 跳转与弹窗策略

`will-navigate` **只对主框架触发**，而抖音大量使用 iframe —— 子框架里的 `bytedance://` 跳转
不会被它捕获，最终交给 Windows Shell，弹出"需要新应用以打开此链接"。
`app/platform/url-policy.js` 与 `web-contents-guard.js` 统一收口：

| 通道 | 处理 |
| --- | --- |
| `setWindowOpenHandler` | 抖音自身域名的弹窗**放行**（登录 / 验证 / 分享依赖这些窗口）；普通外链交给系统浏览器；字节系第三方与自定义协议丢弃 |
| `will-frame-navigate` | 覆盖主框架与全部子框架，非 http(s)/about/blob/data 一律拦截 |
| `will-navigate` / `will-redirect` | 冗余兜底，覆盖服务端重定向 |
| `openExternalSafely()` | 应用内唯一调用 `shell.openExternal` 的入口，非 http(s) 直接拒绝 |

> 分寸在这里：**拦的是自定义协议**，不是抖音自己的网页弹窗。把 `*.douyin.com` 的 `window.open`
> 也拦掉，抖音的弹窗就拿不到新窗口、遮罩无法关闭，表现为"选完就卡住，只能刷新"。

### 下载策略：`will-download` 是 Session 事件

上面那张表的通道都挂在 `webContents` 上，下载不在其中 —— `will-download` 属于 **`session`**。

这个区别不会报错，只会让处理器**永不触发**。早先的写法是 `contents.on('will-download', ...)`，
用来丢弃自定义协议的下载；实测同时挂两处、触发两次下载，结果是 `webContents` 上 **0 次**、
`session` 上 **2 次** —— 那段防护一直是死代码，`bytedance://` 之类的下载仍会走到 Windows Shell，
正是本应用要消灭的"需要新应用以打开此链接"。

`app/platform/downloads.js` 因此挂在 session 上，同时负责两件事：

| 职责 | 说明 |
| --- | --- |
| 拒绝非 http(s) 下载 | 自定义协议一律 `preventDefault()`，不留任何交给系统的路径 |
| 支撑 `GM_download` | 用脚本指定的文件名保存，并把进度 / 完成 / 取消回传给发起方 |

第二件事不是可选项：脚本的下载 UI 完全建立在这些回调上（进度百分比、失败提示、关闭 toast 时取消）。
原先的实现是**立即调 `onload()`**，于是在传输开始之前就告诉用户"下载已完成"。

> 队列按 URL 分桶，不是全局 FIFO：`downloadURL()` 是异步兑现的，全局队列会在两个下载重叠时
> 把名字配错文件。落盘前还会过一次文件名清洗与去重 —— `setSavePath()` 是**静默覆盖**的。

### 数据目录：打包后的版本自带数据

打包后的版本把数据放在**自己旁边**（`platform/profile-dir.js` 定规则，`main/profile-location.js` 干活）：

| 运行方式 | `userData` |
| --- | --- |
| 安装版 / `win-unpacked` | `<抖音.exe 所在目录>\data` |
| 便携版（已不再发布，代码路径仍在） | 便携 exe 所在目录下的 `data\`（用 `PORTABLE_EXECUTABLE_DIR`，不是那个临时解压目录） |
| 开发运行（`npm start`） | 不变，仍是 `%APPDATA%\douyin-desktop` |

早先三种运行方式共用 `%APPDATA%\douyin-desktop`。那是有意的（登录态与脚本配置能跨版本延续），
但装到机器上之后有两个代价：**开发运行与安装版不能同时开**（同一个 profile，而单实例锁按 profile 生效），
以及**在一边清除站点数据会清掉另一边的**。把打包版本的数据放到自己旁边，这两件事一起消失 ——
开发时折腾应用再也不会动到已安装版本的登录。

**首次运行会搬一次家**：新目录还没有 profile、而 `%APPDATA%\douyin-desktop` 有，就把后者**复制**过去
（源目录不动）。跳过缓存目录是刻意的：实测一个用过的 profile 是 647 MB，其中 640 MB 是 `Cache` 与
`Code Cache`，而真正不可再生的部分（登录 cookie、站点数据、两个配置文件）只有约 8 MB ——
所以这次复制不到一秒。没有这一步，用户会在毫无提示的情况下掉登录，正是本项目最不想制造的那种静默丢失。

**`logs/` 也在跳过之列，理由不同**：它是**上一个安装**的诊断历史。复制过来会让新装的日志开头是
另一个版本的三千多行（`logFile` 指向 `%APPDATA%`、版本号落后两个版本），而最新的那行已经是几小时前 ——
排查时从头上读日志的人会被带偏。新装就该有新日志，旧的仍在原处。

三条失败路径都回退到 `%APPDATA%` 并在日志里写明（目录建不出来、不可写、复制没完成）：
数据目录不对是麻烦，应用起不来不是。

> **卸载会连同 `data` 一起删掉**：`uninstaller.nsh` 里是 `RMDir /r $INSTDIR`，而数据就在安装目录里。
> 这是"数据随应用放置"的固有代价，备份方式就是复制 `data` 文件夹。
> `deleteAppDataOnUninstall: false` 仍然保留 —— 那份 `%APPDATA%` 的旧数据不该因为卸载被清掉。
> 要改的话，`uninstaller.nsh:156` 的 `customUnInstall` 宏在删除**之前**执行，可以在那里把 `data`
> 挪出去；没有这么做，是因为写一段无法在本机验证的 NSIS 脚本，风险高于它解决的问题。

### 全屏模糊：脚本的 `:has` 选择器命中了播放器层（0.2.5 修）

症状：开启「屏蔽 搜索悬浮栏」或「屏蔽 网页全屏关闭按钮」后，推荐页**第三个视频起**在全屏下变模糊。

**为什么是模糊**：抖音播放器自己画一层毛玻璃背景（`div.imgBackground`，里面的 `img` 带
`filter: blur(60px)`、`opacity: .8`）。它和播放器层是**兄弟节点**：

```
div.slider-video
  └─ div.basePlayerContainer
       ├─ div.imgBackground        ← 模糊背景图
       └─ div.douyin-player        ← <video> 在这里；关闭按钮也在它里面
```

**根因**：脚本用 `.playerContainer .slider-video > div > div:has(path[d="…"])` 屏蔽关闭按钮。
`:has()` 匹配的是**任意包含该图标的祖先**，而 `> div > div` 这个深度约束恰好把匹配钉在
`div.douyin-player` 上 —— 于是 `display:none` 落在装着 `<video>` 的层，只剩 `imgBackground`
可见，观感就是"超级模糊"。搜索栏开关同理：那个按钮也在 `div.douyin-player` 内部。

实测（`tools/inspect/fullscreen-blur-probe.js`，连真页面）：坏选择器命中 1 个元素、**其中 1 个含 video**；
改成 `div:has(>svg path[…])`（不带深度约束）命中 1 个、**0 个含 video**（命中的是图标自己的容器
`div.kKuuOoS7g`）。

**修在程序里，不在脚本里。** 脚本是要跟着上游更新的依赖，改它的选择器等于每次更新都要重新打补丁，
忘了就静默退回 bug。所以由壳在样式生效时**移除那条规则**（`preload/video-visibility-guard.js`）——
移除规则也让站点自己的样式自然生效；覆盖 `display` 则要猜它原本该是什么，猜错就是另一种坏法。

守卫的判定刻意窄，三条同时成立才动手：① 规则是 `display: none`；② 选择器在 `.slider-video` 内用
`:has(` 做后代匹配（能落到祖先上的形状）；③ **它此刻真的在藏一个含 `<video>` 的元素**。
站点自己的 CSS 不会用 `:has()` 去藏播放器，所以合法隐藏不会三条全中；而每条被移除的选择器都会
写进日志（页面控制台的 warn 会被 `page-diagnostics` 收进运行日志），可见而不是靠猜。

`test/video-visibility-guard.test.js` 直接从 bundle 里取真实选择器来验证判定 —— 上游再加一个同形状的
选择器，这个测试会失败，而不是让守卫悄悄漏掉。DOM 集成（真 `<style>`、真 `cssRules`、真
MutationObserver）用 `tools/inspect/video-visibility-guard-probe.js` 在真实渲染器里验证：合成一个
同样的结构 + 同样的规则，断言规则被移除、元素恢复可见。

**真推荐流上的端到端验证**（两个开关都开、未登录也能跑）：

| 观察 | 结果 |
| --- | --- |
| 脚本的原选择器实际命中 | `count: 1`，**其中 1 个含 `<video>`**（1426×839 的播放器层） |
| 守卫是否动作 | 日志两条「已移除会隐藏视频的样式规则」—— 关闭按钮那条**和**搜索栏那条 |
| 视频层可见性 | `display: block`、`hiddenAncestor: null` |
| 那两条规则还在不在 | style 标签文本仍在，但 `sheet.cssRules.length === 0`（被守卫删空） |
| CSS 本身合法吗 | 现场新插入同样文本 → 解析出 **1 条规则**，证明空 sheet 是守卫造成的，不是解析失败 |

最后一行是这次验证里最容易被误读的一点：**只看 `parsedRules: 0` 会以为"规则没生效、所以守卫没做事"，
实际恰好相反 —— 正是守卫把规则删空了**。要分清这两种情况，就在现场插一份同样的 CSS 看它能否解析。
日志要**在扫描之后**再读（守卫有 300ms 防抖），否则会得到"守卫没动作"的假结论。

### 沉浸模式「鼠标进入显示」：唯一一处直接改 bundle 的地方

**症状**：这个模式下全屏看视频，画面比屏幕矮一截、底部留一条黑边。切到「全部」就正常。

**原因**：这个模式只把控件 `opacity: 0`（悬停要能显示），控件仍然参与布局；而播放器给底部控制栏
留了 `bottom: 48px`，`xg-video-container` 因此比屏幕矮 48px，视频按它做 `contain` 适配就跟着变小。
「全部」模式能铺满，是因为它把控件 `display: none` 了 —— 空间自然还给了视频。

**实测**（真实全屏，2048×1152 屏幕上播 1920×1080）：

| | `xg-video-container` | 画面实际绘制 |
| --- | --- | --- |
| 修前 | 2048×1105 | 1964×1105 |
| 修后 | 2048×1153 | **2048×1152**（正好铺满） |

**为什么这次改在脚本里**：需求就是"改脚本里的这个功能"，且这条规则只在全屏下生效、只影响
`xg-video-container` 的 `bottom`，与壳的职责无关。所以它是 `fullScreen("mouseEnterShow")` 分支里
多出的一条 CSS（带 `LOCAL PATCH` 注释），不是新的 preload 模块。

⚠️ **它是唯一一处直接改 `assets/douyin-optimization.user.js` 的补丁。** 上游更新会把它冲掉，
而且不会有任何报错 —— 症状只是"视频又变小了"。`test/immersive-fullscreen.test.js` 从 bundle 里
读这个分支来钉住它（同时断言悬停显隐的 `opacity` 规则还在、三条全屏选择器都在），更新脚本后
`npm test` 失败就说明要重新打补丁。

### 样式重算代价：脚本的 `:has` 分支有一半是给别的页面写的

**症状**：推荐页滚动、切视频、开评论时掉帧，渲染进程 CPU 高。

**为什么是 `:has()`**：`addBlockCSS` 把拿到的**每个**选择器拼进**同一条**规则，于是"视频信息下移"
这条规则里同时躺着只对直播间成立的段：

```css
#video-info-wrap,
[data-e2e="feed-live"] [data-e2e="basicPlayer"] > div:has([aria-label*="直播"]),
[data-e2e="feed-live"] .douyin-player > div:has(a[href]){ display: none !important; }
```

推荐页上根本没有 `[data-e2e="feed-live"]`，这两段永远不可能命中 —— 但 `:has()` 是引擎里最贵的形状：
它走不了快速失效路径（候选子树里任何变化都可能翻转匹配），所以**每次重算都要为它们工作**。

**测量**（`tools/inspect/style-cost-probe.js`，同一渲染器会话内 A/B，页面是推荐页的近似）：

| 400 次强制重算 | 守卫前 | 守卫后 |
| --- | --- | --- |
| `RecalcStyleDuration` | 216.1 ms | **15.8 ms** |
| 重算次数 | 401 | 400 |

**重算次数几乎不变、时间降 13.7 倍** —— `:has()` 让每次重算变贵，不是让重算变多。扫描本身一次性
2.6 ms，且不在每帧路径上。

> 探针默认开**隐藏窗口**（强制重算是同步的，不依赖窗口被绘制），所以上表的绝对数字不代表前台
> 场景 —— 有意义的是**同一会话内的 A/B 比值**。加 `--visible` 可对照。

**修法**（`preload/style-cost-guard.js`）：按**顶层逗号**把 `selectorText` 拆成段，逐段判断。一条
分支的左端复合选择器（到第一个顶层组合符为止）在文档里匹配不到任何元素时，这条分支必然不命中，
去掉它不改变渲染。判定前会**剥掉伪类**：伪类只会收窄匹配集合（`a:hover` 匹配的是 `a` 的子集），
所以"骨架匹配不到"⇒"整段匹配不到"，而反向不成立 —— 这个单向蕴含正是它可以安全动手的理由，也让
`[data-e2e="feed-live"]:hover` 这种形状能被看穿。

不可判定的一律保留（骨架是 `div` 而 `div` 确实存在的、引擎拒绝解析的、整段只有伪类的）：**多留一段
的代价是性能，多删一段的代价是页面长得不一样**，两者不可比。

两个实现细节：

- **只改写 `selectorText`，不删规则。** 删规则会让它后面每条规则上移，而样式表的顺序是它含义的
  一部分。整条都不可达时改写成 `:not(*)`：永不匹配、不含 `:has()`、原地保留槽位。
- **必须可逆。** 从推荐页进直播间是单页导航，`[data-e2e="feed-live"]` 会迟到 —— 永久改写等于悄悄
  关掉直播间的样式。所以每次改写都记下原始文本，用**动画帧**（每 30 帧一次，且只在真的改写过时才
  启动）检查门控是否出现，出现就写回。用帧而不是定时器：preload 里的定时器在窗口被遮挡时会停摆
  （实测 2 s 的间隔 30 秒只跳 3 次就再不增长），而这个检查只在页面被渲染时才有意义。

只处理含 `:has()` 的规则：其余规则走快速失效路径，动它们没有收益却要承担改错的风险。

`test/style-cost-guard.test.js` 的选择器同样**从 bundle 里取**（上游加同形状的选择器会让它失败）；
`style-cost-probe.js` 在真实渲染器里做 A/B，并顺带验证可逆性 —— 加入门控后 18 条改写里恢复 14 条，
剩下 4 条的门控是探针页面没有的元素。

### `waitNode` 的等待开销：全在选择器上，不在观察器配置上

**查的是一件可疑但最终不成立的事。** vendor 的 `ElementWait.wait()`（`vendor/domutils.umd.js`）
在 `document` 上装一个 `{subtree, childList, attributes}` 观察器，只在命中或超时到点时断开，
而超时为 0 时**根本不会断开**。`attributes: true` 又没有 `attributeFilter` —— 看起来像"全文档任何属性
写入都会唤醒它，而回调里还要重跑一次 `querySelector`"。bundle 有 23 处调用这个家族。

**结论：这条推理错了，而且错得干净。** 测量见 `tools/inspect/wait-observer-probe.js`（同一会话内
配对 A/B，每对两侧往返次数相同、顺序交替 —— 第一版没有这两点，于是"不装任何观察器"的那一档也报出
+437 ms）：

| 4 个并发等待，2 s 负载 | Task 增量 | 折算 |
| --- | --- | --- |
| 不装观察器 | -15.9 ms | 噪声底 |
| 廉价选择器 × `childList` | +84.0 ms | 噪声内 |
| 廉价选择器 × `childList+attributes` | +137.6 ms | 噪声内 |
| **`:has()` 选择器 × `childList`** | **+1880.6 ms** | 235 ms/s |
| **`:has()` 选择器 × `childList+attributes`** | **+1814.2 ms** | 227 ms/s |

**两种 config 的差别在噪声里** —— `attributes: true` 不花什么钱，`childList` 也不省什么钱。全部代价
来自回调里那一个选择器：

| 单次 `querySelectorAll` | 800 行文档 | 7200 行文档 |
| --- | --- | --- |
| `[id^="douyin-header"] div:has(.dy-tip-container)` | 1282 µs | **10393 µs（8.1x）** |
| `head`（裸类型选择器） | 21 µs | 197 µs（9.4x） |
| `#root div[class*='-os']`、`[data-e2e=…]`、`#slideMode` | 0–0.5 µs | 0–0.5 µs（1x） |

**带 id 或属性选择器的走索引，是 O(1)；`:has()` 与裸类型选择器不走索引，代价随文档线性增长。**
所以 1.2 ms 是**下限**，不是真实页面的数字 —— 真实页面元素更多，单价只会更高。

**审计的其余部分都是干净的**，一并记下以免重查：bundle 里 `attributes: true` 只出现在 `wait()` 内部，
没有第二处；bundle 自己那约 20 个长驻观察器是 `childList+subtree` 且套了 50 ms 的 `LockFunction`；
23 处调用里 19 处带超时（2000 / 2500 / 3000 / 10000 / 20000 ms），4 处永久但全都无害
（`waitRemove` 是死代码、`#slidelist` 与 `head` 会立刻命中、`#relatedVideoCard` 单价 0 µs）；
`app/` 自己没有任何常驻定时器，两个 guard 的观察器是 `{childList: true}` 挂在 `<head>`/`<html>` 上。

**唯一落点**是第 2973 行 `waitNode('[id^="douyin-header"] div:has(.dy-tip-container)', WAIT_TIME)`
—— 直播页的"伪装登录"，寿命 20 s。它藏在脚本自己的开关 `disguiseLogin` 后面，而那个开关
**默认关闭**，脚本给它的说明是"该功能残缺，在部分区域内会失效或者导致功能异常"。所以：

- 它**不是**默认配置下卡顿的原因 —— 默认配置根本不走这条路；
- 应用**不做**任何拦截。这类"改在壳里"的手段（`style-cost-guard.js` 那样）针对的是**无法避免**的
  代价；这里用户不打开开关就不存在，而任何全局性的补丁（比如包装 `MutationObserver` 去合并投递）
  都会同时作用到抖音自己的 React 观察器上，风险远大于收益；
- **也不加进 `storage/harmful-settings.js`。** 那个机制的价值全在可信度上（它警告的是"会让页面坏掉"
  的设置，目前只有黑屏那一条），把一条纯性能问题塞进去会稀释它。脚本自己已经标注了这个开关。

上游若要修，一行就够：给它一个短超时，或把 `div:has(.dy-tip-container)` 换成
`[id^="douyin-header"] .dy-tip-container`（它只用这次等待当信号，随后单独查 `#douyin-header`）。

### 遮挡与停帧：`backgroundThrottling: false` 确实在干活，`CalculateNativeWinOcclusion` 是空的

**这是一个悬了很久的问题的答案。** 起因是"Edge 上装着同一个脚本也照样流畅"，而应用侧一直找不到原因，
于是怀疑 Chromium 把窗口当成被遮挡而停止产帧。之前的结论是"不加 `disable-features=CalculateNativeWinOcclusion`
之类的开关，那是猜测"，并且明确写了推翻它需要什么：**同一个窗口，聚焦 vs 被完全遮挡的对照。**

`tools/inspect/occlusion-probe.js` 做了这个对照（逐秒采样，两种设置各跑两遍）：

| 状态 | `backgroundThrottling: false`（本项目） | `backgroundThrottling: true`（Chromium 默认） |
| --- | --- | --- |
| 聚焦 · 完全可见 | rAF 182 / timer 63 / `visible` | rAF 181 / timer 63 / `visible` |
| 可见但未聚焦 | rAF 182 / timer 63 / `visible` | rAF 182 / timer 63 / `visible` |
| 被遮住 60% 宽 | rAF 182 / timer 63 / `visible` | rAF 182 / timer 63 / `visible` |
| **被完全遮住** | **rAF 182 / timer 63 / `visible`** | **rAF 0 / timer 1 / `hidden`** |
| **最小化** | **rAF 1 / timer 61 / `visible`** | **rAF 0 / timer 1 / `hidden`** |
| 恢复并聚焦 | rAF 182 / timer 63 / `visible` | rAF 182 / timer 63 / `visible` |

四条结论：

- **这个设置在干实事**，而且机制就是注释里写的那句：它让页面**始终被告知自己是 `visible`**。
  去掉它，被遮住的窗口直接停帧（0 fps）、定时器被钳到 1/秒。`main/window.js` 的注释因此是对的。
- **`CalculateNativeWinOcclusion` 在本构建里是空操作**：加 `--flag` 后两种设置的数字一模一样，
  而且 `disable-features` 的原值是**空**的（Electron 自己没设）。**不要加它。**
- **部分遮挡（60%）与"可见但未聚焦"都是满速** —— 没有误报，所以"另一个窗口压住一部分就掉帧"不成立。
- **最小化时 rAF 掉到 1/秒是正常的**（没有东西要画），而定时器按本项目的设置仍然是 61/秒。

**同时纠正一条被记录的信念。** 之前记的是"preload 里的 `setInterval` 在窗口被遮挡时会彻底停摆
（2 s 的间隔，30 秒只跳 3 次）"。**用本项目的窗口设置复现不出来** —— 最小化时定时器仍是 61/秒。
那个现象对应的是上表**右边那一列**，也就是**没带 `backgroundThrottling: false` 的窗口**（探针窗口
很容易就是这样）。所以"需要定期做点什么就挂 rAF"这条建议的**理由**是错的：在这个应用里定时器更可靠，
而 rAF 才是最小化时会停的那个。结论本身（视觉相关的检查挂 rAF）仍然成立，但要说对理由。

**方法上的三个坑**（都踩过）：

- **一次读一个总数会给出相反的答案。** 第一版每阶段只读一次（2.5 s 窗口），连续两次运行分别报出
  180 fps 和 0 fps —— 原生遮挡检测不是立刻生效的，短窗口会在状态传播到之前就结束。**逐秒采样**才看得见
  "什么时候开始掉"，也不依赖窗口恰好落在哪一段。
- **别用 2 秒的间隔去测"有没有被钳制"。** 钳制是 1 秒粒度，2 秒间隔被钳制前后都是 0.5/秒，**区分不出来**；
  200 ms（正常 5/秒、钳制 1/秒）才行。
- **开关的取值要在报告和窗口之间只写一次。** 第一版把 `--throttled` 写成了 `backgroundThrottling: !THROTTLED`，
  表头却打印 `true` —— 于是**两次用的是同一个设置**，却被当成两组设置的对照来读。现在取值只在一个
  常量里写一次，表头也打印那个常量。

### 单实例锁

单实例锁按 **profile** 生效（Electron 把锁放在 `userData` 里），所以上表里**不同**运行方式可以同时开，
**同一种**不能开两个。同一个 profile 被两个进程写会留下半写坏的状态 ——
而"半写坏的 `Local Storage/leveldb`"正是黑屏的形态。

第二个实例立刻退出，由已有进程（`second-instance`）开一个新窗口，日志里写明。所以**多开是一个进程多个
窗口**，不是多个进程。`getMainWindow()` 是最近聚焦的那个主窗口，菜单操作都落在它上面；脚本开关、配置导入、
清除数据是全局的，会刷新所有主窗口。脚本注册的菜单项按窗口分开存（每个页面自己编号，id 不通用），
切换窗口时**只有菜单项真的不同才重建菜单** —— 点未聚焦窗口的菜单会同时触发聚焦，无条件重建有可能把刚打开的
菜单关掉。启动日志会记录这次是哪种运行方式
（`mode` / `portable` / `execPath`）以及实际使用的数据目录，不确定时看 **工具 → 打开运行日志** 的第一行。

> 单实例锁只能约束**带锁的版本**。更早的构建（没有锁）仍可能与新版本同时启动 ——
> 机器上如果还留着旧副本，不要运行它。

退出时 `before-quit` 会调 `flushStorageData()` 与 `cookies.flushStore()`，减少非正常退出留下的半写状态。

### User-Agent

Electron 会把 `<productName>/<version>` 拼进 UA，而本应用叫"抖音"，于是它对外宣称自己是
`... 抖音/<version> Chrome/...` —— 一个网页没理由冒充的抖音 App 身份。实测在出问题的状态下，
这个 UA 拿到的是 `application/json` + 0 字节，而普通 Chrome UA 拿到的是 HTML。
现在只去掉这个 token，其余保持 Chromium 原样。

### 运行日志

**工具 → 打开运行日志** 打开当天的 `userData/logs/main-<日期>.log`：启动信息（含实际 UA）、
每次真实导航与结果、页面控制台的 warning/error、渲染进程退出，以及每次空文档修复的轮次、动作、
删掉的 cookie 与当时的页面状态。

**按天分文件，保留 7 天。** 一个文件攒了 4174 行、跨了二十多次启动之后，"找上次出问题那一段"
变成了翻垃圾堆。现在文件名带日期（`main-2026-10-21.log`），写入时顺手删掉超过 7 天的
（按**文件名里的日期**判断，不看 mtime —— 复制或还原会改写 mtime，一个月的日志会显得很新）。
同一天内仍有 2 MB 上限与 2 份轮转，作为异常刷屏时的兜底。

**只留值得看的东西**，三条都是量出来的：

| 噪音 | 处理 |
| --- | --- |
| 同文档导航（切视频） | 不记。一个日志里 1510 条「开始导航」对 27 次真实启动 |
| 站点自己刷的控制台消息（CSP、`playPromise`、`[SDK] … already inited`、联邦运行时版本、XHR 被拦） | 不记。`page-diagnostics.js` 的 `SITE_NOISE`；我们自己的 `[抖音]` 前缀永远不滤 |
| 我们自己那条样式守卫，一条规则一行 | 按消息聚合，10 秒 flush 一次并带上 `count` |

日志落在**数据目录**下（安装版是 `<安装目录>\data\logs\`），不与开发运行共享 ——
见「[数据目录](#数据目录打包后的版本自带数据)」。

**单日上限是硬的。** 2 MB 轮转、保留 2 份，单日最多 6 MB，七天合计最多约 42 MB。但轮转本身可能失败，最现实的路径是
**用户用菜单打开了日志**：Windows 拒绝重命名一个被别的进程打开的文件，于是每次写入都静默跳过轮转
（那里刻意不为了记一行日志而失败），"2 MB 上限"就不再是上限。所以文件超过上限 4 倍时，保留最新的
一部分、丢弃较早内容，并在文件里写明原因。**有界的日志带一段缺口，好过无界的日志。**

这个日志是刻意加的：前面几次排查最缺的就是"出问题那一刻的现场"。

### 启动耗时：日志从哪一刻开始算

有人报「打开要十几秒」时，第一个问题是**这十几秒在谁那里**。实测（外部计时，因为 app 自己看不见
最早那一段）：

| 进程启动 → | 便携版 | 安装版（首次） | 安装版（之后每次） |
| --- | --- | --- | --- |
| app 就绪 | **15742 ms** | 2804 ms | **270–392 ms** |
| 页面加载完成 | **20553 ms** | 9857 ms | **5845–6065 ms** |

**便携版多出来的约 12.7 秒全在自解压上。** 它是 NSIS 自解压包：每次启动把整个应用（约 470 MB）
从 100 MB 的压缩包里解到 `%TEMP%\<随机目录>`，从那里运行，退出时删掉。读
`app-builder-lib/templates/nsis/portable.nsi` 确认过：`RMDir /r $INSTDIR` 之后紧接 `File /r`，
**无条件重新解压** —— 所以把 `portable.unpackDirName` 改成固定名字也**不会**带来复用，
它只改变解压到哪里。这是这个格式的固有代价，不是配置没调对。

**首次和之后要分开看**：安装版首次启动的 2804 ms 里，大头是 Windows Defender 扫描刚写入的
约 470 MB；热启动只要 270–392 ms。便携版没有"之后"—— 它每次解压出的都是新文件，于是每次都要
再被扫一遍。所以正确的说法不是"安装版快 12 秒"，而是**"便携版每次都是首次"**。

安装版（`npm run dist:installer`）把文件放到固定位置，启动时直接读，省掉这 12.7 秒。

日志里的时间线只能从**本进程的模块加载**开始算（`process.uptime()`，实测模块加载 78 ms、
`whenReady` 187 ms），所以它**看不见**自解压那一段 —— 那段发生在进程存在之前。启动那行因此记
`timing.moduleLoadMs` / `timing.appReadyMs`，窗口起来后再记一行：

```
启动     {"timing":{"moduleLoadMs":…,"appReadyMs":…},"mode":"packaged","portable":true,…}
窗口就绪  {"totalMs":…,"windowMs":…}
```

`portable: true` 是关键字段：看到它，就知道这些数字**不包含**那 12.7 秒。否则一次慢启动看起来
就像代码慢。

### 加载页：黑窗不能拿来当加载状态

窗口在页面取回来之前就创建了，而它的背景色是近黑 —— 恰好也是这个应用在**服务器不给页面**时的样子。
于是「正常加载中」和「本应用有一整套恢复机制的那个故障」长得一模一样，而恢复机制的提示在标题栏，
盯着黑矩形的人不会去看。

`platform/loading-document.js` 因此提供一个本地文档：logo + 「正在加载…」。两个约束都不是审美问题：

- **必须是 `data:`**。`web-contents-guard.js` 只放行 http(s)/about/blob/data/filesystem/chrome/devtools，
  所以 `loadFile()` 会被**本应用自己的策略**拦掉。logo 内联成 data URI，文档因此完全自足 ——
  `data:` 是不透明源，取不到任何外部文件。
- **必须带 body 子元素**。空文档判定要求「无 body 子元素 **且** 无脚本」，所以一个纯文字的加载页
  会被判成空文档 —— 每次启动清一遍用户的站点数据。实测 `bodyChildren: 2`，安全。

它被刻意抽成不依赖 `electron` 的模块：`platform/constants.js` 在加载期调 `app.getPath`，引用它的
模块根本无法单测，而这两条约束正是最需要被钉住的。诊断那边也配合了一处：`page-diagnostics.js`
只记录 http(s) 导航，否则这个几 KB 的 `data:` URL 会每次启动往日志里灌两遍。

代价也量过，不是感觉（同机 dev A/B）：加载页让「app 就绪 → 真正开始导航」从 146 ms 变成 391 ms，
**净成本约 245 ms**；换来的是打包版里约 1.8 秒的黑窗变成可见反馈。这笔交易不接近，但前提是知道
那 245 ms 是多少 —— 所以下次有人想「优化掉」这个加载页，先看这一行。

### 体验增强的统计：本地改了什么

`assets/douyin-experience-enhancer.user.js` 是第三方脚本，统计部分有几处本地修改，都标着 `LOCAL PATCH`。
**升级脚本会把它们冲掉**，升级后要重新加上；`tools/e2e/stats-main.js` 和 `on-screen-main.js`
会在漏掉时失败。

- **看不见就不计。** 本应用让页面始终是 `visible`（见 `backgroundThrottling`），所以原脚本挂机时照样计时。
  现在时长和条数都看 `window.__douyinDesktopOnScreen`：窗口被完全挡住或最小化时为 `false`。条数每个 tick 检查
  一次，在后面自动连播过去的视频，只有窗口重新露出来时还在放的那条才算。
  **不要改成看焦点**（`document.hasFocus()`）：试过，边看边干活、鼠标悬在上面滚动都会漏算，用户明确不要。
- **怎么知道被挡住。** `main/on-screen.js` 在窗口里放一个 1x1、**允许节流**的视图，它自己的可见性就是 Chromium 对
  整个窗口的判断。这依赖原生遮挡检测，所以启动参数里**不能**再加 `disable-backgrounding-occluded-windows`；
  抖音自己弹的窗口改为在 `browser-window-created` 时逐个关掉节流。
- **统计面板的排版是本地重做的**（`showStatsDialog` 到 `renderMonthlyBars`）。是 0 的项目也要显示，藏起来过，
  用户以为功能没了。
- **看直播的时长。** 直播间在另一个域名，数据库不能共用，所以由 `preload/watch-bridge.js` 采样、主进程存进
  `live-watch.json`，面板里单独一项。
- **多窗口累加。** 原脚本每次把自己的当天总数整条写回，后写的窗口会盖掉别的窗口。现在在同一个事务里读出
  已存的值，只加上本窗口新增的部分。
- **数据库连接被关掉后要能重连。** 清站点数据会关掉所有窗口的 IndexedDB 连接。

统计存在抖音域名的 IndexedDB 里，而黑屏修复要清的正是它。`recovery/blank-page.js` 在清除前后把统计读出、写回，
尽力而为：页面不应答就照常修复。**工具 → 清除抖音网页数据** 是用户主动清除，不保留。

### 续火花：每天在后台给勾选的好友分享一个视频

菜单「续火花」。每天在设定的**北京时间**段内随机一个时刻，开一个隐藏窗口：私信页查今天谁已经发过
→ 推荐页随机往下翻几条、跳过直播/广告/图文 → 分享面板按 uid 逐个点「分享」→ 回私信页核对。
流程与每一步的取舍写在 `main/spark-share.js` 与 `spark/page-steps.js` 的文件头，这里只记几条
不读代码就会踩的。

**"今天"是北京日期。** 火花按北京零点换天；这台机器在美东，北京零点是本地 11:00（夏令时 12:00）。
所以计划、补发、"今天发过没有"全按北京日算，时间段也按北京时间选（菜单里括号注本地时间）。
私信页显示的"昨天 20:15"是按**本机时区**渲染的，不能拿来判断，用 IM 模型上的 `createdAt`。

**隐藏窗口不挂 preload。** 优化脚本与体验增强都不进去，页面是抖音自己的；但它与主窗口共用
`session.defaultSession`（登录态），并照常被 `web-contents-created` 套上导航策略。所有页面操作
是 `executeJavaScript` 跑 `page-steps.js` 里的函数，DOM 的 `click()` 就够（实测分享按钮、面板
"分享"按钮都认），换视频用 `ArrowDown` 键盘事件。

**选择器表带备选，并且报告命中了哪个。** 命中的不是第一个候选就写一条 warn，改版能先在日志里
看到。`tools/inspect/spark-share-probe.js` 跑的是同一份步骤代码（在一个不挂 preload 的弹窗里），
排查时先用它看页面现在长什么样，`panelShare` 一律带 `"dry":true`。

**找人靠 uid，不靠名字。** 面板每行"分享"按钮上有 `data-userid`；会话 id 是 `0:1:<我>:<对方>`。
同步好友 = 私信页会话列表（滚动安全，都是已有会话）+ 分享面板**打开时**那几行（不滚动）。
前者只加载最近约 45 个会话，所以后者是必要的补充。

**分享成功的样子**（2026-12-18 实测）：弹出「分享成功」，那一行的「分享」按钮变成「捎句话」。
这两个只记日志、不作数，作数的是私信页里那条带视频 id 的消息。

**判断不了就照发。** 私信页找不到这个好友、或加载到的消息都在今天且没有我的，都算"未能确认"，
照发并记日志 —— 多发一条好过断火。分享后的核对用"我发的、带这个视频 id、在本轮开始之后"的消息；
核对不上算失败，10 分钟后重试，重试先查"今天发过没有"，所以真发出去了的不会再发第二次。

**遇到验证就停。** 运行中任何**可见的**验证 iframe（或 `验证码中间页`）都会让这一轮停下、窗口
显示出来留给用户、当天不再自动重试；点「立即执行一次」解除。不做任何绕过。

状态在 `settings.json → sparkShare`，每天每人的结果在 `spark-history.json`（60 天），失败现场
（截图 + 面板 DOM 轮廓）在 `logs/spark/`（保留最新 40 个文件）。

## 恢复机制

三类"页面坏了"，处理方式不同，**不要混为一谈**：

| 形态 | 判据 | 处理 |
| --- | --- | --- |
| 空文档 | `readyState: complete` + body 无子元素 + 无脚本 | 跑阶梯（清站点数据等） |
| 反爬挑战页 | 约 101 KB、`<body></body>` + 1 段混淆脚本（`_$jsvmprt`） | **不要动它**，它自己会算签名并跳转 |
| 验证码中间页 | `title === '验证码中间页'`，约 38 KB、有 body 有脚本 | 什么都不做，只提示用户 |

判据里的三项是**与**关系，并且刻意**不含** `decoded`（已解码字节数）。探针仍会把它带回来写进日志，
因为它对排查有用 —— 但它不进判定：Chromium 会把非空的 `text/plain` 与 JSON 响应包进元素里，
"有没有内容"这件事 `bodyChildren` 已经覆盖；而把 `decoded === 0` 也要求上，反而会**漏掉真正该修的那种**：
一个约 40 字节、有 `<html>` 却没有任何内容的空壳，它的 `decoded` 并不是 0。

第三种最容易误判：它有 body 有脚本，所以空文档检测器**不会**触发，窗口就那么废着、日志里也没有任何东西。

判定在 `isCaptchaState(state)`（纯函数，可单测）：

| 条件 | 说明 |
| --- | --- |
| `title === '验证码中间页'` | 主要依据 |
| `captchaFrameVisible && bodyChildren < 20` | 备选：**可见**的验证 iframe **且** 页面没有真实内容 |

探针只返回原始信号（`title` / `captchaFrameVisible` / `bodyChildren`），判定放在模块里 ——
探针是字符串、没法单测。**只凭"存在验证 iframe"判定会误报**：抖音在正常页面上就预建了一个隐藏的。

### 服务器不给页面（黑屏）

现象：窗口一片黑，**刷新没用、重启也没用** —— 因为病因是**持久化的站点状态**，不在内存里。

**首要嫌疑：「移除某些Cookie」开着。** 症状是**第一次打开正常、第二次就黑屏**，而且阶梯第 2 轮
报 `removedCookies: []` —— 找不到 `__ac_*` 可删，因为它们早就被脚本删掉了。

脚本的 `dy-cookie-remove__ac__` 开关会在**每次页面加载**时 `cookieManager.delete` 掉
`__ac_signature` / `__ac_referer` / `__ac_nonce`（`removeCookie()`，经 `Panel.execMenu` 注册，
所以每次导航都会跑）。这三个是服务器发给**这个客户端**的签名凭证；删掉之后下一次请求就成了
"服务器认得你、但你没带签名"，于是返回 **200 + 空 body** —— 正是本应用整套恢复机制要对付的那个空文档。
脚本自己的默认值是 `false`，它的说明也写着"阻止触发验证弹窗（**maybe**）"，是个猜测性的规避开关。

**用户总会拿浏览器对比**（"Edge 里刷抖音一点事没有，随便刷新都没限制"），这个对比是对的，而且恰恰
指向这个原因：浏览器不会删这些 cookie。0.2.4 之前**应用和文档都没有提过这件事**，所以它看起来
像服务器在限制用户 —— 这是它最贵的地方。

实测确认：同一个 profile、同一台机器、同一个构建，**只把这一个开关关掉就恢复正常**（日志从
"页面加载为空"变成站点自跳转 `?recommend=1` + 8 条控制台输出）。

所以现在：

- 启动时若该开关开着，日志里会有一条 warn（`lifecycle.js` 的 `warnAboutKnownHarmfulSettings`）；
- **工具 → 关闭「移除某些Cookie」** 一键关掉并广播 `gm-store-replaced`，运行中的页面立即生效；
- 规则与键名在 `storage/harmful-settings.js`（不依赖 electron，可单测）。上游若改了这个键名，
  `test/harmful-settings.test.js` 会失败 —— **静默找不到键就等于警告再也不响**。
- **不静默改用户配置**：开关是用户的，应用只提醒并提供一个一键关闭。

原因：抖音的反爬挑战（`_$jsvmprt`）靠网页存储算 `__ac_signature`。当 `localStorage` 被写坏
（实测只剩 2 个 key，正常约 54 个，`leveldb` 里还留着 `.tmp` 残留），签名永远算不对，
服务器拒绝后续导航，挑战再也没机会重跑 —— **死锁**。

`app/recovery/blank-page.js` 清掉站点**非 cookie** 存储
（`serviceworkers, cachestorage, localstorage, indexdb`），让挑战从零重跑，**登录态保留**。

阶梯式升级、永不放弃（早期版本修两次就永久放弃，而且不留任何日志 —— 那才是"过几小时又黑、只能重启"的真因）：

| 轮次 | 动作 | 触发前的等待 |
| --- | --- | --- |
| 1 | 清站点非 cookie 存储 | 0（立即） |
| 2 | 再加：删 `__ac_signature` / `__ac_nonce` / `__ac_referer`（**只删反爬 cookie，登录 cookie 一个不碰**） | 5s |
| 3 | 再加：清 HTTP 缓存 | 20s |
| 4+ | 重复第 3 轮 | 60s → 180s → 300s → 600s（上限） |

**第 1 轮立即、其余每轮都要等 —— 这是被一次真实故障修出来的。** 前三轮原先的等待都是 0，而每轮都以
`reloadIgnoringCache()` 收尾，也就是**不到两秒内对服务器发了 3 次请求**（实测日志：`21:44:57.021`、
`21:44:57.820`、`21:44:58.767`）。服务器有一个**会因请求频率而收紧**的状态，所以这个"激进的开场"
恰恰让它正在修的那个故障更容易持续。用户的原话是「自动等待重试 6 次也没好」。

上限从 300s 拉到 600s 是同一个理由：实测**机器静默约 5 分钟**服务器才恢复，而每 5 分钟重试一次
等于永远不给它这 5 分钟 —— **一个会阻止恢复的修复，比一个放弃并说明的修复更糟**。

> **这两段写在「移除某些Cookie」那个真因被发现之前，所以要打折看。** 当时"静默 5 分钟才恢复"的观察，
> 很可能是在那个开关开着的情况下做的 —— 恢复的原因未必是"静默"，也可能是别的东西变了。
> 间隔本身仍然保留（三秒内连发三次请求不像话，而且修复是兜底手段，等久一点几乎没代价），
> 但**"服务器会因为请求频率而收紧"这个结论目前证据不足**，不要再拿它当解释用户故障的首要理由。
> 首要理由是上面那个开关 —— 用户拿浏览器一对比就能证明服务器没在限制他。

**另外注意：第 2 轮的动作和那个有害开关是同一件事** —— 都删 `__ac_*`。区别在时机：开关是在
**页面正常时**每次加载都删，把好的请求变成坏的；阶梯只在**页面已经空了**的时候删一次，那时删掉一个
可能已经失效的签名，还有机会让服务器重新发一个挑战。所以它保留 —— 但要知道它是在"已经坏了"的
前提下做的动作，**不能理解成"删这些 cookie 是好事"**。

过了阶梯之后，日志与窗口标题改成「服务器暂时没有返回页面，正在等待重试」—— 不是本地能修的事，
就不该说成"正在自动修复"。**给用户的建议也随之明确：不要反复重启。**

判定条件刻意保持严格（文档已加载完 **且** body 无子元素 **且** 无脚本）：抖音正常页面有上百个元素，
反爬挑战页自带 inline 脚本，所以这个组合不可能是"正在加载中"；而断网时 Chromium 的错误页有 body 内容，
所以**离线不会触发**这套清理。

`settleMs = 700`：判定条件已保证文档加载完了，不需要为慢渲染留时间，只要解析器落定 ——
三档阶梯因此约 2.7 秒走完（每轮约 0.84 秒）。修复过程会显示在**窗口标题**上
（`抖音 — 页面加载异常，正在自动修复（第 3 次）`，恢复后变回 `抖音`）：**没人会等一个看起来卡死的窗口**。

手动入口：**工具 → 修复无法加载的页面**（直接跑完整阶梯，不是从第 1 轮开始）。

### 弹窗点不动

抖音的「是否保存登录信息？」有条卡死路径：

- **倒计时路径是同步的**：`defaultHandler` 直接调用清理函数，所以不点它总会自己消失。
- **点击路径不是**：`confirmHandler` 里是 `someAsyncCall().then(() => h()).catch(() => h())`，
  而**只有 `h()` 里的清理会移除弹窗**。那个调用一旦不 settle，弹窗就永远留着。
- 点击还会 `clearTimeout()` **取消倒计时**，所以点过之后弹窗再无自救办法。
- 此时按钮已进入 Semi 的 loading 态（`pointer-events: none`），遮罩罩住整页。

`app/recovery/stuck-dialog.js` 的解法是**复用抖音自己的同步清理**：从弹窗容器的
React 容器属性沿 fiber 树找到组件的 `defaultHandler` prop 并调用它 ——
也就是倒计时按钮走的那条路径。找不到该 prop 时才兜底移除容器节点。

| 触发方式 | 时机 |
| --- | --- |
| 工具 → 关闭卡住的弹窗 | 立即 |
| 页面内 watcher | 检测到"弹窗还在 + 至少一个按钮不可用"后立即恢复（实测 0.7–1.1 秒） |

> **为什么是"至少一个"而不是"全部"**：只点「保存」时「取消」仍可点，要求全部不可用会完全检测不到。
> 而"有按钮在 loading"就等价于"点过了、关闭路径正在等那个调用"，因为点击同时取消了倒计时。

> **为什么不等宽限期**：点击发起的请求是 fire-and-forget，关掉弹窗**不会取消它**；抖音自己的倒计时
> 路径也是同步关闭的。等待没有收益，只会让用户以为程序坏了。唯一的让步是状态需连续两次轮询成立
> （弹窗在屏时 100ms 一次），以免把单帧重渲染误判成卡死。

**检测节奏按需分档。** 弹窗属于"退出登录"，日常根本不存在，所以空闲时 500ms 才看一次（一次
`getElementById`）；弹窗出现后切到 100ms，因为卡死状态可能在一次点击内翻转。这原来是固定的 400ms
`setInterval`，两个方向都不对：弹窗不在时白跑，而 preload 的定时器**在窗口被遮挡时会停摆**
（实测 2 s 的间隔 30 秒只跳 3 次就再不增长）—— 那意味着恢复会悄悄失效。改用动画帧：帧在页面不被
渲染时自然停下（那正是没有任何东西可点的时刻），且与绘制同一个时钟。没有帧时钟时退回定时器 ——
watcher 静默不工作，是这里最贵的失败。

"按钮不可用"覆盖多种信号：`pointer-events: none`、`disabled`、`aria-disabled="true"`、
`semi-button-loading` 类、**只带一个 spinner 子元素**。漏判是**静默**的（什么都不发生、也不打日志），
所以类名被改时还会退回 `[class*="trust-login-dialog-button"]`；并且弹窗存在但超过 9 秒仍未被判定为卡住时，
会打一条诊断日志把按钮形态写进去 —— 让下一次漏判**可查**。

### 渲染进程真的卡住

`app/recovery/responsiveness.js` 监听 `unresponsive` / `responsive`，弹一个「继续等待 / 重新加载页面」
的选择框。这里的宽限期是**合理**的（长时间同步任务不该触发无意义弹窗），与弹窗那条"立即关闭"方向相反 ——
判断依据是同一个问题：**等待能换来什么**。

## 测试

```console
npm test          # 单元：URL / 协议策略、配置导入导出与备份恢复、恢复逻辑
npm run test:e2e  # 端到端：真实 preload + 本地桩服务器
npm run test:all  # 全部
```

单元测试跑在 `node --test` 下，**不需要 Electron** —— 所以纯逻辑尽量挪进不依赖 `electron` 的模块
（`main/titles.js`、`platform/script-meta.js` 就是这么来的）。

**刻意串行**（`--test-concurrency=1`）。并行时 Node 测试运行器的进程间协议会偶发
`Unable to deserialize cloned data due to invalid or unsupported version`，表现为某个测试文件整体失败、
连测试条数都对不上（142 vs 146），而单独跑那个文件是全过的。串行后连跑 3 次全绿（当前 178 个用例）。
这是运行器的环境问题，不是被测代码的问题 —— 但一个偶发红的 `npm test` 会让所有人开始忽略它。

剩下几个模块（`platform/downloads.js`、`web-contents-guard.js`）的行为本身就长在 Electron 对象上，
拆不干净，于是用 `test/helpers/electron-stub.js` 在 `require` 之前把 `electron` 换掉。原因很具体：
Electron 之外 `require('electron')` 返回的是**二进制路径字符串**，`const { app } = require('electron')`
得到 `undefined`，而 `platform/constants.js` 在加载期就调 `app.getPath('userData')`（那是刻意的，
见该文件注释）—— 于是模块根本 import 不进来。

| 测试文件 | 覆盖 |
| --- | --- |
| `titles` / `title-state` | 窗口标题的文案，以及"页面改标题不能冲掉修复提示" |
| `profile-dir` | 数据目录规则，以及搬家时复制什么、跳过什么 |
| `loading-document` | 加载页与导航白名单、空文档判定的交叉约束 |
| `video-visibility-guard` | 判定哪些注入样式会藏住视频；选择器直接从 bundle 里取 |
| `url-policy` | 协议与域名判定（含仿冒域名） |
| `config-transfer` / `config-backup` / `gm-store` | 备份格式、导入校验、键与原型安全 |
| `blank-page` | 空文档与验证码判定、阶梯动作、时限与定时器回收 |
| `http` | 重定向跟随、取消、响应体上限（本地服务器，不出网） |
| `downloads` | 下载策略与 `GM_download` 的回调链 |
| `diagnostics` | 日志轮转与控制台消息折叠 |

端到端用本地 TLS 服务配合 Chromium host resolver 伪造一个真实的 `www.douyin.com`
（`douyin.com` 在 HSTS 预加载列表里，必须走 HTTPS），并加载生产用的 `app/preload/index.js` 与内置脚本。

> 端到端**不**覆盖下载策略，原因有两条：自定义协议在 Chromium 里根本不会启动下载，没有事件可断言；
> 而 e2e 骨架自建窗口与 IPC，并不跑 `app/main.js`，也就碰不到 `lifecycle.js` 里那次挂载。
> 所以"处理器到底有没有被调用"由单元测试用假 session 直接 emit `will-download` 钉住。

> `tools/e2e/certs/` 下的自签证书不入版本管理，测试运行时用 `openssl` 自动生成。
>
> 测试传了 `--no-proxy-server`：本机若有代理，Chromium 会把请求交给代理而不做本地解析，
> `host-resolver-rules` 失效，测试会**悄悄打到真实的 douyin.com**。每个用例都断言
> `window.__douyinDesktopLocalStub`，证明自己确实跑在桩页面上。
>
> 运行器会清掉 `ELECTRON_RUN_AS_NODE` / `NODE_OPTIONS`：前者会让 Electron 退化成普通 Node，
> 导致所有用例以难以理解的方式失败。手动跑单个 e2e 脚本时同样要清 ——
> `ELECTRON_RUN_AS_NODE=`（赋空值）**不等于**取消设置。

## 打包与发布

```console
npm run dist        # 安装版 → dist/抖音 Setup x.y.z.exe（NSIS，单用户，可选安装目录）
npm run clean:stale # 清理历史遗留的构建目录
```

**只发布安装版。** 曾经同时发布便携版，已停掉：便携版每次启动都要自解压约 470 MB，实测到窗口就绪
约 15.7 秒，而安装版热启动只要 270–392 ms（数字见
「[启动耗时](#启动耗时日志从哪一刻开始算)」）。少一个产物也少一份要维护的说明。

`oneClick: false` + `allowToChangeInstallationDirectory: true` 让安装器带一个目录选择页。它是
per-user 的，所以默认位置在 `%LOCALAPPDATA%\Programs\抖音`，不需要管理员；但**用户可以选一个
不可写的目录**，那种情况下安装会失败，或者应用启动时回退到 `%APPDATA%` 并记一条 warn。

`deleteAppDataOnUninstall: false` 是刻意的：卸载不该顺手删掉 `%APPDATA%` 里那份历史数据。
（安装目录里那份 `data\` 会随卸载一起删 —— 见「[数据目录](#数据目录打包后的版本自带数据)」。）

网络受限时先设镜像：把 `ELECTRON_MIRROR` 设为 `https://registry.npmmirror.com/-/binary/electron/`。
不要设 `ELECTRON_BUILDER_BINARIES_MIRROR` —— 它会改变 NSIS 工具链的缓存 key 触发重新下载，
本机已缓存过原始来源时反而容易撞上 Windows 的 EPERM。

### 构建前会先清空 `dist/`

`npm run dist` 会先跑 `predist` → `tools/build/clean-dist.js`。

原因：electron-builder **无法替换**已存在的 `dist/win-unpacked` —— 它先写 `win-unpacked.tmp`
再改名覆盖，而 Windows 在旧目录还在时拒绝这次改名（EPERM）。早先的绕过办法是手动把 `dist` 移开，
代价是每次构建都留下一个约 470 MB 的 `dist.prev.<时间戳>`。改成先删再建，两个问题一起消失；
删不掉时**明确失败并说明原因**（通常是便携版还在跑），而不是留下半删状态。

> 别用 `npm run dist --dry-run` 试跑：`--dry-run` 只对 npm 自身生效，**`predist` 照样会执行**。

历史遗留目录用 `npm run clean:stale` 清理。它会**点名**是哪个文件被别的进程打开着 ——
Windows 不允许删除已打开的文件，这是共享冲突而**不是权限问题**（改权限或夺取所有权都没用），
所以不点名的话完全没法排查。

发布：打 tag，用 `gh release create` 上传两个产物。资产名用 **ASCII**（`x.y.z.exe` / `x.y.z-setup.exe`，
把文件复制一份再上传），与历史 release 的 `0.2.0.exe` 保持一致，便于脚本按固定规则下载。
GitHub 连接不稳时给命令加重试，并先查是否已留下带资产的草稿，避免重复上传上百 MB。

## 排查手册

`tools/inspect/` 里的探针通过 CDP 连到**正在运行**的 app，只回答"现在到底发生了什么"，
输出是给人看的 JSON。它们**不是测试**：单元测试在 `test/`，端到端在 `tools/e2e/`。
完整索引见 `tools/inspect/README.md`。

| 症状 | 手段 |
| --- | --- |
| 页面渲染了没有 | `black-screen-probe.js` |
| 服务器到底给了什么 | `navigation-status-probe.js`（状态码 / 响应头）、`response-body-probe.js`（响应体：空响应 / 反爬挑战 / 真实页面） |
| 复现"服务器不给页面" | `simulate-refused-document.js`（单次）、`simulate-persistent-refusal.js`（持续，验证整条阶梯） |
| 会话与存储 | `session-cookie-probe.js`、`cookie-transfer-probe.js`、`clear-storage-probe.js` |
| 弹窗形态与关闭耗时 | `frozen-dialog-probe.js`、`invoke-dialog-handler.js`、`measure-dialog-close.js` |
| 滚动 / 切视频掉帧 | `style-cost-probe.js`（脚本 `:has()` 分支的样式重算代价，A/B，不需要登录） |
| 直播页卡、或怀疑脚本的等待逻辑在烧 CPU | `wait-observer-probe.js`（`waitNode` 家族的开销归因：观察器配置 vs 选择器单价，不需要登录） |
| 切到别的窗口后画面停住 / 怀疑被当成后台 | `occlusion-probe.js`（逐秒采样 rAF 与定时器，五种窗口状态，可加 `--flag` / `--throttled` 对照） |
| 怀疑 console 转发在拖主进程 | `console-forwarding-probe.js`（主进程 CPU/千条，三种订阅方式） |
| 是我们的壳还是环境 | `plain-electron-probe.js`（纯 Electron，不带 preload 与脚本） |

**启动即退出（GPU 子进程）**：现象是双击后一闪而过，日志里连续若干条
`GPU process exited unexpectedly: exit_code=1`，最后 `FATAL: GPU process isn't usable. Goodbye.`。

这是 Chromium 自己的行为，**与应用代码无关**：同机同源码的开发运行与打包版会一起出现，而应用自己的
运行日志里 GPU 事件为 0。逐参数实测：`--in-process-gpu` / `--disable-gpu-sandbox` / `--no-sandbox`
都能正常启动；`--disable-gpu-process-crash-limit` 不中止但 26 秒内重试 436 次，不可用。
指向 **GPU 进程的沙箱初始化**。绕过：`npm start -- --in-process-gpu`；一般重启机器即可恢复。

**文件被占用、删不掉**：先确认没有残留的 app 进程，再用 Process Explorer 的 Ctrl+F（Find Handle）
查持有者。报共享冲突而不是权限错误，说明确实有进程打开着它，改权限没有用。

**行为异常、怀疑是环境**：用 `plain-electron-probe.js` 做对照 —— 同一份代码换干净 profile 或纯
Electron，一步就能把"我们的代码"和"环境 / 持久化状态"切开。
