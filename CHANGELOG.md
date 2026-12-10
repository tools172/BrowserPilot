# Changelog

本项目所有值得注意的变更都记录在这里。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

本文件由 `pnpm changelog` 根据 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 自动生成，请勿手工编辑。

## [Unreleased]

_暂无未发布变更。_

## [0.1.0] - 2026-12-11

### 新功能

- **ui**: make both side panels resizable by dragging a splitter ([f971c33](https://github.com/tools172/BrowserPilot/commit/f971c334aa662abe3a18033c6cb1eeb4ec0a8604))
- **agent**: stop a turn by budget, not by a step count ([74cf190](https://github.com/tools172/BrowserPilot/commit/74cf1909c4fb23436de2aac7edc322e2ef02c7a0))
- **browser**: take over the file picker and observe page actions ([81bddf7](https://github.com/tools172/BrowserPilot/commit/81bddf7b2207b01ab75d55890fcfb309cf185e39))
- **agent**: hand off mid-task and support local file uploads ([0261171](https://github.com/tools172/BrowserPilot/commit/026117161281fd1f094b67fc8ebd47e4e250c14e))
- **profile,downloads**: split data dirs and add a compact download UI ([cf5aec8](https://github.com/tools172/BrowserPilot/commit/cf5aec8f69200698b59a70e1b49134c5ec4d2def))
- **browser**: context menu, browser data settings, tidier composer ([0a81d65](https://github.com/tools172/BrowserPilot/commit/0a81d65611dde5ad40635663c72e5b062c5379b4))
- **ui**: collapsible sidebar and a full-window browser mode ([5ac408b](https://github.com/tools172/BrowserPilot/commit/5ac408bbab130f93f1cef4d3b571e36529d8370e))
- default home page is Baidu (search too), sync docs ([ed46116](https://github.com/tools172/BrowserPilot/commit/ed46116ba2d852989e07678914372fa66c17f1c6))
- CDP debug endpoint, NSIS packaging, and developer docs ([5c27ea2](https://github.com/tools172/BrowserPilot/commit/5c27ea21f7db9495ce1101107831e3a82b64a193))
- desktop agent driving an embedded browser ([5263237](https://github.com/tools172/BrowserPilot/commit/526323792ccf3bb862aa4c97ced3fc101c8624cd))

### 问题修复

- **dev**: make F5 / pnpm dev load the renderer reliably ([7e82e54](https://github.com/tools172/BrowserPilot/commit/7e82e54da8543e67f951461c96d6f667974f4891))
- **chat**: make the message list scrollable again ([dea0883](https://github.com/tools172/BrowserPilot/commit/dea08834921472c521dc00083816cd6fcb1f94b7))
- **llm**: correct DeepSeek defaults and disable thinking mode ([6bfbf23](https://github.com/tools172/BrowserPilot/commit/6bfbf2395bc1c5c41cd84d6a78ece19fdd5a2700))
- **llm**: use the Chromium network stack for model requests ([bc39ad3](https://github.com/tools172/BrowserPilot/commit/bc39ad3e8d88985edc900fb47051012bf7fd368f))
- **settings**: back up settings.json and restore it when missing ([3051206](https://github.com/tools172/BrowserPilot/commit/30512061c4e7734e326f6b7b3fc4e2f960622097))
- **settings**: dialog closes only via ✕ / save / cancel ([f9e1646](https://github.com/tools172/BrowserPilot/commit/f9e1646e5766bd63288b0beb3df6328d3ee5a568))

### 安全

- **browser**: deny page permission requests by default ([f2d9d87](https://github.com/tools172/BrowserPilot/commit/f2d9d87e3f35032e38e157786bd214af11794eb8))
- **cdp**: packaged builds never expose the DevTools endpoint ([8c0092f](https://github.com/tools172/BrowserPilot/commit/8c0092fadcce7a0a7c98b25f1f0d618b58738758))

### 文档

- cover the file picker, the turn budget and observable actions ([b158e5c](https://github.com/tools172/BrowserPilot/commit/b158e5c550d16c2ff2e14b7f7f1d95d03c9da4b3))

### 持续集成

- add GitHub Actions CI/CD with protected main, tag releases and auto changelog ([9978792](https://github.com/tools172/BrowserPilot/commit/99787928371df79b60f0a08444941997ecdbc4cc))
