# CLI 与 Agent 使用说明（0.9.9）

Agent 可以直接调用命令识别视频、读取作者作品、下载视频，并取得本地文件路径与媒体信息。所有命令默认输出一个 JSON 对象，退出码标识成功、参数错误、超时或部分失败。

![Agent 调用流程](images/agent-flow.svg)

## Agent 快速调用（0.9.9）

安装后，在程序目录运行下列命令。每条命令向标准输出写一个 JSON 对象。Agent 可直接启动随安装包提供的 Node，传入参数数组。中文、多行正文或 API 配置建议用 UTF-8 JSON 文件或标准输入传递。

```powershell
.\fengsha-cli.cmd capabilities
.\fengsha-cli.cmd capabilities articles-collect
.\fengsha-cli.cmd articles 'https://mp.weixin.qq.com/s/文章标识' --output 'D:\文章归档'
.\fengsha-cli.cmd articles
.\fengsha-cli.cmd articles --id 已保存文章ID --output 'D:\离线阅读'
.\fengsha-cli.cmd call transcription-start --input 'D:\请求\转录.json'
```

**离线公众号网页**　直接传入一篇文章链接即可识别并保存。成功后打开 `data.html` 指向的文件。正文保留原版布局，图片和已取得的视频、音频按相对路径放在原位置。请连同整个 `data.directory` 文件夹复制。省略 `--output` 时返回文章库内的路径，指定时在目标父目录创建独立副本。已有归档可通过 ID 离线导出。资源缺失会返回已有文件、`failures` 或 `missing`，退出码为 4。需要微信验证时看 `status`、`message` 及逐篇 `error`。

**批量文章**　用 `call articles-start` 传入 `{"request":{"mode":"links","platform":"公众号","input":"链接1\n链接2"}}`。按返回的 `recordId` 和 `items[].id` 用 `call articles-collect` 提交 `{"recordId":"本次清单ID","ids":["选中的文章ID"]}`。按作者或关键词获取清单时，`mode` 使用 `author` 或 `search`，并可指定 `limit`（1–100）。`articles-more` 继续当前清单，`articles-list` 查询保存结果与 `savedId`。作者身份、平台限流或登录要求会反映在返回状态中。

**转录归档**　`call transcription-archive` 接收 `{"id":"转录ID","draft":{"title":"会议记录","summary":"摘要","notes":"备注","tags":"项目,会议"}}`。传入本次要保存的审阅内容，`call transcription-get` 可取回保存结果；`call transcription-unarchive` 传入 id 即可移回待审阅。v0.9.9 起缺少 draft 时在客户端返回参数错误。

**发现与调用**　`capabilities` 列出本版本支持的操作名、参数名、类型和必填状态。`call 操作名 --input 参数.json` 使用具名参数，`--input -` 从标准输入读 JSON；无参数时直接 `call 操作名`。单个对象通常直接在 `data` 中，数组、空值和标量放在 `data.value`。查询后台操作时使用同一个 `--data-dir`。退出码 0 表示命令已返回；已排队任务以任务详情的最终状态为准。超时后先查任务或历史，再决定是否重试。

