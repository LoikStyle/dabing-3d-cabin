# 且曼教室 3D 实时在线大屏 · 开源交接与二次开发文档

本项目是一套**零自建服务器**的教室实时在线可视化系统：学员在 Apple Silicon（M 芯片）Mac 上运行轻量菜单栏客户端，通过专属设备码绑定学号与座位；后端运行在 Cloudflare Workers 免费版，前端 3D 教室大屏托管在 GitHub Pages，Mac 安装包（`.dmg`）由 GitHub Actions 自动编译并发布到 GitHub Releases。

开源协议：**MIT License**（见仓库根目录 `LICENSE`），可直接 Fork 并在自己账号下独立部署和继续开发。

![且曼教室 8 人模拟预览](./docs/classroom-demo.gif)

---

## 1. 整体架构与数据流

```text
[学员 M 芯片 Mac：且曼教室在线.app]
    │  POST /api/mac/activate   (设备码激活，同码换机自动顶掉旧设备)
    │  POST /api/mac/heartbeat  (每 20s 心跳 + 键鼠连续专注秒数；旧设备收到 409 自动停止)
    │  POST /api/mac/offline    (合盖休眠 / 锁屏 / 退出时 <1s 立即上报离场)
    ▼
[Cloudflare Worker + SQLite Durable Object (ClassroomPresence)]
    │  内存维护在线座位表 + SQLite 持久化 deviceId 绑定关系
    │  GET /api/mac/ws (WebSocket Hibernation 实时广播，零轮询消耗)
    ▼
[GitHub Pages 静态 3D 教室大屏 (Three.js)]
    │  开盖 → Bot 从门口沿过道走回座位入座
    │  合盖 → Bot 起身沿过道走出教室
    │  连续专注 5m / 15m / 30m+ → 触发三档 3D 特效与标签晋级
```

### 免费额度与成本
- **GitHub Pages + GitHub Actions（公开仓库）**：免费。
- **Cloudflare Workers Free + SQLite Durable Objects**：免费版每天 100,000 次请求。当前 Mac 客户端每 20 秒发一次心跳（38 人连续在线 8 小时约 54,720 次/天），大屏走 WebSocket 广播，完全在免费额度内。

---

## 2. 核心目录与文件说明

| 路径 | 职责说明 |
| --- | --- |
| `classroom/roster.json` | 座位表与花名册唯一数据源（13 组共 52 个座位、38 名学员官方学号、助教列表、导盲犬位） |
| `classroom/assets/roster-data.js` | 给静态页面直接加载的 `window.QiemanRosterData`（改完 `roster.json` 后需同步更新） |
| `classroom/assets/roster-core.js` | 座位坐标计算引擎（教室半宽 `HALF_WIDTH = 7.45`、三列课桌 `COLUMN_X`、过道网格 `aisleX/aisleZ`） |
| `classroom/assets/scene.js` | Three.js 3D 教室主场景、Bot 行走插值、椅背学号锚点、头顶标签投影、三档专注 3D 特效 |
| `classroom/assets/workshop.js` | 教室墙体、讲台、白板、电视屏、黑板上方横幅、窗户与装饰物 |
| `classroom/assets/view.js` | 座位学号贴片与组别标签生成（助教统一隐藏姓名仅显示“助教”） |
| `classroom/assets/mac-live.js` | 大屏右侧动态面板、WebSocket 实时连接、寻路进出动画、模拟 8 人演示按钮、`.dmg` 下载入口 |
| `classroom/assets/ble-live.css` | 大屏布局样式、纯净投屏模式、三档专注流光标签样式 |
| `cloudflare-worker/wrangler.toml` | Cloudflare Worker 与 SQLite Durable Object (`new_sqlite_classes`) 配置 |
| `cloudflare-worker/src/index.js` | 设备码鉴权、自动顶号 (`409`)、超时清理 (`alarm`) 与 WebSocket 广播后端 |
| `mac-client/QiemanSeat.swift` | 原生 Swift 菜单栏 App（设备码激活、合盖/锁屏监听、键鼠专注计时、开机自启） |
| `deployment/build_pages.py` | 静态站点打包脚本，构建时将环境变量 `QIEMAN_MAC_API` 写入 `site-config.js` |
| `.github/workflows/pages.yml` | 推送 `main` 时自动构建并发布 GitHub Pages |
| `.github/workflows/build-mac-dmg.yml` | 在 `macos-latest` 自动编译 arm64 原生 App、打包 `.dmg` 并发布到 `mac-latest` Release |

---

## 3. 接手开发者 5 分钟独立部署指南

接手后**不需要依赖原维护者的任何账号或服务器**，按下面 5 步即可完全切到你自己的 GitHub + Cloudflare 免费账号：

### 第 1 步：Fork 仓库并开启 GitHub Pages
1. Fork 本仓库到你自己的 GitHub 账号。
2. 进入仓库 **Settings → Pages → Build and deployment → Source**，选择 **GitHub Actions**。
3. 如需把大屏右侧的 `.dmg` 下载按钮指向你自己的 Release，修改 `classroom/assets/mac-live.js` 里的 `dmgUrl` 为你的仓库地址即可。

### 第 2 步：部署你自己的 Cloudflare Worker（免费版）
在本机安装 Node.js 18+ 后执行：
```bash
cd cloudflare-worker
npx -y wrangler@3.112.0 login
npx -y wrangler@3.112.0 deploy
```
部署成功后终端会输出你的 Worker 地址，例如：
`https://qieman-classroom-presence.<你的子域>.workers.dev`

