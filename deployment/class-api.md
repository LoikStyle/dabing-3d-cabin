# 且曼教室到课接口

第一期只做到课、在场名单和位置模拟。摄像头 / YOLO、信标自动报到、Wi-Fi 识别都不在这里。

投稿接口仍是 `/api/community/*`。到课接口是同一 Worker 上的 `/api/class/*`，使用同一份 D1，不改 `community_bots`。

## 本地跑通

在仓库根目录：

```bash
export CLASS_ADMIN_KEY='choose-a-long-admin-key'
export CLASS_TRACKER_KEY='choose-a-long-tracker-key'
export CLASS_CODE='学期口令'
node deployment/scripts/serve-class.mjs --seed
```

浏览器打开：

- 教室：<http://127.0.0.1:8787/classroom/>
- 报到：<http://127.0.0.1:8787/classroom/arrive.html>
- 模拟器：<http://127.0.0.1:8787/classroom/?sim=1>

`--seed` 会导入学号 01 陈一、02 林二、03 未到学员，并打开一场「本地验收课」。03 不报到，所以画布上不应出现。学期口令就是你设的 `CLASS_CODE`。跟踪密钥填进模拟器面板，只留在这个页签的 `sessionStorage`。

不启动页面、只验收接口：

```bash
node deployment/scripts/class-api-check.mjs
```

静态页也可以先构建再预览。`CABIN_BOT_API` 指向 `/api/community/bots` 时，构建会同时写出 `classEndpoint`：

```bash
export CABIN_BOT_API='http://127.0.0.1:8787/api/community/bots'
python3 deployment/build_pages.py
python3 -m http.server 8000 --directory _site
```

这时浏览器源是 `http://127.0.0.1:8000`，Worker 的 `CABIN_SITE_ORIGIN` 必须设成同一个源，否则页面上的 POST 会 403。用上面的 `serve-class.mjs` 时，页面和接口同源，不必再配这项。

## 验收演示

1. 先不要开课。打开报到页，用学号 01 和学期口令绑定。页面应提示「本节课还没开始」。教室页场次为空，没有 Bot，42 个座号还在。
2. 开课（`--seed` 已经开过）。再次打开同一条报到链接，不用重填学号，点进去即「我到了」。02 同样绑定并报到。03 不要报到。
3. 教室页应正好两个 Bot，其余是空椅子。页头是「本节已到 2 人」，在场名单只有 01 和 02。
4. 打开 `?sim=1`。填入 `CLASS_TRACKER_KEY`，选中 01，点另一个座位或点地面走道。图标应在大约一秒内滑过去，而不是瞬移；02 仍坐着。
5. 选中 01，按「标为不确定」或「冻结」。图标停在最后位置，标签出现「不确定」或「已冻结」，场景里不会多出第三个人，名字也不会换到 02 身上。
6. 按「播放示例子轨迹」。01、02 离座走到走道再坐下。若在场学号不是 01、02，轨迹会改绑到当前已报到的前两位。
7. 结课后面布清空。再开一节新课并报到，人回到默认座位，不会带上上一场的位置。绑定还在，不用重新填学号。

老师结课示例：

```bash
curl -s -X POST http://127.0.0.1:8787/api/class/session/close \
  -H 'Content-Type: application/json' \
  -d '{"adminKey":"'"$CLASS_ADMIN_KEY"'","sessionId":"上一节返回的 id"}'
```

## 部署 Worker

现有发布物仍是单文件。在仓库根目录打包：

```bash
python3 deployment/build_worker.py /tmp/cabin-worker.js
```

把生成的文件按现在投稿 Worker 的方式部署到同一个 Worker。然后在**同一个 D1** 上执行新迁移，不要改 `0000` 和 `0001`：

```bash
npx wrangler d1 execute <D1 名称> --remote --file=deployment/drizzle/0002_class_presence.sql
```

新增密钥（只放在 Worker secrets 里，不要写进仓库或 `site-config.js`）：

| 变量 | 内容 |
| --- | --- |
| `CABIN_SITE_ORIGIN` | 已有。必须是教室页所在源，例如 `https://ayang0097.github.io` |
| `CLASS_ADMIN_KEY` | 老师导入名册、开课结课、手动改位、重置绑定 |
| `CLASS_TRACKER_KEY` | 模拟器和以后的 YOLO 写位置 |
| `CLASS_CODE_HASH` | 学期口令的 SHA-256 十六进制，不是口令明文 |

```bash
printf '%s' '学期口令' | shasum -a 256
npx wrangler secret put CLASS_ADMIN_KEY
npx wrangler secret put CLASS_TRACKER_KEY
npx wrangler secret put CLASS_CODE_HASH
```

GitHub Pages 继续用 `CABIN_BOT_API`。构建脚本会从它推导 `classEndpoint`（把 `/api/community/bots` 换成 `/api/class`）。Worker 先部署，Pages 再发布；否则教室页会显示「在场名单暂时连不上」，投稿接口不受影响。

报到凭证是随机 32 字节，数据库只存 SHA-256。没有使用 `CLASS_TOKEN_SECRET`。

## 和方案文档的差别

- 座位坐标跟 `classroom/assets/scene.js` 的现码，不跟文档里那行「最后一排右、左、中」的示意。现码最后一排是左、右、中（`tableBanks[0]`、`[2]`、`[1]`）。第 1 座仍是 `(-4.03, -3.07)`。
- 房间 `wallHeight` 现码是 `3.18`。座位公式不用墙高。
- 本地 `CABIN_SITE_ORIGIN` 是 `127.0.0.1` 或 `localhost` 时，绑定响应里的报到链接不带 `/dabing-3d-cabin` 前缀。线上 GitHub Pages 仍是 `https://<origin>/dabing-3d-cabin/classroom/arrive.html`。
- 模拟器除了点座位，也可以点地面走到走道。这是文档里的加分项，验收走道需要它。
