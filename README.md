# Loon

Loon 自用配置与插件，无时效性保证。

## 目录结构

```
Loon.lcf                  主配置
Loon.lpx                  自用插件合集（Abema 1080P / 京东注销会员 / Emby VIP）
Plugins/Huazhuhui.lpx     华住会：获取 Token + 每日自动签到
Plugins/Nodeseek.lpx      NodeSeek：获取 Token + 每日自动签到
Plugins/EcoHome.lpx       科沃斯 HOME 精简 1.0
Scripts/EcoHome/          科沃斯 HOME 插件脚本
Tasks/hzh.js              华住会签到脚本
```

## 订阅地址

插件可直接在 Loon 中通过以下地址订阅：

```
https://github.com/123456qewret/Loon/raw/main/Loon.lpx
https://raw.githubusercontent.com/123456qewret/Loon/refs/heads/main/Plugins/Huazhuhui.lpx
https://raw.githubusercontent.com/123456qewret/Loon/refs/heads/main/Plugins/Nodeseek.lpx
https://raw.githubusercontent.com/123456qewret/Loon/refs/heads/main/Plugins/EcoHome.lpx
```

## 说明

- 插件使用 Loon **3.5.1 (983)** 起支持的 Script V2 语法，低版本无法加载。
- `Loon.lcf` 中的节点、订阅、证书等信息已清空，需自行填写后使用。
- 华住会与 NodeSeek 插件均需先打开对应 App 的签到页面抓取 Token，获取成功后建议关闭插件参数中的「获取 Token」开关。

## 科沃斯 HOME 精简 1.0

适配 ECOVACS HOME 中国大陆版 3.17.2。五项功能默认开启，可在插件参数中单独关闭：隐藏商城 Tab、移除新人权益、移除服务页广告、隐藏服务指南推荐流、移除商城 Banner。服务指南可能保留空白占位。

1. 备份当前 Loon 配置，使用上方订阅地址添加并启用插件，确认五个开关均已加载，并启用 Loon 的脚本与 MitM。
2. 如果配置中已有对应的「科沃斯-」本地脚本规则，先暂时停用这些规则，避免与订阅插件重复生效。
3. 彻底退出并重新打开 ECOVACS HOME，检查精简效果。切换开关后可再次冷启动。
4. 如需回退，停用订阅插件，再恢复之前停用的本地规则。

## Sub-Store：随 Loon 节点订阅更新 DNS 和 Host Map

