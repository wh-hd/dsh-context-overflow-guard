# dsh-context-overflow-guard

一个很小的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）插件：当模型上游返回的上下文超限文案未被 DSH 内置分类器识别时，补上“压缩历史并重试”的恢复路径。

[English](README.md)

## 问题背景

DSH 0.4.0-rc.1 已能识别多数上游的上下文超限报错，并自动压缩历史后重试。但部分上游使用了它未覆盖的措辞，例如 OpenCode Go 返回的 HTTP 400：

```text
400: {"type":"invalid_request_error","message":"Upstream request failed: [invalid_request_error] The input is longer than the model's context length trace_id: ..."}
```

DSH 的 `isContextWindowExceededError` 和 pi-ai 的溢出规则都没有匹配到这条文案，于是它被归类为 `INVALID_REQUEST` 而不是 `CONTEXT_WINDOW_EXCEEDED`。`dsh-compaction-basic` 的溢出恢复只对后者生效，所以点“继续”只会原样重发同一份超长请求；如果此前的自动压力压缩已因连续 3 次失败被暂停，就会一直卡在这个 400 上。

## 插件做什么

- 监听 `agent/request-finish`：如果错误**尚未**被识别为 `CONTEXT_WINDOW_EXCEEDED`，但错误消息命中上下文超限措辞，就找到该 agent 的压缩服务并调用 `compactIfNeeded(agent, 'context-overflow', signal)`。
- 只有压缩确实改动了会话 surface（替换代次前进；旧版 surface 上则要求返回了压缩结果）才返回重试。每个 agent 有独立的重试预算，默认 1 次；成功的 `assistant/message` 或 agent 进入 idle 后清零。
- 监听 `compaction/summary-error`：如果摘要请求也因同样的未识别超限文案失败，就通过 `toolResultPruner` 裁剪超长工具结果，让摘要请求缩小后重试。
- 已识别的溢出、无关错误、取消、缺少服务、预算耗尽、压缩没有产生进展时，一律调用 `next()` 交还 DSH。若未来 DSH 自己识别了该文案，本插件自动变为空操作。
- 在 Web profile 中，压缩服务和工具结果裁剪服务位于各 agent preset 的隔离域；插件通过 `agentPresets.serviceFor(agent, name)` 取用，取不到时回退到 host 服务（兼容 TUI/headless profile）。
- 不保存数据、不新增会话事件类型、不自行调用模型；唯一的模型调用来自压缩后端正常的摘要请求。

## 依赖

- DSH `^0.4.0-rc.1`（针对 0.4.0-rc.1 开发和验证）。
- 提供 `ctx.compaction.compactIfNeeded` 的压缩后端，通常为 `@deepseek-ai/dsh-compaction-basic`。Web profile 会把它挂在 preset 内并隔离；插件会走 `agentPresets.serviceFor`。
- 可选：`@deepseek-ai/dsh-compaction-tool-result-pruner`，用于摘要请求失败的兜底裁剪；没有它时请求溢出恢复仍可用。

## 安装

1. 克隆或下载本仓库到本地目录：

   ```sh
   git clone https://github.com/wh-hd/dsh-context-overflow-guard.git
   ```
2. 打开 DSH 的 **Plugins** 页面，选择 **Add plugin**，指向本目录（包含 `package.json` 与 `cordis.patch.yml`）。
3. 确认新增的 **context-overflow-guard** 行已启用。启用 HMR 时 profile 会立即重组；否则重启 DSH。
4. 在长会话中正常发送下一条消息或重试失败的那一轮。若上游返回的是未识别的超限文案，插件会触发压缩并重试。

本插件同时是标准 DSH bundle，也可以通过包管理器指向本目录或已发布的同名包安装。

## 配置

bundle 会在 profile 范围插入：

```yaml
- id: context-overflow-guard
  name: dsh-context-overflow-guard
  config: {}
```

需要调整时，在 profile 的 `cordis.patch.yml`（或你的配置层）覆盖它：

```yaml
- id: context-overflow-guard
  name: dsh-context-overflow-guard
  config:
    maxRetries: 1
    summaryRecovery: true
    # patterns: []              # 替换内置匹配规则
    # extraPatterns:
    #   - '你的上游专用的超限文案正则'
```

| 选项 | 默认值 | 含义 |
|---|---|---|
| `maxRetries` | `1` | 单个 agent 连续可触发恢复的次数，范围 0–10。收到该会话的 `assistant/message` 或 agent 进入 idle 后清零。 |
| `patterns` | 内置规则 | 正则字符串数组（大小写不敏感），**替换**内置规则。传空数组即关闭匹配。 |
| `extraPatterns` | `[]` | 追加到生效规则列表末尾的额外正则。 |
| `summaryRecovery` | `true` | 摘要请求遇到未识别的超限文案时，是否裁剪超预算的工具结果让摘要重试。 |

内置规则覆盖已观测到的 `The input is longer than the model's context length`，以及“输入/提示词/请求/消息 比模型/最大/允许/支持的 上下文 长度/窗口/大小 更长/更大”的保守变体。规则刻意收窄到必须同时出现输入和上下文上限，避免误判普通 400。若上游使用不同措辞，请覆盖 `patterns`。

## 行为边界

- 原失败请求仍会记录为一次 `INVALID_REQUEST` 尝试；本插件负责发起重试，不篡改 DSH 持久化的错误分类。
- 压缩需要有安全、可压缩的历史；单条尚未被回答的超大请求/工具结果无法仅靠压缩旧历史修复。
- 模型配置的 `contextWindow` 仍需真实。本插件只修补“错误文案未被识别”的缺口，不修复容量配置错误或凭据问题。
- `compaction/summary-error` 的兜底只能裁剪超长工具结果；若裁剪后摘要请求仍放不下，插件交还 DSH，保留原始错误。
- 仅使用公开扩展点：`agent/request-finish`、`compaction/summary-error`、`session/event`、`agent/status`、`agentPresets.serviceFor`、`ctx.compaction`、`ctx.toolResultPruner`。不导入 DSH 内部模块，运行时零依赖。

## 验证

自动化检查，以及在真实 DSH 0.4.0-rc.1 宿主中通过 mock 上游触发该 400 文案、完成压缩并重试成功的端到端记录，见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

## 开发

```sh
node --test
node tools/check-package.mjs
npm run verify        # 以上两步
npm pack --dry-run    # 查看发布文件
```

需要 Node.js 22.13 或更高版本。测试使用假的 Cordis 上下文覆盖匹配、配置校验、重试预算、preset 隔离服务定位、取消、部分压缩失败和摘要裁剪。兼容与发布策略见 [MAINTENANCE.md](MAINTENANCE.md)。

## 上游反馈

该问题已反馈到 DeepSeek Harness：[discussion #16997](https://github.com/deepseek-ai/deepseek-harness/discussions/16997)。完整报告、最小修复方案与测试用例见 [docs/UPSTREAM_FEEDBACK.md](docs/UPSTREAM_FEEDBACK.md)。一旦 DSH 原生识别该文案，本插件即可移除；其兜底逻辑届时会自动保持静默。

## 安全

这是 Host 插件：安装后代码会在 DSH profile 的宿主进程中执行。请先审阅；它没有运行时依赖、没有自己的网络访问、不处理凭据，也不在 DSH 公开服务之外写文件。详见 [SECURITY.md](SECURITY.md)。

## 许可证

[MIT](LICENSE)