| 桌面功能 | Agent 操作与结果 |
| --- | --- |
| 博主、作品、评论 | 现有 `creator`、`search`、`notes` 继续可用。`user-search-*`、`creator-*` 和 `content-*` 支持翻页、状态和取消。`comments-start` 接收作品搜索的 recordId、itemId；`comments-history/select/more/export` 分别用于历史、切换、续读和本地 JSON 文件。实际操作名见 capabilities。 |
| 私信 | `contact-prepare` 按评论记录、用户、发送账号和正文准备，返回记录 ID 后才能 `contact-send`。批量使用 `contact-batch-preview` 和 `contact-batch-send`。发送前核对返回的对象和正文。 |
| 稿件和视频二创 | `content-clone`、`content-draft-get/save`、`content-assets-add`、`content-image-edit`、`content-remix`、`content-render-video`、`content-export`。保存稿件的 value 包含读取时的 revision、title、body、tags、visibility 和 assetIds。导出返回实际目录。 |
| 转录与翻译 | `transcription-start` 的 request 可传 text、url、mediaId 或 inputId。示例参数为 `{"request":{"text":"要整理的文稿","title":"会议记录"}}`。本地文件先用 `transcription-choose` 传 file，使用返回的 id 作为 inputId。用 `transcription-get` 查询到 ready 后，向 `transcription-export` 传 id、format、output。可用 txt、md、srt 等格式，需给出新文件路径。翻译示例为 `{"id":"转录ID","action":"translate","options":{"languages":["en"]}}`，通过 `transcription-action` 提交。 |
| 视频工作流 | `video-start` 用 request.url、mediaId 或 inputId 开始，`video-list/get` 查询，`video-action` 处理 cancel、resume、correct、accept-correction、rewrite、article、article-images 等步骤。保存和确认操作需带上当前任务、稿件及校正版本信息。 |
| AI 和配音 | `ai-config/models/save/test` 管理模型；`voice-config/save/status/clone/preview` 管理声音和试听；`content-voice-review/approve/generate` 使用当前稿件返回的校验值审批配音。外部模型按用户的服务配置计费。 |
| 发布 | `content-publish-open` 明确稿件、平台、账号和模式。`content-publish-fill` 与 `content-publish-submit` 分开调用，均须传相同的稿件 id 和 accountId。最终结果以官方页面回执为准。 |
| 账号、设置、资料库 | `accounts` 查账号，`account-add/action` 管理记录，`login` 或 `external-login` 打开官方登录页，`complete-account` 检查登录结果。`settings-get/save` 读写下载设置，`media-tags/relocate` 更新标签或文件位置，`remove-records` 处理指定记录。 |

登录、验证码、账号文件导入及官方发布页面可能需要用户在窗口操作。连接状态可由 `collector-connection-status` 查询。系统证书与代理设置由桌面端处理。命令共用当前 Windows 用户的资料和登录状态。Agent 应在用户授权的账号、收件人、稿件和服务范围内执行发送、发布、删除和付费生成。

## 1. 选择命令入口

### 已安装的 Windows 版本

0.4.0 安装目录内新增 `fengsha-cli.cmd`，它调用安装包自带的 Node 和程序。普通使用不需要另装 Node / Python。在 PowerShell 中可这样调用，路径替换为自己的实际安装目录：

```powershell
& 'D:\你的安装目录\程序\fengsha-cli.cmd' help
& 'D:\你的安装目录\程序\fengsha-cli.cmd' version
```

Agent 的进程工具可直接启动安装包自带的 Node，避免依赖 Windows shell：

```text
可执行文件：<程序目录>/resources/bin/node/node.exe
参数：<程序目录>/resources/cli/fengsha.mjs inspect <视频链接>
```

`fengsha-cli.cmd` 是批处理入口，使用 `execFile` 的 Agent 应调用 Node 入口，或通过 `cmd.exe /d /c` 调用批处理。无需设置 PATH，不要把账号 Cookie 或 AI 密钥写入命令。

### 源码项目

完成[安装部署](安装部署.md)中的依赖与 bin 组件准备后，调用：

```powershell
node cli/fengsha.mjs help
node cli/fengsha.mjs version
```

`pnpm cli` 适合人工执行；它会额外打印 pnpm 日志。Agent 要解析纯 JSON 时，请直接用 Node 入口。

## 2. 识别链接与读取清单

```powershell
node cli/fengsha.mjs inspect 'https://www.bilibili.com/video/实际BV号' --limit 30
node cli/fengsha.mjs inspect 'https://www.youtube.com/watch?v=实际视频ID' > 视频清单.json
```

