# Responder 出题工作台（Responder Studio）

面向跨平台同学（Windows / macOS / Linux 浏览器即开即用）的 **Responder 在线出题与多媒体协作工作台**。零数据库依赖、单 Docker 容器一键部署，严格对齐 Responder 主程序 `schema_version: 1` `.zip` 题库包契约。

## 核心特性

- **隐私与防泄题**：题目与图片/音频默认仅保存在浏览器本地 **IndexedDB**（`questions` 主键为 `uid`，`media` 主键为 `<sha256>.<ext>` 跨题自动去重），绝不上传到公共服务端数据库；仅在主动点击 AI 功能时将当前文本指令发给代理接口。
- **免注册轻量协作**：无需重型账号体系；昵称可以稍后在设置填写（存 `localStorage`，自动写入 `author` / `updated_by` / `exporter`）。支持可选环境变量 `SITE_ACCESS_CODE` 保护公网 AI 额度（或配合 `SITE_LOCK_UI=true` 锁定整个站点）。
- **100% 兼容 Responder（`schema_version: 1`）**：
  - 导出根目录 `manifest.json` + 可选 `media/<sha256>.<ext>`；
  - **不导出运行期 `used` 字段**；`.jpeg` 自动归一化为 `.jpg`；
  - 严格校验文件魔数（拒绝 SVG / HTML / XML 与伪造后缀）；
  - 图片与 MP3/OGG/M4A 使用 `STORE`（0 压缩），`manifest.json` 与 WAV 使用 `DEFLATE`；
  - 流式 Central Directory 导入（上限 1 GB），严格拦截路径穿越（zip slip）、符号链接、重复条目与 SHA-256 / CRC-32 不匹配；非媒体条目保留 100:1 压缩比防护，对 `media/*` 不误杀静音 WAV；
  - 内置纯 JS 分块 SHA-256 回退，非 HTTPS 局域网环境同样可用。
- **多媒体与 16:9 舞台预览**：
  - 题干及选择题 A/B/C/D 槽位均支持拖拽上传与 **`Ctrl+V` 直接粘贴剪贴板截图**；
  - 大图（>2 MB 或宽/高 >1920px）弹出可选一键缩放转 WebP/JPEG 压缩提示，默认保留原图；
  - 音频内联 `<audio>` 试听、可视化/数字设置 `audio_start` 与 `audio_end` 并支持「试听片段」；
  - 实时 `16:9` 大屏预览（兼顾 `1366×768` 与 `1920×1080`）：选择题仅在任一选项含图时自动切换 **2×2 网格**，信息题始终保持垂直 4 条线索单列；点击图片灯箱放大；**不展示 `notes`**。
- **未配置 AI 仍完全可用**：支持纯前端完整出题、导入旧版 `.txt`、重新打开 `.zip`（保留 `uid` 并提供四选一冲突处理）、导出前预校验与 3-gram Jaccard 查重。
- **自定义 OpenAI-Compatible AI 辅助（不能从零出题）**：
  - 从「题库 → 导入题目」上传 ZIP／旧版 TXT 或粘贴文本。可识别的标准文本在本机解析；乱格式可用 AI 定位原文，缺项不会自动补写；
  - 单题可在编辑区审阅和标难度，批量操作从题库勾选进入；审阅会同时给出可选的题干措辞建议，先看差异，再确认替换；
  - 补干扰项仅用于已有题干和正确选项的选择题，需先确认正确答案。AI 只建议填空白且无配图的错误选项，不覆盖已有内容，建议须手动勾选采纳；信息题也可从出题人明确提供的事实原文提取建议，只填空线索，不编造内容。
  - 先核对原文和缺项，完整题经确认并本地查重后才保存为草稿；审阅不会自动改题，难度仅经人工采纳才写入。评估标准与文本参考题保存在本机，下次默认沿用，可手动清空。题包仍为 `schema_version: 1`；
  - 支持管理员服务端代理配置，以及可选 `ALLOW_CLIENT_AI_CONFIG=true` 允许同学在浏览器设置里填写自己的 OpenAI-Compatible `endpoint` / `model` / `api_key`（BYOK）；
  - 严格 SSRF 防护（DNS 解析后绑定目标 IP、禁 30x 重定向、默认仅 `https://`、拦截内网/回环/云元数据地址）与日志/报错密钥脱敏。

---


- **公式显示**：题库与舞台预览支持 LaTeX 定界语法（如 `$x^2$`、`$$\sqrt{2}$$`）；编辑及题包仍保存原文。
- **自定义站标（选填）**：把站标放到 `public/` 下，例如 `public/branding/logo.webp`，构建时设置 `VITE_RESPONDER_LOGO=/branding/logo.webp`。只接受本站图片路径，不配置时保留 Responder 默认站标。
## 快速开始（本地开发）

环境要求：Node.js ≥ 22。

```bash
npm install

# 前端开发服务器（默认 http://localhost:5173，自动代理 /api 与 /healthz 到 :8080）
npm run dev

# 另开终端启动后端代理（可选，默认关闭 AI）
cp .env.example .env
npm run dev:server
```

