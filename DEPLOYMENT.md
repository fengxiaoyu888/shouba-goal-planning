# 瘦吧 KA 目标规划系统 · 部署指南

> **版本**：v1.0  
> **更新日期**：2026-09-22  
> **适用对象**：运维 / 技术对接同事

---

## 一、项目简介

瘦吧 KA 目标规划系统是一个面向董事服务商的一站式工作台，集成：

- **目标规划计算器**（积分、补贴、级别评定）
- **团队架构管理**（Excel 导入 / 团队树）
- **AI 智能顾问**（智谱 GLM 流式对话）
- **多用户后台管理**（账号、登录、数据隔离）
- **Excel 导入导出**（团队架构、目标规划报表）

### 核心页面

| 页面 | 路径 | 用途 |
|------|------|------|
| 登录页 | `/login.html` | 账号密码登录 |
| 目标规划主界面 | `/index.html` | 积分计算 + 团队架构 + AI 对话 |
| 后台管理 | `/admin.html` | 用户管理、目标总览、统计 |

---

## 二、技术栈

| 层 | 技术 |
|----|------|
| 前端 | 原生 HTML + CSS + JavaScript（零框架） |
| 后端 | Node.js（≥ 18，原生 `http` 模块，无 Express） |
| 持久化 | jsonbin.io（云端） + 本地 JSON 兜底 |
| 部署平台 | Render（推荐）/ 任意 Node.js 主机 |
| 外部服务 | 智谱 GLM-4-Flash（AI 对话） |

**特点**：零数据库、零构建步骤，单文件即可启动。

---

## 四、本地部署

### 4.1 前置条件

- Node.js ≥ 18（推荐 22 LTS）
- Git
- 现代浏览器（Chrome / Edge / Safari）

### 4.2 启动步骤

```bash
# 1. 进入项目目录
cd 目标规划

# 2. 安装依赖（仅 playwright，按需）
npm install

# 3. 启动服务器
node assets/server.js

# 4. 浏览器访问
# http://localhost:5000
```

启动成功后会看到：

```
✅ 本地服务器已启动：http://localhost:5000
按 Ctrl+C 停止服务器
```

### 4.3 端口冲突处理

默认端口 `5000`，被占用时临时改端口：

```bash
# macOS / Linux
PORT=8080 node assets/server.js

# Windows PowerShell
$env:PORT=8080; node assets/server.js

# Windows CMD
set PORT=8080 && node assets/server.js
```

### 4.4 后台启动（Linux / macOS）

```bash
# 使用 nohup 后台运行，输出到 server.log
nohup node assets/server.js > server.log 2>&1 &
```

脚本方式（项目已自带）：

```bash
./start-server.sh   # 前台启动
./monitor-server.sh # 后台启动 + 监控
./watch-server.sh   # 文件变化自动重启
```

### 4.5 一键脚本说明

| 脚本 | 用途 |
|------|------|
| `start-server.sh` | 前台启动 Node 服务器 |
| `monitor-server.sh` | 后台启动 + PID 文件 + 日志 |
| `watch-server.sh` | 监听文件变化自动重启（开发用） |

---

## 五、云端部署（Render 推荐）

> Render 免费套餐完全够用，支持 HTTPS、自动部署、零配置启动。

### 5.1 一次性准备（约 5 分钟）

#### 步骤 ①：推送到 GitHub

```bash
# 在 GitHub 创建新仓库 shouba-goal-planning（Public 或 Private 都行）

# 关联远程仓库
git remote add origin https://github.com/你的用户名/shouba-goal-planning.git

# 推送代码
git branch -M main
git push -u origin main
```

#### 步骤 ②：注册 Render

