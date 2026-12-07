# 随包素材：来源与授权

`assets/` 与 `defaults/` 里的示例素材**不适用 MIT**（代码 MIT，素材单独授权）。它们的作用是装完就有东西可看，全部可以替换或删掉。

## 图片

| 位置 | 内容 | 来源 |
|---|---|---|
| `defaults/avatars/av-firefly.jpg` | 流萤头像 | 项目维护者提供的 AI 生成图 |
| `defaults/avatars/av-xinger.jpg` | 星儿头像 | 同上 |
| `defaults/avatars/av-luoyue.jpg` | 落月头像 | 同上（成人向角色） |
| `defaults/avatars/av-world-shian.jpg` | 默认世界图 | 同上 |
| `defaults/stickers/per_firefly/` | 流萤表情包 17 张 | 项目维护者提供 |
| `defaults/stickers/per_8abe53ffe4/` | 星儿表情包 6 张 | 项目维护者提供 |
| `defaults/stickers/per_e243770617/` | 落月表情包 16 张 | 项目维护者提供（成人向构图） |
| `assets/wallpaper.jpg` | 默认壁纸 | 项目维护者提供的 AI 生成图 |

⚠️ 落月相关的头像与表情包为成人向构图，只随本插件示例分发；见 README「成人内容声明（18+）」。不要单独当作素材包再售卖。

## 音乐（5 首）

| 文件 | 作者 | 来源 |
|---|---|---|
| `atlasaudio-film-score-636095.mp3` | atlasaudio | Pixabay |
| `atlasaudio-nature-636511.mp3` | atlasaudio | Pixabay |
| `atlasaudio-trailer-636760.mp3` | atlasaudio | Pixabay |
| `mickeyscat-moment-of-peace-background-music-no-copyright-554494.mp3` | mickeyscat | Pixabay |
| `purrplecat-long-day-518602.mp3` | purrplecat | Pixabay |

维护者声明：取自「非商业免费使用」的素材区块，用于本开源项目。

⚠️ **许可边界**：这些音乐**仅限非商业用途**。Pixabay 内容许可允许免费使用，但明确不允许「把未修改的原始文件当作独立商品再分发」；本项目的音乐来源区块按非商用授权取用。因此：

- 本项目的**代码**可以商用（MIT）。
- 本项目的**音乐素材**不可以商用；下游若做商业产品，请先替换掉 `assets/` 里的音频。
- 素材再分发时保留本文件的署名与来源。

## 视频（5 个）

| 文件 | 说明 |
|---|---|
| `bg-01.mp4` | AI 生成，默认背景视频 |
| `bg-02.mp4` | AI 生成，世界背景视频 |
| `loop-01.mp4` | AI 生成，hevc 720p 循环 |
| `loop-02.mp4` | AI 生成，hevc 720p 循环 |
| `loop-03.mp4` | AI 生成，hevc 720p 循环 |

来源：维护者的 AI 生成循环动画。文件里保留了 `AIGC` 元数据（`ContentProducer` / `ProduceID` 等），这是《人工智能生成合成内容标识办法》要求保留的生成合成内容标识，**再分发时标识必须跟着文件一起走**。

## 默认内容（3 个人设 + 1 个默认世界）

| 位置 | 内容 | 来源 |
|---|---|---|
| `defaults/personas/*.json` | 3 个默认人设（流萤、星儿、落月） | 项目维护者提供，作为插件示例内容 |
| `defaults/avatars/*` | 默认头像 | 同上 |
| `defaults/stickers/<角色>/` | 默认表情图与标签索引 | 同上 |
| `defaults/worlds/w_mxa13o2hx8pj/` | 默认世界「汐岸·梦想之地」（含剧透，可删改） | 同上 |

这些内容随插件首发，但不含会话、记忆、API Key 或本机配置；第一次启动铺进数据目录后可以自由编辑/删除，删了不会复活。仅作为本插件的示例内容分发，不要单独当作素材包再售卖。

## 一句话

代码 MIT，素材各有其主；音乐非商用；落月为成人向内容。
