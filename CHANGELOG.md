# 更新日志

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 风格，版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [1.1.0] - 2026-12-31

### 优化

- 连接稳定性：两秒握手确认回退、心跳检测、切回前台恢复、多窗口抢座处理。
- 历史隔离：按实际参局访客保存历史关联与统计，取消跨房全局历史回退；无法可靠归属的旧牌局明细不再展示，累计统计保留。
- 发牌隐私：停止公开完整洗牌种子，只保留承诺摘要。
- 界面：满桌布局、操作区、结算界面优化，去掉中文像素字体请求。

## [1.0.0] - 2026-12-21

### 新增

- 8 人桌无限注德州扑克网页版，支持朋友联机。
- 邀请码房间：通过邀请码加入房间开始游戏。
- 昵称 + PIN 入房身份方式。
- 机器人四种风格，可陪同填补空位进行对局。
- 聊天与表情功能。
- 4 种主题可切换。
- 动效与音效开关。
- 预选操作：可提前预选后续操作。
- 快捷下注按钮。
- 牌型提示。
- 每局结算弹窗。
- 可验证发牌。
- 战绩与排行。
- 新手教程。
- 断线重连。
- 房间生命周期管理：自动回收与房主转移。
- Docker 部署，Node.js 24 零依赖单容器运行。

---

# Changelog

This project follows the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) style, and uses [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-21

### Added

- 8-player no-limit Texas Hold'em web game for playing with friends.
- Invite-code rooms: join a room by invite code.
- Nickname + PIN room entry.
- Bots with four styles to fill empty seats.
- Chat and emotes.
- 4 switchable themes.
- Motion and sound toggles.
- Pre-action selection for upcoming moves.
- Quick-bet shortcuts.
- Hand hints.
- Settlement modal after each hand.
- Provably fair dealing.
- Records and leaderboards.
- Tutorial.
- Reconnection after disconnect.
- Room lifecycle management: automatic cleanup and host transfer.
- Docker deployment, running in a single Node.js 24 container with zero dependencies.