1. 打开 [https://dashboard.render.com](https://dashboard.render.com)
2. 点 **Sign in with GitHub**
3. 授权 Render 访问你的 GitHub 仓库

#### 步骤 ③：创建 Web Service

1. 右上角 **New +** → **Web Service**
2. 选择 `你的用户名/shouba-goal-planning` 仓库 → **Connect**
3. Render 会自动读取 `render.yaml`，所有配置已就绪
4. 点 **Create Web Service**

#### 步骤 ④：等待完成

- 构建时间：2~3 分钟
- 部署成功后获得域名：`https://shouba-goal-planning.onrender.com`
- 任何 `git push` 会触发自动重新部署

### 5.2 配置文件 `render.yaml`

```yaml
services:
  - type: web
    name: shouba-goal-planning
    env: node
    buildCommand: npm install
    startCommand: npm start
    plan: free
    autoDeploy: true
    envVars:
      - key: NODE_ENV
        value: production
      - key: JSONBIN_API_KEY
        value: <你的 jsonbin.io Master Key>
      - key: JSONBIN_BIN_ID
        value: <你的 Bin ID>
```

---

## 六、数据持久化（jsonbin.io）

### 6.1 为什么需要它？

**Render 免费套餐的文件系统是临时的**：

- 服务休眠 / 唤醒之间，`users.json` 会恢复为原始 Git 仓库版本
- 后台新增的用户数据会丢失
- 其他电脑登录时找不到这些账号

**解决**：把用户数据存到外部云存储 `jsonbin.io`（免费 10K 条记录 / 10K 请求/月）。

### 6.2 配置 jsonbin.io（一次，5 分钟）

#### 步骤 ①：注册并获取 Master Key

1. 打开 [https://jsonbin.io](https://jsonbin.io)
2. 用 GitHub 账号登录
3. 右上角头像 → **API Keys** → 复制 **Master Key**

#### 步骤 ②：创建 Bin 存放用户列表

在终端执行（替换 `你的_MASTER_KEY` 和 `本地users.json路径`）：

```bash
curl -X POST https://api.jsonbin.io/v3/b \
  -H "X-Master-Key: 你的_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d @assets/users.json
```

返回示例：

```json
{
  "metadata": {
    "id": "65a8b1c2d3e4f5g6h7i8j9k0",
    "createdAt": "2026-09-22T..."
  }
}
```

记录 `metadata.id`，这就是 `JSONBIN_BIN_ID`。

#### 步骤 ③：把凭证填入 Render

1. 进入 Render 控制台 → 选中 `shouba-goal-planning`
2. 左侧菜单 **Environment**
3. 添加两个环境变量：

| 变量名 | 值 |
|--------|----|
| `JSONBIN_API_KEY` | Master Key |
| `JSONBIN_BIN_ID` | Bin ID |

4. 保存后 Render 会自动重新部署

### 6.3 验证持久化是否生效

部署完成后：

1. 打开 `https://你的域名/admin.html`，管理员登录
2. 新增一个测试账号
3. 等待 5 秒
4. 打开 `https://你的域名/login.html`，用新账号登录
5. **关掉浏览器、换台电脑、换个浏览器**，再次登录 → 应该能登录成功

如果可以，新加的账号已经持久化到 jsonbin.io。

### 6.4 升级用户列表（手动）

如需批量更新用户列表：

```bash
curl -X PUT https://api.jsonbin.io/v3/b/<BIN_ID> \
  -H "X-Master-Key: <MASTER_KEY>" \
  -H "Content-Type: application/json" \
  -d @assets/users.json
```

---

## 七、环境变量汇总

| 变量名 | 必填 | 默认值 | 说明 |
|--------|------|--------|------|
| `PORT` | 否 | `5000` | HTTP 监听端口（Render 自动注入） |
| `NODE_ENV` | 否 | `development` | 设置为 `production` 关闭调试日志 |
| `JSONBIN_API_KEY` | **是** | 空 | jsonbin.io Master Key，缺失则本地兜底 |
| `JSONBIN_BIN_ID` | **是** | 空 | jsonbin.io Bin ID，缺失则本地兜底 |

**降级策略**：jsonbin.io 不可用时自动读写 `assets/users.json`（云端临时文件，重启会丢）。

---

## 八、API 接口说明

所有 API 在 `/api/*` 路径下，CORS 允许跨域。

### 8.1 用户数据

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET`  | `/api/users` | 读取完整用户列表（JSON 数组） |
| `POST` | `/api/users` | 覆盖写入整个用户列表（管理员后台调用） |

### 8.2 AI 对话代理

| 方法 | 路径 | 说明 |
|------|------|------|
| `POST` | `/api/chat` | 代理到智谱 GLM，流式返回（SSE） |

请求体：

```json
{
  "message": "用户问题",
  "history": [
    {"role": "user", "content": "..."},
    {"role": "assistant", "content": "..."}
  ]
}
```

### 8.3 Excel 导出（绕过浏览器拦截）

| 方法 | 路径 | 说明 |
|------|------|------|
| `POST` | `/api/export-xlsx` | 提交 base64 文件，返回下载 ID |
| `GET`  | `/api/export-xlsx?id=xxx` | 通过 ID 下载文件（5 分钟内有效） |

设计原因：iframe 沙箱会拦截 `a.download`，改为服务端中转。

---

## 九、用户管理

### 9.1 默认账号

| 用户名 | 密码 | 角色 |
|--------|------|------|
| `admin` | `123456` | 超级管理员 |
| `xiaoyu` | `123456` | 管理员 |

**首次登录后请立即修改默认密码**。

### 9.2 添加 / 修改用户

只有 `role=admin` 角色才能进入 `admin.html`：

1. 用管理员账号登录 → 自动跳转到 `/admin.html`
2. 左侧菜单 **用户管理**
3. 右上角 **+ 新增用户** 或编辑现有用户
4. 修改完成后**立即同步到 jsonbin.io**，其他人刷新即可看到

### 9.3 数据隔离

- 每个用户的本地历史记录存在 `localStorage.shouba_team_history_<用户名>`
- 团队架构数据按用户名隔离保存
- 退出登录或换浏览器时数据互不干扰

---

## 十、目录结构

```
目标规划/
├── index.html              # 目标规划主界面（最核心）
├── login.html              # 登录页
├── admin.html              # 后台管理
├── edit.html               # 编辑页（备用）
├── package.json            # Node 项目配置
├── package-lock.json
├── render.yaml             # Render 部署配置
│
├── assets/
│   ├── server.js           # Node HTTP 服务（含 AI 代理、用户 API、Excel 导出）
│   ├── users.json          # 用户列表（本地兜底）
│   ├── ai-avatar.png       # AI 头像
│   └── 瘦吧目标规划.html   # 备用单文件版
│
├── dist/                   # 同步分发副本
│   ├── index.html
│   ├── login.html
│   └── admin.html
│
├── styles/
│   └── main.css            # 全局样式
│
├── start-server.sh         # 启动脚本
├── monitor-server.sh       # 后台启动 + 监控
├── watch-server.sh         # 开发热重启
│
├── node_modules/
└── .git/                   # 版本控制
```

---

## 十一、常见问题排查

### Q1：登录后显示「账号或密码错误」

**原因**：jsonbin.io 配置未生效，服务器回退到了本地 `users.json`，里面只有初始化名单。

**解决**：

1. 确认 Render 控制台的 `JSONBIN_API_KEY` 和 `JSONBIN_BIN_ID` 已正确填写
2. 重启服务（Render → Manual Deploy → Clear build cache & deploy）
3. 浏览器打开 `https://你的域名/api/users`，看返回的 JSON 是否包含最新账号

### Q2：新增的用户其他电脑看不到

**原因**：通常是 jsonbin.io 凭证未配置，或服务端写文件失败。

**排查**：

```bash
# 在 Render 控制台 Shell 手动测试
curl -X GET https://api.jsonbin.io/v3/b/$JSONBIN_BIN_ID/latest \
  -H "X-Master-Key: $JSONBIN_API_KEY"
```

如果返回 401/403 → 凭证错误；如果返回数据但没新增用户 → 前端未触发保存。

### Q3：AI 对话按钮没反应

**原因**：智谱 API Key 失效或配额用尽。

**排查**：检查 `assets/server.js` 第 35 行的 `ZHIPU_API_KEY`，到 [open.bigmodel.cn](https://open.bigmodel.cn) 控制台查看余额。

### Q4：Excel 导出失败

**原因**：前端 `fetch('/api/export-xlsx')` 返回 500。

**排查**：

1. 浏览器 F12 → Network → 找到 `/api/export-xlsx?id=xxx` 的请求
2. 看响应状态码和返回内容
3. 如果 404 → 5 分钟过期，重新导出；如果 500 → 看 Render 日志

### Q5：本地浏览器打开 `file://` 路径出错

**原因**：浏览器对 `file://` 协议有限制，`fetch('/api/users')` 会失败。

**解决**：必须通过 HTTP 访问。**不要**双击 HTML 文件打开。

### Q6：云端 Render 服务经常休眠

**原因**：免费套餐 15 分钟无请求会自动休眠，下次唤醒需要 30~60 秒。

**优化**：

- 用 UptimeRobot（[https://uptimerobot.com](https://uptimerobot.com)）免费监控，每 5 分钟 ping 一次保持唤醒

---

## 十二、运维 SOP

### 12.1 发布新版本

```bash
git add -A
git commit -m "feat: 新功能描述"
git push origin main
# Render 会在 30 秒内自动开始部署
```

部署完成后到 Render 控制台 → **Logs** 看启动日志确认成功。

### 12.2 回滚版本

Render 控制台 → **Manual Deploy** → 选择历史 commit → Deploy。

### 12.3 修改环境变量

Render 控制台 → **Environment** → 修改 → 保存 → 自动重新部署。

### 12.4 查看日志

Render 控制台 → **Logs** → 实时查看 stdout/stderr。

### 12.5 数据备份

每周执行一次：

```bash
# 备份 jsonbin.io 用户数据
curl -X GET https://api.jsonbin.io/v3/b/$JSONBIN_BIN_ID/latest \
  -H "X-Master-Key: $JSONBIN_API_KEY" \
  > backup-$(date +%Y%m%d).json
```

---

## 十三、升级路径

如果未来需要更多功能，建议演进方向：

| 现状 | 升级方案 |
|------|---------|
| jsonbin.io 免费版 | 改用 Supabase / MongoDB Atlas（更大的免费额度） |
| 用户数据本地保存 | 迁移到 Render Persistent Disk（$1/月，零代码改动） |
| AI 用智谱 GLM | 加 OpenAI / Claude 作为备选（双 LLM 路由） |
| 单 Node 服务器 | 拆分为 API 服务 + 静态站点（前端托管 CDN） |

---

## 十四、联系 & 支持

- **项目维护**：瘦吧科技 / 数字商务部
- **问题反馈**：[GitHub Issues](https://github.com/fengxiaoyu888/shouba-goal-planning/issues)
- **部署文档**：本文件 `DEPLOYMENT.md`

---

**最后更新**：2026-09-22  
**下次评审**：2026-12-22