也可把包含分享链接的整段分享文案作为一个带引号参数。一次最多识别 30 个链接；合集读取最多 300 条，默认 30。返回内容包括 `groups`、`items`、标题、作者、平台、稳定内容 ID、时长、画质、已读取数量和完整性标记，不返回账号会话和签名媒体下载地址。

```json
{
  "ok": true,
  "command": "inspect",
  "data": {
    "items": [
      {"platform": "B站", "title": "视频标题", "author": "作者", "sourceId": "BV...", "url": "https://www.bilibili.com/video/BV..."}
    ],
    "errors": []
  }
}
```

这是结构示例，不是某个实际平台验收结果。全部链接失败会返回非零退出码；部分失败时 `ok:false`，成功条目仍在 `data.items`，失败原因在 `data.errors`。保存 JSON 请使用 UTF-8；Windows PowerShell 5 的默认重定向可能是 UTF-16，应改用 `Set-Content -Encoding utf8` 或由 Agent 直接保存 stdout。

## 3. 读取博主作品

```powershell
node cli/fengsha.mjs creator 'https://www.youtube.com/@实际频道' --limit 100
node cli/fengsha.mjs creator 'https://www.douyin.com/user/实际作者ID' --limit 50 --period 30 --keyword '读书'
node cli/fengsha.mjs creator 'https://space.bilibili.com/实际UID' --limit 50 --period custom --from 2026-09-01 --to 2026-09-30
```

默认读取最多 50 条，按现有分页适配器读取，最多可指定 100000。`--period` 支持 7、30、90、all、custom；`--include-unknown` 包含日期未知作品，`--include-downloaded` 包含已下载条目。日期、关键词过滤作用于实际读取条目，不表示该作者只有这些符合条件的作品。

返回 `data.id` 是已保存博主清单记录，包含作者身份、`total`、`scanned`、`status`、`complete` 和 `items`。平台未返回总数时为 null；到末页只代表当前可访问范围。中断仍保留清单，返回部分结果和非零退出码。

```powershell
# 查看已保存清单，不再次访问平台：
node cli/fengsha.mjs creator --record '上一步data.id'
# 按清单已保存条件继续读取，原有限额增加50条：
node cli/fengsha.mjs creator --record '上一步data.id' --continue
```

需要改变筛选条件时，用原链接创建一次新的读取。`--continue` 沿用已有条件，命令中新的日期 / 关键词不替换旧条件。

## 4. 直接下载与等待完成

```powershell
node cli/fengsha.mjs download 'https://www.bilibili.com/video/实际BV号' --output 'D:\视频素材' --quality 1080
node cli/fengsha.mjs download --list '视频清单.json' --indices 1,3 --output 'D:\视频素材'
node cli/fengsha.mjs download --record '博主清单ID' --all --archive author
```

默认等待任务完成，返回 `data.files[].filePath`、文件字节数、时长和任务 ID，供 Agent 继续分析或调用其他本地工具。画质支持 best / 1080 / 720 / 480；归档规则支持 flat / author / collection。未指定目录、画质时使用现有桌面设置。

清单只有一条时可直接下载；有多条时必须用从 1 开始的 `--indices` 编号，或明确指定 `--all`，避免 Agent 将整个合集误当成单视频。一次 CLI 提交最多 1000 条，更多需分批。既有文件存在时跳过，并在 `data.existing` 返回路径；`--force` 表示另存一份。

同一来源只选择一种：位置参数链接、`--list` 文件或 `--record` 记录。JSON 清单可直接保存 inspect / creator 输出，也可提供 items 数组。平台和 URL 必须一致。

```json
{
  "ok": true,
  "command": "download",
  "data": {
    "added": ["任务ID"],
    "skipped": [],
    "files": [{"taskId": "任务ID", "filePath": "D:\\视频素材\\作品.mp4", "size": 1234567, "duration": 60}]
  }
}
```

### 异步下载与任务恢复