[`Scripts/loon-sub-sync.js`](Scripts/loon-sub-sync.js) 从机场原始配置提取节点 DNS 和 Host 映射，随**已经筛选、排序、重命名后的节点**一起下发。只需配置一次；机场更换 DNS 或别名时，刷新 Loon 订阅即可，不用编辑主配置。请使用支持 [Section 订阅格式](https://nsloon.app/docs/Node/subscription#section-格式) 的 Loon；单节点 `server-dns` 需要 3.5.2 (996) 或以上。Sub-Store 后端需支持 [`includeRaw`](https://github.com/sub-store-org/Sub-Store/releases/tag/2.42.4)，已用 2.44.35 验证。

1. 在 Sub-Store 编辑 **Loon 最终订阅的那一项**：单条就编辑单条，多机场合并就编辑组合。在操作列表添加 **修改响应（Response Transformer）→ 链接**，填入下面的脚本地址（文件发布到 `main` 后可用）：

   ```text
   https://raw.githubusercontent.com/123456qewret/Loon/main/Scripts/loon-sub-sync.js
   ```

2. 从 Sub-Store 复制这项订阅的 **Loon 下载或分享链接**。在 Loon「订阅节点」中填写这个链接，关闭资源解析器，订阅的手动 `server-dns` 留空。它的优先级高于脚本下发的 DNS。使用本机 Sub-Store 的主配置示例：

   ```ini
   [Remote Proxy]
   示例订阅 = https://sub.store/download/example?target=Loon,parser-enabled=false,enabled=true
   ```

   `example` 换成自己的订阅名；组合路径为 `/download/collection/组合名?target=Loon`。脚本 `.js` 地址是**给 Sub-Store 执行的**，下载链接才是**给 Loon 订阅的**。

3. 第一次验证时，打开实际下载链接看正文。下面这个单订阅示例中，节点仍连接原域名；别名和 DNS 由 Loon 负责解析。没有内容的段会省略，流量和到期时间沿用 Sub-Store 响应头。前端节点列表预览和 Gist 同步不会执行「修改响应」。

   ```ini
   [DNS]
   doh-server = https://resolver.example.com/dns-query

   [Host]
   node.example.com = origin.example.com

   [Proxy]
   示例 = Trojan,node.example.com,443,"sample"
   ```

**提取和合并规则**

- Mihomo/Clash 读取 `dns.nameserver` 和 `hosts`，保留公共与私有上游。不会把本地转发器、`nameserver-policy` 或 `fallback` 当成订阅默认 DNS。Surge/Loon 读取 `[Host]` 和 `[DNS]`（没有 `[DNS]` 时读取 `[General]` 的 DNS 字段），也支持整份 Base64 原文。DoU、DoH、DoQ 和 DoH3 分类输出，去除 `udp://` 包装、`#RULES` 等源客户端参数；回环地址及不支持的协议不下发。
- 单订阅使用 `[DNS]`；组合中各活跃来源的 DNS 相同时也只写一份，否则按来源写入节点 `server-dns="…"`。**已有节点级 DNS 优先**，无 DNS 的来源不借用别家的 DNS。
- 默认仅输出节点服务器、WireGuard Peer、XHTTP 下行地址以及 DNS 服务器实际需要的 Host 映射，递归保留别名链。命中的通配规则在 `related` 模式展开为具体域名；`all` 模式保留通配，`+.example.com` 展开为根域名和 `*.example.com`。多 IP 候选优先采用首个 IPv4，其余以注释列出。源 INI 显式设置的 `use-in-proxy` 保留，YAML 转换不额外添加。
- 两个来源给同一节点域名指定不同地址时，先列入组合的来源保留映射，另一侧内联到自己的目标，并保留 TLS 服务器名。若 DNS 引导域名本身冲突、内联后仍命中错误映射，或无法唯一确认节点归属，本次下载返回 `502` 和原因；此时请拆分来源或消除冲突。Loon 会将订阅 `[Host]` 合并进当前 Host Map，所以**不同下载链接之间**仍应避免同名映射冲突。
- 正常只需挂一次「修改响应」。组合模式会按 Sub-Store 缓存重新生成一次内部节点快照，用于核对来源；**若存在随机改名、按平台筛选或不宜重复执行的其他操作**，可在该组合所有节点处理操作的末尾再添加「脚本操作 → 链接」，使用同一脚本，让两个入口共享本次请求的快照。仅挂「脚本操作」时只写节点 `server-dns`，不会生成 `[Host]`。同一单订阅若填了多个 URL 且配置不同，请拆成单条后再组合。

**链接参数**（写在脚本 URL 的 `#` 后，多项用 `&`）：

| 参数 | 默认值 | 作用 |
| --- | --- | --- |
| `hostScope` | `related` | `all` 导出全部可转换的非拦截映射，包括源 INI 的 SSID 策略 |
| `fallbackFetch` | `true` | 原文只有节点时，每个活跃单 URL 来源最多用备用 UA 再取一次配置；`false` 关闭 |
| `ua` | `clash.meta` | 备用 UA；若来源已指定 Clash/Mihomo/Surge UA，则不再探测。值含特殊字符时用百分号编码 |
| `forceLoon` | `false` | 强制生成 Loon 输出。通常直接使用 `?target=Loon`；显式目标优先于 UA，其他客户端默认透传 |
| `notify` | `false` | `error` 仅在异常或缓存回退时通知；`true` 同时通知成功摘要 |
| `debug` | `false` | 默认只打印数量。`true` 会打印**未脱敏的 DNS 与 Host 规则**，这些地址可能含私有路径或令牌 |

例如：`…/loon-sub-sync.js#hostScope=related&fallbackFetch=false&notify=error`。成功提取后，脚本仅在后端本地缓存该来源的 DNS 和 Host 元数据；源配置暂不可用时使用上次记录，首次无缓存则保留可用节点。上游明确下发空 DNS/Host 配置时清除旧规则。原订阅自身下载失败且 Sub-Store 未生成节点时，应使用 Sub-Store 自带的下载缓存；脚本不会恢复已删除的节点。

## Sub-Store：生成带机场 DNS 和 hosts 的 Mihomo 配置

[`Scripts/substore-mihomo-dns.js`](Scripts/substore-mihomo-dns.js) 在你的基础 Mihomo YAML 上整合各机场的 DNS 策略、`hosts` 和 Fake-IP 排除项。节点、`proxy-providers`、策略组和规则取自基础模板，不从机场输入导入节点。已有的组合订阅仍可独立向 Gist 提供节点列表。

1. 在 Sub-Store「文件」中新建或编辑**普通远程文件**。在文件的链接框中**每行填写一个机场原始完整配置 URL**，关闭本地/远程内容合并。输入须包含 `dns.nameserver` 和节点或内联 provider；只有节点列表的链接不够。
2. 在该文件添加 **脚本操作 → 链接**，将原来内嵌的旧脚本替换为下面的地址：

   ```text
   https://raw.githubusercontent.com/123456qewret/Loon/main/Scripts/substore-mihomo-dns.js
   ```

3. 在这条脚本操作的 **展开参数** 中填写两行。直接填原值，前端会处理 URL 编码：

   | Key | Value 示例 | 含义 |
   | --- | --- | --- |
   | `name` | `来源A,来源B,来源C` | 按 URL 行序用英文逗号分隔，不加引号。逗号两侧可有空格；来源名不能留空或重复。原有 JSON 数组写法仍可用。 |
   | `file` | `config` | Sub-Store 中单独保存的本地或远程模板文件名；也可直接填 `https://example.com/base.yaml`。 |

   例如，新建名为 `config` 的「Mihomo 配置」，来源选本地，正文保存包含 `dns.nameserver` 的完整 YAML，不启用仅提取节点。上面挂脚本的普通远程文件另取名字。按文件名读取时使用模板的原始正文，不执行模板自己的脚本操作。

4. 预览这个**输出文件**，检查 `dns.nameserver-policy`、`hosts` 和模板原有的 `proxy-providers`。如果 Gist 需要完整配置，同步来源选这个**文件**；只同步节点列表的现有组合无需改动。脚本不再生成 Loon 复制片段或发送通知。

## 许可证

本仓库中由 123456qewret 原创或有权再许可的内容采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)。该许可证不向 Anthropic, PBC 及第 2 条所列的其他排除方授予任何权利。

第三方代码、插件和外部引用资源的权利归各自权利人所有，使用时请遵守各自的授权条款。

## 致谢

- 华住会脚本原作者 [@wf021325](https://github.com/wf021325)
- NodeSeek 脚本作者 [@Sliverkiss](https://github.com/Sliverkiss)
- Emby 脚本作者 [@Tartarus2014](https://github.com/Tartarus2014)