常用命令：

```bash
npm run lint           # ESLint 检查
npm run typecheck      # 前后端 TypeScript 严格检查
npm test               # Vitest 单元与集成测试
npm run build          # 构建 dist/web + dist/server
npm run build:offline  # 构建纯前端离线单文件包 -> dist/offline/index.html
npm run sample-zip     # 生成含图片(PNG/JPG)与音频(WAV/MP3)的合规测试包 -> samples/sample-responder-bank.zip
```

---

## Docker 一键部署（推荐）

```bash
cp .env.example .env
# 按需编辑 .env（例如配置 SITE_ACCESS_CODE / AI_ENABLED / ALLOW_CLIENT_AI_CONFIG 等）

docker compose up -d --build
```

验证部署：

```bash
# 1. 检查健康状态
curl -i http://127.0.0.1:8080/healthz
# 预期返回 200 OK：{"status":"ok","aiEnabled":false} 且响应头含 X-Robots-Tag: noindex, nofollow

# 2. 检查反爬虫 robots.txt
curl http://127.0.0.1:8080/robots.txt

# 3. 浏览器打开 http://你的服务器IP:8080
#    填写可选昵称 -> 新建题目 -> 粘贴截图(Ctrl+V) -> 查看右侧 16:9 预览 -> 导出 .zip
```

---

## 反向代理 HTTPS 示例

### Caddy（最简自动 HTTPS）

```caddyfile
quiz.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

### Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name quiz.example.com;

    ssl_certificate     /etc/letsencrypt/live/quiz.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/quiz.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 90s;
    }
}
```

> 在反向代理后方部署时，请将 `.env` 中的 `TRUST_PROXY=true`，以便按真实客户端 IP 限流。

---

## 接入自定义 OpenAI-Compatible AI 示例

### 方式一：管理员统一托管（所有同学免填 Key）

在 `.env` 中配置（**切勿提交真实 Key 到 Git**）：

#### DeepSeek
```env
AI_ENABLED=true
AI_BASE_URL=https://api.deepseek.com/v1
AI_MODEL=deepseek-chat
AI_API_KEY=你的密钥
SITE_ACCESS_CODE=团队共享口令
```

#### OpenAI / 兼容网关（OneAPI / NewAPI / OpenRouter / 通义千问等）
```env
AI_ENABLED=true
AI_BASE_URL=https://api.openai.com/v1
AI_MODEL=gpt-4o-mini
AI_API_KEY=你的密钥
```

#### 本地 Ollama（同机或 Docker 内网）
```env
AI_ENABLED=true
AI_BASE_URL=http://127.0.0.1:11434/v1
AI_MODEL=qwen2.5:14b
AI_API_KEY=
ALLOW_INSECURE_HTTP=true
ALLOW_ADMIN_PRIVATE_URL=true
```

### 方式二：允许同学自带 Key（BYOK 自定义 AI）

```env
ALLOW_CLIENT_AI_CONFIG=true
```

开启后，同学可在网页右上角「设置」中填入自己的 `Base URL`（或完整 `/chat/completions` 地址）、`Model` 和 `API Key`。密钥仅存浏览器本地 `localStorage`，服务端转发时**不落盘、不写日志**，且始终拦截内网/回环/云元数据地址（`127.0.0.0/8`、`10.0.0.0/8`、`169.254.169.254`、`172.16.0.0/12`、`192.168.0.0/16`、`::1`、`fc00::/7`）。

> 使用 `npm run build:offline` 离线单文件模式时没有服务端代理，浏览器将直接请求你在设置中填入的自定义 AI 接口（需目标接口允许 CORS）。

---

## 与 Responder 汇总端协作流程

1. 每位出题同学在浏览器打开工作台，填写自己的昵称（如 `Alice`）。
2. 新建/编辑题目或拖入旧版 `.txt` 题库，贴图或上传音频并核对 `16:9` 预览。
3. 点击右上角「导出 .zip」，查看预校验摘要（草稿数、空答案、缺媒体、疑似重复）。
4. 将导出的 `.zip` 交给汇总同学导入 Responder 主程序。
5. 若需修订已有题库包，拖入原 `.zip` 重新打开：**务必保留原 `uid`**，便于 Responder 汇总端准确识别修订冲突；复制题目时工作台会自动生成新 `uid`。

---

## 旧版 `.txt` 格式说明

按空行分隔题目块，首行为 `<难度 1-3> <题型 0|1|2>`：

```text
2 0
以下哪项是测量电压的常用仪器？
万用表
卡尺
温度计
天平
A

1 1
水的化学式是什么？
H2O

3 2
请根据线索猜出该科学家
他提出了万有引力定律
著有《自然哲学的数学原理》
与莱布尼茨各自创立了微积分
传说中被苹果砸中头
牛顿
```

---

## 开源协议

MIT License，详见 [LICENSE](./LICENSE)。