```powershell
node cli/fengsha.mjs download --list '视频清单.json' --all --no-wait
node cli/fengsha.mjs tasks
node cli/fengsha.mjs tasks --id '任务ID'
node cli/fengsha.mjs task --id '任务ID' --action pause
node cli/fengsha.mjs task --id '任务ID' --action resume
node cli/fengsha.mjs task --id '任务ID' --action retry
node cli/fengsha.mjs task --id '任务ID' --action cancel
```

`--no-wait` 入队后立即返回 ID，任务在同一队列后台执行。`--timeout` 是等待秒数，默认 3600，最多 86400。等待超时不取消已经提交的下载：先查询 tasks，避免重复创建任务。CLI 被强行终止也不等于后台任务已取消；需要取消时调用 task cancel。暂停 / 重试、限流冷却、账号过期与媒体检查沿用桌面逻辑。

## 5. 读取已下载视频

```powershell
node cli/fengsha.mjs media
node cli/fengsha.mjs media --id '媒体ID'
node cli/fengsha.mjs probe --file 'D:\视频素材\作品.mp4'
```

media 返回媒体记录、本地绝对路径、大小、时长、画质及 `exists`。probe 使用现有 ffprobe 检查本地文件的媒体流并返回大小、时长和高度；它不将整个视频编码进 JSON，不替代理解视频画面或语音的模型。Agent 取得 `filePath` 后可将视频交给自己支持的读取、转录或分析工具。

## 6. 运行方式与账号

```powershell
node cli/fengsha.mjs environment
node cli/fengsha.mjs accounts
node cli/fengsha.mjs service
node cli/fengsha.mjs service stop
```

- 桌面已打开：CLI 通过本机命名管道调用该实例，复用同一账号、任务、媒体和配置，不另开第二个资料库写入进程。
- 桌面未打开：自动启动隐藏的后台实例；任务在运行时保留，空闲且没有请求约 30 秒后退出。service stop 只停止空闲后台实例，已有任务或正常桌面窗口时明确拒绝。
- 冷启动需要等待 Electron 与组件检查完成。后台启动失败或旧桌面版本没有 CLI 时先更新版本。
- 默认资料目录与桌面版本一致。`--data-dir 'D:\Agent隔离资料'` 可建立独立资料目录，适合测试；这个目录没有原账号和设置。指定目录只是隔离资料，下载路径仍需用 `--output` 明确选择。
- 本机通道需要该用户资料中的随机认证标记，CLI 自动处理；没有网络 HTTP 监听，不暴露远程 API。标记是本机临时资料，不上传 GitHub。
- CLI 不接收登录密码、Cookie 或 AI 密钥。需要登录 / 扫码 / 验证时由本人在桌面“账号管理”或官方平台窗口完成；可能出现官方网页窗口，无法承诺所有平台无人值守。
- 视频号沿用按任务连接，会临时操作当前用户专用证书与代理，任务结束恢复。真实微信必须在线；组件准备好不等于微信已连接。

## 7. Agent 最小接入约定

1. 先执行 help / version / environment，确认入口、版本与组件。
2. 执行 inspect 或 creator，核对平台、作者、标题、数量和 complete；不把部分清单当成账号全部历史。
3. 从用户授权范围选择编号或明确全部，调用 download。
4. 同时检查进程退出码和 JSON 的 ok。成功后使用 files / existing 的 filePath；异步或超时先查询 tasks。
5. 遇到登录、限流、私密内容或平台验证码时报告明确原因，交由本人处理；不循环盲目重试。
6. accounts 只用于查看状态，不读取本机加密会话或向其他应用传递凭据。

| 退出码 | 含义 | Agent 建议动作 |
| --- | --- | --- |
| 0 | 命令成功，下载模式可能是完成、去重或明确的异步入队 | 查看 data 中对应字段 |
| 1 | 运行失败，例如平台登录 / 组件 / 网络错误 | 读取 error.code / message，处理原因 |
| 2 | 参数、清单、编号或批量选择错误 | 修正调用参数 |
| 3 | 等待超时 | 查询 tasks，后台可能仍在执行 |
| 4 | 部分读取 / 部分下载未完成 | 保留成功结果，核对未完成部分 |

