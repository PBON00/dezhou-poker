# 参与贡献

感谢参与改进本项目。本项目为朋友联机版德州扑克，无真钱功能。

## 本地运行

- 要求：Node.js 24，零第三方依赖。
- 启动服务端：

```bash
node app/server.js
```

- 默认端口：`18089`
- 在浏览器打开本地页面即可游玩；请勿将本地地址写入提交内容。

## 运行测试

```bash
node --test app/test/engine.test.js
node app/test/sim.js
```

提交改动前请确保上述测试通过；如修改规则，请先补充或更新测试。

## 目录说明

- `app/server.js`：服务端，负责房间、联机与服务启动。
- `app/poker.js`：扑克引擎，负责规则与对局逻辑。
- `app/public/index.html`：前端页面。
- `app/test/`：测试与模拟脚本。
- `docs/`：项目文档。

## 提交 Issue / PR须知

- Issue 请附复现步骤、预期结果与实际结果，并注明运行环境。
- PR 请说明改动目的、影响范围，并附测试结果。
- 不要提交真实域名、IP、密钥、个人路径、个人部署细节或数据库文件。
- 保持改动聚焦，避免无关重构混入同一 PR。

## 代码风格

- 零依赖原则：不引入第三方包。
- 改规则先加测试：先补测试用例，再改实现，并确保测试通过。
- 优先保持现有结构与命名；注释与文档如修改请保持中英一致。

---

# Contributing

Thanks for helping improve this project. This is a friends-only Texas Hold'em game with no real-money features.

## Run Locally

- Requirement: Node.js 24, with zero third-party dependencies.
- Start the server:

```bash
node app/server.js
```

- Default port: `18089`
- Open the local page in your browser to play; do not commit local addresses.

## Run Tests

```bash
node --test app/test/engine.test.js
node app/test/sim.js
```

Make sure the tests above pass before submitting; if you change game rules, add or update tests first.

## Directory Layout

- `app/server.js`: server — rooms, multiplayer, and startup.
- `app/poker.js`: poker engine — rules and hand logic.
- `app/public/index.html`: frontend page.
- `app/test/`: tests and simulation scripts.
- `docs/`: project documentation.

## Issues / PRs

- For issues, include reproduction steps, expected and actual results, and your environment.
- For pull requests, describe the purpose and impact of the change, and include test results.
- Do not commit real domains, IPs, secrets, personal paths, personal deployment details, or database files.
- Keep changes focused; avoid unrelated refactoring in the same PR.

## Code Style

- Zero-dependency principle: do not introduce third-party packages.
- Add tests before changing rules: write tests first, then update the implementation, and ensure tests pass.
- Follow the existing structure and naming; keep comments and docs consistent in Chinese and English.
