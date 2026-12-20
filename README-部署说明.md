# dezhou-poker v1.0.0 部署说明

自建朋友联机德州扑克：8 人桌无限注，Node 24 零依赖，Docker 单容器端口 18089，邀请码入房，无真钱。

## 1. Docker Compose 部署

### 1.1 克隆与启动

```bash
git clone <your-repo-url> dezhou-poker
cd dezhou-poker
docker compose up -d --build
```

- 访问：`http://<服务器IP>:18089`（端口映射见下）
- 公网/反向代理访问请改用域名占位示例 `poker.example.com`，见第 3 节。

### 1.2 data/ 持久化与备份

账号、战绩等用户数据保存在容器内 `data/` 目录，通过 Compose 卷映射持久化到宿主机 `data/`。

- 备份：停服或在低峰期打包整个 `data/` 目录即可，建议定期备份。
- 不要在运行中直接覆盖 `data/` 里的数据库文件，以免损坏；恢复时先停容器再替换再启动。

```bash
# 示例：备份 data 目录（请按实际部署路径执行）
tar czf backup-data-$(date +%Y%m%d).tgz data/
```

### 1.3 更新升级（保留 data/）

```bash
git pull
docker compose up -d --build
```

升级仅重建镜像/容器，不删除宿主机 `data/`，账号战绩保留。升级前建议先备份 `data/`。注意：重启会使内存中的房间失效（见第 5 节），请择空档升级。

### 1.4 改端口方法

改 Compose 的端口映射左侧（宿主机）端口即可，容器内端口保持 18089（或同步改 env `PORT`），例如：

```yaml
ports:
  - "18090:18089"
```

改后访问 `http://<服务器IP>:18090`；如经反向代理，代理目标端口同步修改。

## 2. Node 直跑

要求 Node.js 24，无第三方依赖。

```bash
node --version   # 应为 v24.x
node app/server.js
```

或在项目根按仓库实际入口执行 `node app/server.js`（与部署文件一致）。默认监听 `PORT=18089`，数据写入 `DB_PATH` 指向路径（默认 `data/` 下）。直跑同样需保证运行用户对 `data/` 有读写权限。

## 3. 反向代理 / 公网访问注意事项

以占位域名 `poker.example.com` 为例（替换为你自己的域名）：

- 必须支持 WebSocket 升级：代理需转发 `Upgrade` / `Connection: upgrade` 头并允许长连接，否则页面能打开但连不上。
- HTTPS 建议：正式公网访问建议启用 HTTPS，`wss://` 才能稳定建连，避免被浏览器/代理对非安全 WebSocket 的拦截。
- 域名占位：将 `poker.example.com` 替换为实际域名，并在 DNS 与代理配置中指向本服务 18089 端口。
- 超时与缓冲：代理空闲超时需大于行动时间（最长 60 秒）与断线宽限，建议设为数分钟以上；关闭不必要的响应缓冲。

Nginx 关键片段概念示例：

```nginx
location / {
  proxy_pass http://127.0.0.1:18089;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_read_timeout 300s;
}
```

## 4. env 配置表

通过环境变量（`.env` 或 Compose `environment:`）配置，未设时用默认值。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `18089` | 服务监听端口（容器内） |
| `DB_PATH` | `data/...`（见 Compose） | 数据库/用户数据路径，落在 `data/` 持久化目录 |
| `EMPTY_ROOM_GRACE_MS` | `60000` | 全员断线后的宽限时间（毫秒），60 秒内重连可恢复房间 |
| `ROOM_IDLE_TTL_MS` | `1800000` | 房间无活动回收时间，30 分钟 |
| `ROOM_SWEEP_MS` | `30000` | 房间定期清扫周期，30 秒扫描空房/到期房 |
| `DESTROYED_CODE_TTL_MS` | `86400000` | 已销毁邀请码不复用时长，24 小时 |
| `MAX_ROOMS` | `200` | 最大同时存在的房间数 |
| `MAX_CLIENTS` | `500` | 最大同时在线客户端数 |
| `TOKEN_TTL_MS` | `2592000000` | 登录令牌有效期，30 天（毫秒） |
| `DB_RETENTION_DAYS` | `90` | 战绩/账号数据保留天数，次日清理按此保留期执行 |
| `DB_CLEANUP_MS` | `21600000` | 数据库清理任务间隔，6 小时 |

说明：毫秒类变量改大可延长宽限/保留，改小可更快回收资源；调大 `MAX_ROOMS/MAX_CLIENTS` 前先评估服务器内存与带宽。

## 5. 房间生命周期与重启影响

房间只在内存中，不落盘：

- 真人全退立即销毁；房间只剩机器人时立即销毁。
- 全员断线 60 秒宽限（`EMPTY_ROOM_GRACE_MS`）：宽限内重连可继续，超时销毁。
- 30 分钟无活动回收（`ROOM_IDLE_TTL_MS`，每 `ROOM_SWEEP_MS` 扫描）。
- 销毁码 24 小时不复用（`DESTROYED_CODE_TTL_MS`），避免新老房间串码。
- 房主离开/断线自动转移给其他在房玩家，原房主重连不夺回。
- 服务重启：所有内存房间失效、邀请码作废，需重新建房；账号与战绩在 `data/` 保留，重启后可凭昵称+PIN 登录恢复。

## 6. 故障排查

| 现象 | 排查 |
|---|---|
| 端口占用，容器/进程启动失败 | 检查 18089 是否被其他进程占用：`ss -tlnp \| grep 18089` 或改宿主机映射端口（见 1.4） |
| 页面能打开但连不上/一直转圈 | 多为 WebSocket 升级未透传：检查反向代理 `Upgrade/Connection`、HTTPS/`wss`、代理_read_timeout；直连 IP:18089 测试能否建连以分段定位 |
| data 权限错误，建号/保存失败 | 确认运行用户对 `data/` 有读写权限（容器内注意卷映射属主）；用 `ls -la data/` 检查，必要时在宿主机修正权限后重启 |
| 邀请码失效/进不去房间 | 房间已销毁（真人全退、只剩机器人、全员断线超 60 秒、30 分钟无活动、服务重启）或邀请码拼写错误；已销毁码 24 小时内不复用，请房主重新建房获取新码 |
| 重启后筹码/房间没了 | 正常现象：房间在内存，重启失效；每场筹码随房间重置，账号战绩在 `data/` 保留 |
| 机器人异常增多/无人房间不销毁 | 正常收敛：只剩机器人即销毁；如长期残留检查 `ROOM_SWEEP_MS` 与日志 |

## 7. 安全提示

- PIN 是轻量身份凭证（昵称+PIN），适合朋友自建小圈子，不适合公开陌生人运营；请勿对其承诺强安全性，重要账号请勿复用其他重要密码。
- 不要把数据库文件（`data/` 下）与 `.env` 提交到仓库：将其加入 `.gitignore`，对外仅提供示例配置。
- 无真钱，请勿接入支付或开展赌博运营；对外开放前评估当地合规与滥用风险。
- 公网部署建议启用 HTTPS、强代理超时与基础限流，并定期备份 `data/`。
