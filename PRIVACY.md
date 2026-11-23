# 隐私政策 / Privacy Policy

Smart Home Tab（下称"本扩展"，原 Chrome Home Plugin）

最后更新：2026-11-04

## 你的数据存在哪里

本扩展不使用任何作者自建的服务器，也不会把用户数据上传到作者。

- 扩展配置、网址卡片、搜索历史、主题与语言设置：保存在浏览器本地存储（`chrome.storage.local`）中，仅存在于你自己的电脑上。
- 配置同步凭据（可选功能）：代码片段 Token 或 WebDAV 应用密码，保存在浏览器本地存储中，**不会写入远端配置文件**；只有你主动填写并开启同步时，才会请求你指定的同步服务地址来读写你自己的配置文件。
- 搜索历史默认不参与同步。关闭后不会上传新的本机历史；「清除远端搜索历史」会清理当前同步源的配置文件和插件备份。该操作不删除本机历史或服务商保留的历史修订。

## 会发起的网络请求

搜索框与历史记录复用 Chrome Search API。Chrome 会将关键词发送给你在浏览器设置中选择的默认搜索引擎。下表列出扩展直接发起的请求。

| 目的 | 目标域名 | 发送内容 |
| --- | --- | --- |
| 城市天气与预报 | bot.znzme.com | 你在天气卡片中填写的城市名 |
| 热搜榜单 | bot.znzme.com | 你选择的榜单来源名称 |
| 股票行情 | qt.gtimg.cn | 你在自选股卡片中填写的股票代码 |
| 黄金白银报价 | api.gold-api.com | 无用户数据 |
| 美元兑人民币汇率 | open.er-api.com | 无用户数据 |
| 配置同步（可选，代码片段） | gitee.com / api.github.com / gist.githubusercontent.com | 你自己的配置文件内容（不含 token） |
| 配置同步（可选，WebDAV） | 你自己填写的 WebDAV 域名 | 你自己的配置文件内容（不含密码） |
| 网址卡片图标 | 卡片对应站点、favicon.im、Chrome favicon API | 卡片网址 |

## 不收集什么

- 不做用户行为分析、不做埋点，没有第三方统计 SDK
- 不含广告、不投放广告、不读取或修改你的登录状态
- 不读取你浏览的网页内容，不向网页注入脚本
- 不收集设备的精确位置（天气城市由你手动填写）

## 权限说明

- `storage`：保存上述配置与历史
- `favicon`：在网址卡片上显示站点图标
- `search`：使用 Chrome 当前默认搜索引擎打开用户发起的搜索。
- 各站点主机权限：仅用于上表列出的内容请求
- 可选主机权限（GitHub 代码片段、WebDAV 域名）：只在你于设置中点击推送/拉取/测试时按需申请，拒绝授权不影响其它功能；`chrome.storage.sync` 同步源不需要任何额外权限

## 删除数据

卸载扩展即可删除全部本地数据；也可以在新标签页的设置面板中清空搜索历史或删除卡片。

## 联系方式

如对隐私有疑问，请通过 Chrome 应用商店页面上显示的开发者邮箱联系。

---

# Privacy Policy (English)

Smart Home Tab stores all configuration, cards and search history in your browser's local storage (`chrome.storage.local`). The developer operates no servers and does not collect, transmit or sell your data.

Search queries are sent through the Chrome Search API to the default search engine selected in Chrome. Optional sync uses the sync destination you configure. The extension also fetches the information and icons listed above to display on the new tab page.

No analytics, no ads, no tracking, no web page content access. Uninstalling the extension removes all locally stored data.
