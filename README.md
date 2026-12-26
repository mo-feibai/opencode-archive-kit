# opencode-archive-kit

OpenCode Desktop（Rune / GUI 插件，契约 1.22）的会话归档插件，补全新导航缺失的「归档」能力：

- 侧边栏会话**右键菜单**新增「归档」（写入服务端 `session.time.archived`）
- 「归档会话」**面板**：列出本机服务端已归档会话，可「恢复并打开」或「删除」
- 设置页「归档清理」：**自动删除**归档超过 N 天的会话（默认关闭、默认 30 天、仅本机服务端）

> 说明：新导航自带的「隐藏（Hide）」只是本机偏好（到点或回复后自动回来），不是归档；本插件操作的是服务端归档字段，多客户端可见、不会自动回来。

## 安装

把本仓库目录放到 OpenCode 的插件目录下（文件夹名任意，例如 `archive-kit`）：

```text
~/.config/opencode/plugins/archive-kit/
├── plugin.toml
└── init.js
```

Windows 下即 `C:\Users\<你>\.config\opencode\plugins\archive-kit\`。

也可以在 `opencode.json(c)` 的 `plugins` 里写该目录的路径来加载。

- 首次加载时桌面端会弹出信任确认，插件申请 `server-write` 能力（用于调用 `PATCH/DELETE /api/session/{id}`）。
- 新增本地文件夹插件后若菜单里没出现，重载插件或重启桌面端（插件文件被修改后桌面端会按内容哈希重新校验信任）。

## 使用

| 入口 | 位置 | 说明 |
| --- | --- | --- |
| 右键「归档」 | 侧边栏会话行右键菜单（插件项在「导出」之后） | 归档到该会话所属的服务端；归档后该会话从侧边栏消失 |
| 「归档会话」面板 | 新建标签页 / `+` 菜单，或命令面板搜「归档会话」 | 仅列本机服务端归档会话，显示归档时间；「恢复」= 取消归档并打开标签，「删除」= 永久删除（级联子会话，有二次确认） |
| 「归档清理」设置 | 设置 → 插件 → Archive Kit | 自动删除开关（默认关）、保留天数（7/14/30/60/90，默认 30）、统计预览、立即清理、上次清理时间 |

想找回归档的会话，也可以用内置命令面板命令 **Show archived sessions**（`sessions.archived`）。

## 自动清理规则

- 仅处理**本机**服务端：`GET /api/session?parentID=null&archived=true` → 按 `time.archived` 计算
- 只删除 `time.archived` 早于 `now - N 天` 的根会话；`DELETE /api/session/{id}` 会级联删除其子会话
- 跳过当前路由会话、已打开标签里的会话、已知处于 busy 的会话
- 桌面端启动 15 秒后检查一次，之后每小时一次；多个窗口通过 `lastSweepAt` 去重（50 分钟内不重复扫）
- 插件只在桌面应用运行时工作，不是后台服务；应用没开期间不会清理，下次启动后补跑
- 删除不可恢复；开启前请先在设置页看「将删除 N 个」的统计

## 文件

- `plugin.toml` — 插件清单（id `archive-kit`、contract 1.22、`capabilities = ["server-write"]`、store 列表）
- `init.js` — 全部逻辑（菜单项、命令、面板、设置页、清理循环）

## 兼容

- OpenCode Desktop（Rune）GUI 插件契约 1.22 及以上（用到 `session.row` 菜单项、`AddPanel`、`AddSettingsPage`、`Server.RequestAsync`、`Store.Value`、`task.spawn/wait`）
- 仅本地文件夹插件形态，无需构建

## License

MIT