### 第 3 步：生成专属设备码并加密写入 Worker Secret
**安全要求：切勿把明文设备码提交到公开 GitHub 仓库！** 请保存在仓库外的私密目录中，再通过 Secret 注入 Cloudflare。

在仓库根目录运行下面脚本生成 `../private/device-codes.json` 和一份可直接分发的 CSV 表格：
```bash
node -e '
const fs = require("fs"), crypto = require("crypto");
const roster = JSON.parse(fs.readFileSync("classroom/roster.json", "utf8"));
const { buildSeatPlan } = require("./classroom/assets/roster-core.js");
const students = buildSeatPlan(roster).students.sort((a,b)=>a.studentNo.localeCompare(b.studentNo));
const ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const rand4 = () => Array.from(crypto.randomBytes(4), b => ABC[b % ABC.length]).join("");
const map = {};
const rows = [["学号","姓名","组别","座位号","设备码"]];
for (const s of students) {
  const code = `QM${s.studentNo}-${rand4()}`;
  map[code] = { studentNo: s.studentNo, name: s.name, group: s.groupLabel, seat: s.seatId };
  rows.push([s.studentNo, s.name, s.groupLabel, s.seatId, code]);
}
fs.mkdirSync("../private", { recursive: true });
fs.writeFileSync("../private/device-codes.json", JSON.stringify(map, null, 2));
fs.writeFileSync("../private/device-codes.csv", "\uFEFF" + rows.map(r=>r.join(",")).join("\r\n"));
console.log("Generated", students.length, "codes in ../private/");
'
```

将生成的 `device-codes.json` 以 UTF-8 写入 Cloudflare Worker Secret（**Windows 下推荐用 Node 管道写入，避免 PowerShell 默认编码导致中文乱码**）：
```bash
node -e '
const fs = require("fs"), { spawnSync } = require("child_process");
const raw = fs.readFileSync("../private/device-codes.json", "utf8");
const r = spawnSync("npx", ["-y", "wrangler@3.112.0", "secret", "put", "DEVICE_CODES_JSON"], {
  cwd: "cloudflare-worker", input: Buffer.from(raw, "utf8"), stdio: ["pipe","inherit","inherit"], shell: true
});
process.exit(r.status);
'
```

### 第 4 步：配置 GitHub 仓库变量并触发构建
1. 进入你的仓库 **Settings → Secrets and variables → Actions → Variables**。
2. 新建 Repository variable：
   - Name: `QIEMAN_MAC_API`
   - Value: 你的 Worker 地址（如 `https://qieman-classroom-presence.<你的子域>.workers.dev`）
3. 进入 **Actions** 页面，分别手动运行一次：
   - **Publish 3D cabin**（把大屏与新 Worker 地址发布到 GitHub Pages）
   - **Build Mac DMG Release**（自动编译带新 Worker 地址的 M 芯片 `.dmg` 并发布到 Releases）

### 第 5 步：验证接口是否正常
```bash
curl https://你的Worker地址/health
# 预期返回: {"ok":true,"onlineMacs":0,"focusedMacs":0,"students":38}
```

---

## 4. 后端 API 协议速查

| 接口 | 方法 | 请求体 / 说明 | 返回 |
| --- | --- | --- | --- |
| `/health` | `GET` | 健康检查 | `{ ok, onlineMacs, focusedMacs, students }` |
| `/api/mac/roster` | `GET` | 当前在线学员快照 | `{ ok, type, at, onlineCount, focusedCount, studentCount, roster, lastEvent }` |
| `/api/mac/ws` | `GET (WS)` | 大屏实时订阅；客户端可发 `"ping"` 保活 | 服务端返回 `"pong"` 或实时 JSON 状态包 |
| `/api/mac/activate` | `POST` | `{ code, deviceId }`；验证设备码并**自动顶掉旧设备** | `200 { ok, replaced, studentNo, name, group, seat }` / `401 invalid_code` |
| `/api/mac/heartbeat` | `POST` | `{ code, deviceId, status, focusSeconds }` | `200` / `409 replaced_by_new_device`（旧设备收到后停止上报） |
| `/api/mac/offline` | `POST` | `{ code, deviceId, reason }`；仅当前绑定设备可触发下线 | `200 { ok, removed, onlineCount }` |

---

## 5. 常见二次开发修改点

- **调整名单 / 学号 / 座位**：修改 `classroom/roster.json`，同步生成 `classroom/assets/roster-data.js`（`window.QiemanRosterData = <JSON>;`），并重新生成/更新 Cloudflare Secret `DEVICE_CODES_JSON`。
- **调整三档专注时长阈值或特效**：
  - 前端判定与特效：`classroom/assets/scene.js` 中的 `getFocusTier()`、`applyLook()` 与 `focusFx` 动画块（当前阈值为 `300s` / `900s` / `1800s`，即 5 / 15 / 30 分钟）；标签样式在 `classroom/assets/ble-live.css`（`[data-tier="1|2|3"]`）。
  - 后端跨档广播：`cloudflare-worker/src/index.js` 中的 `tierOf()`。
- **调整 Mac 客户端行为**：修改 `mac-client/QiemanSeat.swift`（`tickInterval` 心跳周期、`activeWindowSec` 键鼠活跃窗口、菜单项等），推送 `main` 后会自动触发 GitHub Actions 重新打包 `.dmg`。
- **隐藏 Git 提交邮箱**：提交前建议执行 `git config user.email "<你的GitHub数字ID>+<用户名>@users.noreply.github.com"`。
