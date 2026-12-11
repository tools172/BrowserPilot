# Changelog

本项目所有值得注意的变更都记录在这里。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

本文件由 `pnpm changelog` 根据 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 自动生成，请勿手工编辑。

## [Unreleased]

_暂无未发布变更。_

## [0.2.1] - 2026-12-11

[对比 v0.2.0...v0.2.1](https://github.com/tools172/BrowserPilot/compare/v0.2.0...v0.2.1)

### 构建

- **release**: name installers by platform and stop publishing updater metadata ([471de05](https://github.com/tools172/BrowserPilot/commit/471de05eb6cb95e3ea3b958cbe270d98e98f461f))

## [0.2.0] - 2026-12-11

[对比 v0.1.0...v0.2.0](https://github.com/tools172/BrowserPilot/compare/v0.1.0...v0.2.0)

### 新功能

- **update**: check GitHub releases at startup and prompt to download ([f055c74](https://github.com/tools172/BrowserPilot/commit/f055c7426a5886785aea1389ac5396d85b46ec3e))

## [0.1.0] - 2026-12-11

### 新功能

- **ui**: make both side panels resizable by dragging a splitter ([5a232dd](https://github.com/tools172/BrowserPilot/commit/5a232dd2636c63253a248cc6669abb756fc8d500))
- **agent**: stop a turn by budget, not by a step count ([c1d7dc0](https://github.com/tools172/BrowserPilot/commit/c1d7dc0587aa064093969ec932855d3f30f806d0))
- **browser**: take over the file picker and observe page actions ([edd6f16](https://github.com/tools172/BrowserPilot/commit/edd6f16d15da9ba3470f31dcd304ee3f94d8c0ba))
- **agent**: hand off mid-task and support local file uploads ([101ee40](https://github.com/tools172/BrowserPilot/commit/101ee409c819f0057a9204f763dfb141c1943aea))
- **profile,downloads**: split data dirs and add a compact download UI ([b256cd3](https://github.com/tools172/BrowserPilot/commit/b256cd3d584cf523d8bd1f419177f97ab293d843))
- **browser**: context menu, browser data settings, tidier composer ([c465cd2](https://github.com/tools172/BrowserPilot/commit/c465cd2760fa99daa754ca1d6fa7bd38c8f02c79))
- **ui**: collapsible sidebar and a full-window browser mode ([fc1c849](https://github.com/tools172/BrowserPilot/commit/fc1c849d1a8f92eb515d9d178a2823c12d5b46ab))
- default home page is Baidu (search too), sync docs ([cd2e58b](https://github.com/tools172/BrowserPilot/commit/cd2e58bd1af2c95fe7417a8b31a1cfc90a6d164e))
- CDP debug endpoint, NSIS packaging, and developer docs ([f3fa370](https://github.com/tools172/BrowserPilot/commit/f3fa370ee3287b442528e6aa1032edfe1e447c66))
- desktop agent driving an embedded browser ([c8c45da](https://github.com/tools172/BrowserPilot/commit/c8c45da083a2761069072fabbcf2aa9d4413b12a))

### 问题修复

- **dev**: make F5 / pnpm dev load the renderer reliably ([57d1551](https://github.com/tools172/BrowserPilot/commit/57d1551be4ec2ec9707b1e98b3dee5005dc2b71d))
- **chat**: make the message list scrollable again ([5d243b7](https://github.com/tools172/BrowserPilot/commit/5d243b714dde1ac3bb7ad501375c288de48e6be8))
- **llm**: correct DeepSeek defaults and disable thinking mode ([8b24ca6](https://github.com/tools172/BrowserPilot/commit/8b24ca61196a40b2be4ca410f599b8842ffd0ff6))
- **llm**: use the Chromium network stack for model requests ([420d10b](https://github.com/tools172/BrowserPilot/commit/420d10b25aa9ca40864e7cf3c793e53ac98706b0))
- **settings**: back up settings.json and restore it when missing ([9ad0c19](https://github.com/tools172/BrowserPilot/commit/9ad0c19b29be4b46b798929a7492229d407cd0a3))
- **settings**: dialog closes only via ✕ / save / cancel ([ba6c280](https://github.com/tools172/BrowserPilot/commit/ba6c280c1df000f79b2e082e25f761fb303bc93e))

### 安全

- **browser**: deny page permission requests by default ([a25f810](https://github.com/tools172/BrowserPilot/commit/a25f8101db371f3229062e7207b830368a0bed51))
- **cdp**: packaged builds never expose the DevTools endpoint ([eae1383](https://github.com/tools172/BrowserPilot/commit/eae1383e4cb4ddeceb1956792e4410bf5764991f))

### 文档

- cover the file picker, the turn budget and observable actions ([00f2b2d](https://github.com/tools172/BrowserPilot/commit/00f2b2d6664afbe38573c7b406a767cc82fe546f))

### 持续集成

- add GitHub Actions CI/CD with protected main, tag releases and auto changelog ([e610340](https://github.com/tools172/BrowserPilot/commit/e6103406b7c89ac466c1cae7033a5842f3059191))