CLI 没有扩大平台支持范围。小红书仍为实验接入，真实微信作者采集仍需现场验证；既有公开平台实测范围见 [README](https://github.com/123225073/AI_Video_Download)。源码 CLI 与安装版验收记录见 [0.4.0 验收](https://github.com/123225073/AI_Video_Download/blob/main/docs/验收-0.4.0.md)。

## 0.4.2：补全 B站旧清单

```powershell
node cli/fengsha.mjs creator --record '博主清单ID' --refresh
```

每次最多补50条缺失信息。它保留原来的读取位置与已取得字段，不重新下载视频；返回 metadataMessage / metadataPending。仍有缺失时返回退出码4，修复成功返回0。不能与 --continue 同时使用。原生列表单页30条，--limit仍为原来的数量上限。inspect返回metadataOnly:true时只确认视频信息，实际格式需在下载时解析。平台请求受限仍需本人更新会话、验证或等待。

## 0.4.2：中断与超时

`creator` 在读取失败时保留已取得的 `items`，返回 `complete:false`、`partial:true` 和退出码4。`restartRequired:true` 表示下次继续会从第一页重新读取，例如切换账号或失败的重读；Agent 应说明这一点。普通中断仍沿用有效读取位置，不重复提交下载。

`download --timeout` 的等待预算从发出下载请求开始，包含解析、入队和完成轮询，不在入队后重新计时；服务冷启动另有启动等待。轮询超时返回已入队 ID，任务继续后台执行。复用排队期间恢复的完整文件也返回文件路径、大小与时长。平台账号会话只通过桌面账号管理配置，CLI 不读取普通浏览器的私密登录资料。

## 0.4.3：B站登录前置提示

B站 `creator 链接`、`creator --record ID --continue` 和 `creator --record ID --refresh` 在应用未保存可用登录会话时返回 `ok:false`、`error.code:BILIBILI_LOGIN_REQUIRED` 和退出码1。Agent应提示本人进入桌面账号管理完成 B站登录；不要循环重试，也不要把它解释成平台已经拒绝了本次清单请求。

`creator --record ID` 仅读取历史结果，不要求重新登录。单条公开视频的 inspect/download不增加这一博主登录前置限制。账号状态与本机登录资料的存在仅作为前置检查，平台实际有效性仍以请求响应为准。

## 关键词搜索用户（0.5.0）

例如：node cli/fengsha.mjs search 'AI' --platform YouTube。五个平台都可选择；返回 data.users 的公开资料及主页链接。需要人工验证时 status=needs-action，退出码4；不要自动循环重试。继续当前搜索使用 search --record 搜索ID --continue，搜索ID在本机当前进程内有效。浏览器窗口保持打开时后台等待人工处理，不自动按普通空闲退出。

核对用户后把 url 传给 creator，再按原流程选择视频执行 download。完整字段、各平台登录/连接条件和图文操作见 [用户搜索](用户搜索.md)。


## 作品搜索与克隆（0.6.0）

`node cli/fengsha.mjs notes 'AI' --platform YouTube --limit 50` 默认最近一个月，可用 --from YYYY-MM-DD、--to YYYY-MM-DD、--include-unknown 修改日期范围。返回搜索记录 ID 及作品 ID；`notes --record 搜索ID --continue` 继续有效游标。

`node cli/fengsha.mjs clone --record 搜索ID --id 作品ID` 克隆原稿；视频文字异步提取，可用 `drafts --id 稿件ID` 读取状态、正文和本机素材路径。`drafts` 列出保存的稿件。CLI 克隆不会自动调用付费图片服务；AI 二创、发布及逐位联系可通过独立的 call 操作发起。未确认结果和平台验证应说明原因，不能自动循环重试。

`notes` 遇到登录验证或未完成读取返回 partial=true、退出码4；不能把等待验证当作零条搜索成功。
