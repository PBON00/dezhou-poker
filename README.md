# 德州扑克（朋友联机版）· dezhou-poker

[中文](#中文) | [English](#english)

![Node.js 24](https://img.shields.io/badge/Node.js-24-339933?style=flat&logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-2ea44f?style=flat)
![License MIT](https://img.shields.io/badge/License-MIT-blue?style=flat)
![Docker](https://img.shields.io/badge/Docker-Single%20Container-2496ED?style=flat&logo=docker&logoColor=white)
![Version](https://img.shields.io/badge/Version-v1.0.0-orange?style=flat)

<a id="中文"></a>

## 中文

自建的朋友联机德州扑克网页版：浏览器打开即玩，手机、电脑都行，无需安装 App。`v1.0.0`

> 虚拟筹码娱乐局：无真钱、无内购、无提现、无公开大厅、无陌生人匹配。只邀请你认识的朋友一起玩。

### 截图

![桌面牌桌](docs/screenshots/table-desktop.png)

| 大厅建房 | 手机牌桌 | 结算弹窗 |
| :---: | :---: | :---: |
| ![大厅建房](docs/screenshots/lobby.png) | ![手机牌桌](docs/screenshots/table-mobile.png) | ![结算弹窗](docs/screenshots/settlement.png) |

### 功能亮点

#### 开局简单

- **昵称 + PIN 登录**：首次输入自动建号，之后用相同昵称 + PIN 登录同一账号，战绩与历史记录保留；浏览器本地保存 token，断线重连自动恢复。
- **邀请码进房**：房主建房得到一个 6 位数字邀请码，朋友只输入邀请码即可加入，无需房间密码；界面上的复制按钮只复制这 6 位数字，发给朋友即可。
- **最多 8 人**：标准 8 人桌，朋友少时机器人可补位陪练。
- **改得动默认值**：房主建房时可调整每人筹码、大小盲注与行动时间。

#### 牌局完整

- **无限注德州扑克**：四轮下注（翻牌前、翻牌、转牌、河牌）、摊牌、边池与分池，完整规则判定。
- **常规默认值**：每人 `500,000` 筹码，小盲 `2,500` / 大盲 `5,000`（100 个大盲），行动时间默认 30 秒。
- **快捷下注**：最小加注、半池、一池、全下，一键完成。
- **预选操作**：可预选弃牌，或预选「跟注 / 过牌」；若有人加注，预跟注会自动取消，避免误跟。
- **牌型提示**：局中仅自己可见的当前牌型提示，不影响他人。
- **超时处理**：超时能过牌则自动过牌，不能过牌则自动弃牌，不卡桌。

#### 朋友局特色

- **底牌可见规则（本项目特色）**：在局且未弃牌的玩家看不到别人的底牌；当一名玩家弃牌或坐出观战后，可实时看到当前在局者的底牌；到达摊牌时，全员底牌公开。
- **补码规则**：牌局进行中不能补码，输光只能坐出观战；房主可点击「重置本场」，全员恢复为等额筹码并清零本场结算。
- **机器人陪练**：机器人自动补位，四种风格轮转：紧凶、松凶、跟注站、均衡；机器人同样不自动补码。
- **桌内社交**：桌内聊天、8 个快捷表情、提示音开关、动效开关（发牌、翻牌、筹码飞入底池 / 飞向赢家、赢家发光、结算数字滚动）；系统开启「减少动态效果」时，动效默认关闭。
- **四套主题**：页面背景与牌桌成套切换，一键换装。
- **结算一页弹窗**：排名 + 全员底牌缩略图 + 牌型 + 大号净输赢；下方高亮赢家的最佳五张牌（无关牌变暗）；10 秒自动进入下一手，或点按钮立即继续。

#### 公平与数据

- **可验证发牌**：每手开局前公布 seed 承诺哈希，牌局结束后揭示 seed，任何人都能验算本手发牌是否未被中途更改。
- **三类记录**：本场结算榜、历史战绩、排行榜。
- **SQLite 持久化**：账号与历史数据保存在 `data/` 目录（Docker 内为 `/data/poker.db`）。
- **页内教程**：点击「教程 / 牌型」覆盖层即可在局内查看，不离桌学习牌型与规则；详细版见 [docs/教程.md](docs/教程.md)。

#### 轻量好部署

- 服务端**零第三方依赖**：Node.js 24 内置 `http` + 手写 WebSocket + 内置 `node:sqlite`。
- 前端原生 JavaScript / CSS 单页，无构建步骤。
- **Docker 单容器**运行，默认端口 `18089`。

### 快速开始

#### 方式一：Docker（推荐）

```bash
git clone https://github.com/<your-name>/dezhou-poker.git
cd dezhou-poker
docker compose up -d --build
```

> 请把上面的仓库地址换成你自己的仓库地址。

打开浏览器访问：<http://localhost:18089>

#### 方式二：Node 直跑

需要 **Node 24**。

```bash
git clone https://github.com/<your-name>/dezhou-poker.git
cd dezhou-poker
node app/server.js
```

同样打开 <http://localhost:18089> 即可开始牌局。

### 玩法步骤

1. **登录**：输入昵称并设置 PIN，首次会自动创建账号；下次用相同昵称 + PIN 登录即可恢复战绩。
2. **建房或进房**：房主创建房间（可在此修改筹码、盲注、行动时间），得到 6 位数字邀请码；朋友在大厅输入邀请码加入。
3. **发牌开局**：人齐即可开打（机器人可补位）。每手开始前系统公布 seed 承诺哈希。
4. **下注四轮**：翻牌前、翻牌、转牌、河牌依次下注，可用快捷下注或预选操作；行动时间为 30 秒（可选 10 / 15 / 20 / 30 / 60 秒）。
5. **摊牌与结算**：摊牌时全员底牌公开，弹窗展示排名、每人底牌与牌型、净输赢，并高亮赢家最佳五张；10 秒后自动下一手，或点按钮继续。

### 规则要点

| 项目 | 说明 |
| :--- | :--- |
| 人数 | 8 人桌无限注 |
| 默认筹码 | 每人 500,000 |
| 默认盲注 | 小盲 2,500 / 大盲 5,000（100 个大盲） |
| 行动时间 | 默认 30 秒，可选 10 / 15 / 20 / 30 / 60 秒，房主建房时可改 |
| 下注轮次 | 翻牌前、翻牌、转牌、河牌四轮，完整边池 / 分池 / 摊牌规则 |
| 快捷下注 | 最小加注、半池、一池、全下 |
| 预选操作 | 预弃牌；预跟注 / 过牌（有人加注自动取消预跟注） |
| 超时 | 能过牌自动过牌，不能过牌自动弃牌 |
| 补码 | 牌局内不能补码，输光坐出观战；房主「重置本场」全员恢复等额并清零结算；机器人不自动补码 |
| 底牌可见 | 在局未弃牌者看不到别人底牌；弃牌或坐出观战后可实时看到在局者底牌；摊牌时全员公开 |
| 牌型提示 | 仅自己可见 |
| 公平发牌 | 开局前 seed 承诺哈希，结束后揭示 seed 可验算 |

### 房间生命周期

房间只保存在服务器内存中，不进入数据库：

- **真人全离开**：房间立即销毁。
- **只剩机器人**：房间销毁。
- **全员断线**：进入 60 秒宽限期，宽限期内无人重连则销毁。
- **僵尸回收**：30 分钟无活动自动回收；活跃牌局只要有人在线就不会误杀。
- **邀请码失效与不复用**：房间销毁后邀请码立即失效，且 24 小时内不复用。
- **房主转移**：房主离开或断线、且桌上有其他在线真人时，房主自动转移给其他真人；原房主重连不夺回房主。
- **重启影响**：服务器 / 容器重启后，房间与邀请码全部失效，需要重新建房；账号与战绩保存在 `data/` 中，不受影响。

#### 机器人 AI 模式（可选，默认关）

建房时可勾选「机器人 AI 模式」，或房主在房间内用「机器人AI」按钮随时开关（仅房主）。开启后机器人每步调用大模型决策（OpenAI 兼容接口）；超时/失败/返回非法自动回退规则机器人，不卡局。每步产生模型费用与延迟，默认关。服务器未配置令牌时按钮显示「未配置」，机器人走规则逻辑。令牌只放服务器环境变量，绝不提交到仓库。

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `BOT_AI_API_KEY` | （空=未配置） | 大模型 API 令牌，仅服务器端 |
| `BOT_AI_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容接口地址 |
| `BOT_AI_MODEL` | `muse-ember-1.1` | 模型名 |
| `BOT_AI_TIMEOUT_MS` | `9000` | 单步决策超时（毫秒），超时回退规则机器人 |
| `BOT_AI_EXPIRES_AT` | （空=无到期） | 到期时间 ISO 日期，如 `2027-01-15`；到期自动关闭并回退规则机器人，界面提示已到期 |

```yaml
    environment:
      BOT_AI_API_KEY: "${BOT_AI_API_KEY:-}"
      BOT_AI_BASE_URL: "${BOT_AI_BASE_URL:-https://api.openai.com/v1}"
      BOT_AI_MODEL: "${BOT_AI_MODEL:-muse-ember-1.1}"
      BOT_AI_TIMEOUT_MS: "${BOT_AI_TIMEOUT_MS:-9000}"
```

### 配置（环境变量）

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `18089` | 服务端口 |
| `DB_PATH` | `./data/poker.db`（Docker 内 `/data/poker.db`） | SQLite 数据库路径 |
| `EMPTY_ROOM_GRACE_MS` | `60000` | 全员断线后的销毁宽限时间（60 秒） |
| `ROOM_IDLE_TTL_MS` | `1800000` | 僵尸房无活动回收时间（30 分钟） |
| `ROOM_SWEEP_MS` | `30000` | 回收巡检间隔（30 秒） |
| `DESTROYED_CODE_TTL_MS` | `86400000` | 已销毁邀请码不复用的时长（24 小时） |
| `MAX_ROOMS` | `200` | 房间数量上限 |
| `MAX_CLIENTS` | `500` | 连接数量上限 |
| `TOKEN_TTL_MS` | `2592000000` | 登录 token 有效期（30 天） |
| `DB_RETENTION_DAYS` | `90` | 历史记录保留天数（不删除账号） |
| `DB_CLEANUP_MS` | `21600000` | 数据库清理间隔（6 小时） |

### 常见问题（FAQ）

**Q：朋友怎么加入我的房间？**
A：你建房后把 6 位数字邀请码发给朋友（界面上的复制按钮只复制这 6 位数字），朋友打开页面登录后在大厅输入邀请码即可加入。没有房间密码这一说，邀请码就是入场凭证，请只发给你认识的人。

**Q：筹码输光了怎么办？**
A：牌局进行中不能补码，输光后只能坐出观战。如果全桌都想继续，房主可以点击「重置本场」，全员恢复为建房时的等额筹码，本场结算清零。

**Q：邀请码失效是什么意思？**
A：房间销毁后邀请码立即作废，且 24 小时内不会被分配给任何新房间。真人全离开、仅剩机器人、全员断线超过 60 秒宽限、或 30 分钟无活动被回收时都会触发销毁。遇到失效时让房主重新建房并发新码即可。

**Q：服务器重启后房间怎么没了？**
A：房间只存在内存里，重启（包括容器重建）后房间和邀请码全部失效，需要重新建房。账号和历史战绩存在 `data/` 的 SQLite 文件里，重启不丢失。

**Q：可以部署到公网让朋友远程加入吗？**
A：可以。网页版对手机、电脑都友好。需要注意反代（Nginx、Caddy 等）必须支持 WebSocket 转发并允许长连接，否则实时牌局会断线。部署细节见 [README-部署说明.md](README-部署说明.md)。

**Q：数据存哪里？怎么备份？**
A：账号与历史记录存放在 `DB_PATH` 指向的 SQLite 文件（默认 `./data/poker.db`，Docker 内为 `/data/poker.db`，对应宿主机的 `data/` 目录）。备份时停掉服务后复制整个 `data/` 目录即可；恢复时把目录放回原位再启动。

**Q：PIN 忘了怎么办？**
A：如实说明：PIN 无法找回，系统不收集也不验证任何找回信息。如果忘记了，只能换一个昵称重新建号，旧昵称的战绩无法转移。建议把 PIN 记在自己的密码管理器里，不要使用重要密码。

### 测试

```bash
# 规则引擎单元测试
node --test app/test/engine.test.js

# 模拟对局压测 / 冒烟
node app/test/sim.js
```

### 目录结构

```text
.
├── app/
│   ├── server.js          # 服务端入口（零依赖 Node 服务）
│   ├── public/            # 前端静态页面（原生 JS/CSS 单页）
│   │   └── fonts/
│   │       └── OFL.txt    # 像素字体许可证（SIL OFL 1.1）
│   └── test/
│       ├── engine.test.js # 规则引擎测试
│       └── sim.js         # 模拟对局脚本
├── data/                  # SQLite 数据目录（账号与战绩）
├── docs/
│   ├── 教程.md            # 文档版教程：牌型与玩法说明
│   └── screenshots/       # README 截图
├── docker-compose.yml
├── Dockerfile
├── README.md
├── README-部署说明.md     # 部署与反代说明
├── CHANGELOG.md
└── CONTRIBUTING.md
```

### 技术说明

- **运行时**：Node.js 24，服务端零第三方依赖，使用内置 `http`、手写 WebSocket 与内置 `node:sqlite`。
- **前端**：原生 JavaScript / CSS 单页，无构建步骤，浏览器打开即玩。
- **部署**：Docker 单容器，默认端口 `18089`。
- **字体**：标题装饰使用自托管的 Fusion Pixel Font（缝合像素字体，作者 TakWolf，SIL Open Font License 1.1），正文使用系统字体；许可证文件随仓库保存在 `app/public/fonts/OFL.txt`。
- **教程**：页内「教程 / 牌型」覆盖层局内可看、不离桌；完整文档见 [docs/教程.md](docs/教程.md)。

另见：[部署说明](README-部署说明.md) · [更新日志](CHANGELOG.md) · [贡献指南](CONTRIBUTING.md)

### 许可证与声明

本项目采用 [MIT 许可证](LICENSE)。像素字体另见 `app/public/fonts/OFL.txt`（SIL OFL 1.1）。

**虚拟筹码声明**：本项目所有筹码均为虚拟道具，仅供朋友娱乐，不涉及任何真实货币、充值、提现或奖励兑换。请勿用于任何形式的赌博活动。

---

<a id="english"></a>

## English

A self-hosted, friends-play Texas Hold'em poker web app: open it in a browser and play — on phone or desktop, no app install needed. `v1.0.0`

> Virtual-chip fun games only: no real money, no in-app purchases, no cash-out, no public lobby, no matchmaking with strangers. Invite friends you know.

### Screenshot

![Desktop table](docs/screenshots/table-desktop.png)

### Features

#### Quick to start

- **Nickname + PIN login**: first login auto-creates your account; the same nickname + PIN always maps to the same account with stats preserved. A local token in the browser enables reconnect after a disconnect.
- **Code-only rooms**: the host creates a room and gets a 6-digit invite code; friends join by entering only that code — no room password. The copy button copies just the 6-digit code.
- **Up to 8 players**: a standard 8-handed table; bots can fill empty seats.
- **Custom defaults at creation**: the host can change starting chips, blinds, and action time when creating a room.

#### Complete poker rules

- **No-limit Hold'em**: four betting rounds (preflop, flop, turn, river), showdown, side pots and split pots with full rule handling.
- **Defaults**: 500,000 chips per player, blinds 2,500 / 5,000 (100 big blinds), 30-second action clock.
- **Quick bets**: min-raise, half pot, pot, all-in.
- **Pre-actions**: preset fold, or preset call/check (auto-cancelled if anyone raises).
- **Hand hints**: your current made-hand hint is visible only to you.
- **Timeouts**: auto-check if possible, otherwise auto-fold — the game never stalls.

#### Made for friends

- **Hole-card visibility (house rule)**: players still in the hand see nobody else's cards; once you fold or sit out to spectate, you can see the live players' hole cards in real time; at showdown all hole cards are revealed.
- **No mid-hand top-ups**: bust out and you spectate; the host's "Reset this session" restores everyone to equal chips and clears the session score. Bots never auto top up either.
- **Practice bots**: auto-fill seats, rotating through four styles: tight-aggressive, loose-aggressive, calling station, balanced.
- **Social table**: in-table chat, 8 quick emotes, sound toggle, animation toggle (dealing, card flips, chips flying to the pot / to the winner, winner glow, rolling settlement numbers; animations default to off when your system prefers reduced motion).
- **Four themes**: page background and table change together as a set.
- **One-page settlement**: rankings, everyone's hole cards thumbnails, hand names, big net win/loss figures; below, the winner's best five cards are highlighted (unused cards dimmed); next hand auto-starts after 10 seconds or on button tap.

#### Fairness & data

- **Provably fair dealing**: a seed-commitment hash is published before each hand; the seed is revealed afterwards so anyone can verify the deal was not altered.
- **Records**: current-session leaderboard, personal history, and all-time rankings.
- **SQLite persistence**: accounts and history are stored under `data/` (`/data/poker.db` inside Docker).
- **In-page tutorial**: the "Guide / Hands" overlay can be opened mid-game without leaving the table; see [docs/教程.md](docs/教程.md) for the full document.

#### Lightweight & self-hostable

- **Zero server dependencies**: Node.js 24 built-in `http`, hand-written WebSocket, built-in `node:sqlite`.
- **No build step**: plain JavaScript/CSS single page.
- **Single Docker container**, default port `18089`.

### Quick Start

#### Option 1: Docker (recommended)

```bash
git clone https://github.com/<your-name>/dezhou-poker.git
cd dezhou-poker
docker compose up -d --build
```

> Replace the repository URL above with your own.

Then open <http://localhost:18089> in your browser.

#### Option 2: Run with Node

Requires **Node 24**.

```bash
git clone https://github.com/<your-name>/dezhou-poker.git
cd dezhou-poker
node app/server.js
```

Then open <http://localhost:18089>.

### How to Play

1. **Log in**: enter a nickname and PIN — an account is created automatically on first login; reuse the same nickname + PIN to restore your stats.
2. **Create or join a room**: the host creates a room (optionally changing chips, blinds, and action time) and shares the 6-digit invite code; friends enter the code in the lobby to join.
3. **Deal**: play once your friends (or bots) are seated. A seed-commitment hash is published before every hand.
4. **Bet four rounds**: preflop, flop, turn, river — with quick bets and pre-actions. The action clock defaults to 30 seconds (10 / 15 / 20 / 30 / 60 selectable).
5. **Showdown & settlement**: all hole cards are revealed; the settlement dialog shows rankings, cards, hand names, and net results, highlighting the winner's best five cards. The next hand starts automatically after 10 seconds, or tap the button to continue immediately.

### Rules Summary

| Item | Details |
| :--- | :--- |
| Players | 8-handed, no-limit |
| Default chips | 500,000 per player |
| Default blinds | 2,500 / 5,000 (100 big blinds) |
| Action clock | 30s default; 10 / 15 / 20 / 30 / 60 selectable at room creation |
| Betting | Four rounds with complete side-pot / split-pot / showdown rules |
| Quick bets | Min-raise, half pot, pot, all-in |
| Pre-actions | Preset fold; preset call/check (auto-cancelled on a raise) |
| Timeout | Auto-check if possible, otherwise auto-fold |
| Top-ups | None mid-hand; bust = spectate. Host "Reset this session" restores equal chips and clears the session. Bots never auto top up |
| Hole cards | Hidden from active players; visible in real time to folders/spectators; all revealed at showdown |
| Hand hints | Visible only to yourself |
| Fair dealing | Seed-commitment hash before the hand, seed revealed afterwards for verification |

### Room Lifecycle

Rooms live in server memory only — never in the database:

- **All humans leave**: the room is destroyed immediately.
- **Only bots remain**: the room is destroyed.
- **Everyone disconnects**: a 60-second grace period applies; if nobody reconnects, the room is destroyed.
- **Zombie reaping**: rooms idle for 30 minutes are reclaimed; an active hand with anyone online is never killed by mistake.
- **Codes never recycle quickly**: destroyed invite codes become invalid immediately and are not reused for 24 hours.
- **Host migration**: if the host leaves or disconnects while another human is online, hosting transfers automatically; the original host does not reclaim it on reconnect.
- **Restarts**: after a server/container restart, rooms and invite codes are gone and must be recreated; accounts and stats in `data/` are preserved.

#### Bot AI mode (optional, off by default)

Enable at room creation or toggle in-room with the host-only "机器人AI" button. When on, each bot action is decided by an LLM call (OpenAI-compatible API); timeout/failure/invalid output falls back to rule-based bots without stalling. Each step costs model tokens and latency, so it is off by default. Without a server-side key the button shows unconfigured and bots stay rule-based. Keep the key in server environment variables only, never commit it.

| Env | Default | Description |
|---|---|---|
| `BOT_AI_API_KEY` | (empty = unconfigured) | LLM API key, server-side only |
| `BOT_AI_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible base URL |
| `BOT_AI_MODEL` | `muse-ember-1.1` | Model name |
| `BOT_AI_TIMEOUT_MS` | `9000` | Per-decision timeout ms, then rule fallback |
| `BOT_AI_EXPIRES_AT` | (empty = no expiry) | ISO expiry date; after it AI auto-disables with rule fallback |

### Configuration (Environment Variables)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `18089` | Server port |
| `DB_PATH` | `./data/poker.db` (`/data/poker.db` in Docker) | SQLite database path |
| `EMPTY_ROOM_GRACE_MS` | `60000` | Grace period after all humans disconnect (60s) |
| `ROOM_IDLE_TTL_MS` | `1800000` | Idle-room reaping threshold (30 min) |
| `ROOM_SWEEP_MS` | `30000` | Reaper sweep interval (30s) |
| `DESTROYED_CODE_TTL_MS` | `86400000` | Destroyed invite codes are not reused for this long (24h) |
| `MAX_ROOMS` | `200` | Maximum number of rooms |
| `MAX_CLIENTS` | `500` | Maximum number of connections |
| `TOKEN_TTL_MS` | `2592000000` | Login token lifetime (30 days) |
| `DB_RETENTION_DAYS` | `90` | History retention in days (accounts are never deleted) |
| `DB_CLEANUP_MS` | `21600000` | Database cleanup interval (6h) |

### FAQ

**Q: How do my friends join my room?**
A: Share the 6-digit invite code you get on room creation (the copy button copies only those 6 characters). Friends log in and enter the code in the lobby. There is no room password — the code is the key, so only share it with people you know.

**Q: I busted out. What now?**
A: Top-ups are not allowed mid-hand, so you spectate. If everyone wants to keep playing, the host can press "Reset this session" to restore equal chips for all and clear the session score.

**Q: Why is my invite code invalid?**
A: Invite codes die with their room. Rooms are destroyed when all humans leave, only bots remain, everyone stays disconnected beyond the 60-second grace period, or the room idles for 30 minutes. Destroyed codes are not reused for 24 hours. Ask the host to create a new room and share the new code.

**Q: My room disappeared after a server restart. Is that a bug?**
A: No — rooms live in memory only, so a restart (including a container rebuild) clears all rooms and codes; create a new room to continue. Accounts and history in `data/` survive restarts.

**Q: Can I deploy it publicly so friends can join remotely?**
A: Yes — it works on phones and desktops. Just make sure any reverse proxy (e.g. Nginx or Caddy) forwards WebSocket connections and allows long-lived connections, otherwise the live game will drop. See [README-部署说明.md](README-部署说明.md) for deployment notes.

**Q: Where is my data, and how do I back it up?**
A: Accounts and history live in the SQLite file at `DB_PATH` (default `./data/poker.db`, `/data/poker.db` in Docker — the `data/` folder on the host). Stop the service and copy the whole `data/` directory to back up; restore by putting it back before starting again.

**Q: I forgot my PIN. Can I recover it?**
A: No. The PIN cannot be recovered — no recovery information is ever collected. If you forget it, register a new nickname; stats under the old nickname cannot be transferred. Store your PIN in your own password manager and don't reuse important passwords.

### Testing

```bash
# Rule-engine unit tests
node --test app/test/engine.test.js

# Simulated games / smoke run
node app/test/sim.js
```

### Project Structure

```text
.
├── app/
│   ├── server.js          # Server entry (zero-dependency Node)
│   ├── public/            # Front-end single page (plain JS/CSS)
│   │   └── fonts/
│   │       └── OFL.txt    # Pixel font license (SIL OFL 1.1)
│   └── test/
│       ├── engine.test.js # Engine tests
│       └── sim.js         # Simulation script
├── data/                  # SQLite data (accounts & stats)
├── docs/
│   ├── 教程.md            # Full tutorial: hands & gameplay
│   └── screenshots/       # README screenshots
├── docker-compose.yml
├── Dockerfile
├── README.md
├── README-部署说明.md     # Deployment & reverse-proxy notes
├── CHANGELOG.md
└── CONTRIBUTING.md
```

### Tech Notes

- **Runtime**: Node.js 24, zero server dependencies — built-in `http`, hand-written WebSocket, built-in `node:sqlite`.
- **Front end**: plain JavaScript/CSS single page, no build step; runs in any modern browser.
- **Deployment**: single Docker container, default port `18089`.
- **Font**: headings use the self-hosted Fusion Pixel Font (by TakWolf, SIL Open Font License 1.1) for decoration; body text uses system fonts. License file: `app/public/fonts/OFL.txt`.
- **Tutorial**: the in-page "Guide / Hands" overlay works mid-game without leaving the table; full document at [docs/教程.md](docs/教程.md).

See also: [Deployment notes](README-部署说明.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

### License & Disclaimer

MIT License — see [LICENSE](LICENSE). The pixel font is under SIL OFL 1.1 (`app/public/fonts/OFL.txt`).

**Virtual chips only**: all chips in this project are virtual tokens for entertainment among friends. No real money, purchases, withdrawals, or prize redemption are involved. Please do not use it for gambling of any kind.
