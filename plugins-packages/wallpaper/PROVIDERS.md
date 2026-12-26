# 今日壁纸 · Provider 开发指南

`useful.wallpaper` 的壁纸来源全部通过 `ProviderRegistry` 注册，页面只依赖统一的 `WallpaperItem` 模型。新增来源不需要改渲染层，只要实现 `WallpaperProvider` 接口并调用 `registry.register(...)`。

## 1. `WallpaperItem` 标准模型

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 全局唯一；建议 `<providerId>-<原始 id>` |
| `title` | string | 是 | 展示标题；Bing 来源需去掉版权尾巴 |
| `thumbUrl` | string | 否 | 卡片/预览缩略图 URL；本地图片可用 data URL |
| `fullUrl` | string | 否 | 原图 URL；远程来源设置壁纸前经 `http.downloadToCache` 落缓存 |
| `width` / `height` | number | 否 | 原始像素尺寸；未知时省略 |
| `author` | string | 否 | 作者/上传者 |
| `copyright` | string | 否 | 版权署名 |
| `sourceUrl` | string | 否 | 详情页或来源页 |
| `providerId` | string | 是 | 来源 Provider 的 `id` |
| `source` | string | 否 | 展示用来源名（如 `Bing 每日`） |
| `localPath` | string | 否 | 本机已授权图片路径；有值时设置壁纸可直接使用，不再下载 |
| `colors` | string[] | 否 | 主色板（Wallhaven 返回 `colors`） |
| `resolution` | string | 否 | `"3840x2160"` 形式的原始分辨率文本 |

## 2. `WallpaperProvider` 接口

```ts
interface WallpaperProvider {
  id: string                    // 唯一 id：bing / wallhaven / local / 自定义
  name: string                  // 显示名
  description: string           // 来源说明
  fetchItems(options?: { query?: string }): Promise<WallpaperItem[]>
}
```

约定：

- 所有网络请求必须走 `window.usefulTool.http.request({ url, method?, headers? })`，禁止 `fetch` / `XMLHttpRequest`，否则绕过宿主 `allowedHosts` 白名单。
- 请求可能返回 `{ status, headers, body }` 或已解析对象；`body` 可能是 JSON 字符串。
- 失败时抛出 `Error`，由页面统一显示网络错误与重试入口。
- Provider 不直接读写 `storage.kv` 以外的持久化；配置读取由页面注入或从 `wallpaper.settings` 取值。

## 3. `ProviderRegistry` 注册 / 获取 / 启用规则

| 方法 | 说明 |
|---|---|
| `register(provider)` | 注册并默认启用；`id` 重复时后注册覆盖前者 |
| `get(id)` | 按 id 获取实例；不存在返回 `undefined` |
| `list()` | 返回全部已启用 Provider（保持注册顺序） |
| `enable(id, enabled)` | 启用/停用；停用后不出现在来源胶囊与筛选中 |
| `setActive(id)` | 设定当前来源；必须已注册，无需已启用（页面会校验） |
| `active()` | 返回当前来源；当前项被停用时回退到第一个已启用项 |

规则：

1. 页面初始化先注册内置的 `BingDailyProvider`、`WallhavenProvider`、`LocalFolderProvider`，再根据 `wallpaper.settings.provider` 恢复上次来源。
2. 来源胶囊、来源筛选与「换一张」均从 `registry.list()` / `registry.active()` 动态派生。
3. 新增来源只需注册；页面不需要新增 DOM 分支。自定义源当前仅保留协议与注册契约，不发起网络请求。

## 4. 内置 Provider 配置项

| Provider | 配置 | 默认值 |
|---|---|---|
| Bing 每日 | 市场 `mkt` | `zh-CN` |
| Wallhaven 精选 | API Key（可选）、分类 `categories`、最低分辨率 `atleast`、`purity=100`、`sorting=toplist` | 空 Key、`111`（General + Anime + People）、`1920x1080` |
| 本地画册 | 已授权目录列表（`wallpaper.folders`），可多个 | 空 |

- Bing：`https://cn.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=zh-CN`；原图 `https://cn.bing.com{urlbase}_UHD.jpg`，缩略图同路径 `_480x270.jpg`。
- Wallhaven：`https://wallhaven.cc/api/v1/search?purity=100&sorting=toplist&categories=111&atleast=1920x1080`；可选 `&apikey=...`。解析 `data[]` 的 `thumbs.large`、`path`、`resolution`、`colors`、`uploader.username`。
- 本地：`dialog.open({ directory: true })` 选择目录 → `fs.listAuthorizedImages(dir)` 枚举图片 → `fs.readAuthorizedImage(dir, file.name)` 读取预览 data URL；目录列表持久化在 `storage.kv` 的 `wallpaper.folders`。

## 5. 自定义 JSON Feed 协议

自定义源使用一个只读 JSON 文档，最小结构：

```json
{
  "items": [
    {
      "id": "my-001",
      "title": "山谷晨雾",
      "thumbUrl": "https://example.com/thumbs/001.jpg",
      "fullUrl": "https://example.com/full/001.jpg",
      "width": 3840,
      "height": 2160,
      "author": "摄影师甲",
      "copyright": "© 2026 Example",
      "sourceUrl": "https://example.com/wallpaper/001"
    }
  ]
}
```

字段说明：

- `items` 必填，数组，至少 1 项；其余字段与 `WallpaperItem` 同名同义。
- `id` / `title` / `thumbUrl` / `fullUrl` 为最小推荐集；`width` / `height` 用于比例和信息栏展示。
- 仅允许 `https://` 图片地址；Feed 所在域名必须加入 manifest `allowedHosts` 后经 `http.proxy` 拉取。
- 当前版本设置页只展示协议并提供本地 JSON 校验，不发起真实网络请求；正式适配器可按第 6 节注册。

## 6. 新增 Provider（页面内注册示例）

```js
class MyJsonFeedProvider extends WallpaperProvider {
  constructor() {
    super({
      id: 'my-feed',
      name: '我的图源',
      description: '团队自建 JSON Feed',
    })
  }

  async fetchItems() {
    const res = await window.usefulTool.http.request({
      url: 'https://wallpaper.example.com/feed.json',
      method: 'GET',
    })
    const feed = typeof res.body === 'string' ? JSON.parse(res.body) : res
    return (feed.items || []).map((entry) => ({
      ...entry,
      providerId: this.id,
      source: this.name,
      resolution: entry.width && entry.height ? `${entry.width}x${entry.height}` : '',
    }))
  }
}

registry.register(new MyJsonFeedProvider())
registry.setActive('my-feed')
await refreshGallery()
```

同时需要在 `manifest.json` 的 `allowedHosts` 增加 Feed 与图片域名，并确认 `http.proxy` 权限已声明。Provider 只负责数据，预览、收藏、历史、缓存下载与 `wallpaper.setDesktop` / `wallpaper.setLockscreen` 统一由页面处理。
