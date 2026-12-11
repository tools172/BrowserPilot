# 10 · CI / CD

> 目标：`main` 永远可发布；所有改动经过 `dev` 和 CI；打一个 `vX.Y.Z` tag 就自动出三平台安装包 + Release Notes。

相关文件：

| 文件 | 作用 |
| --- | --- |
| [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) | 日常 CI：类型检查、构建、三平台构建、PR 来源校验 |
| [`.github/workflows/release.yml`](../../.github/workflows/release.yml) | tag 发布：校验 → 三平台打包 → GitHub Release → 同步 CHANGELOG |
| [`scripts/changelog.mjs`](../../scripts/changelog.mjs) | 按 Conventional Commits 生成 CHANGELOG / Release Notes（零依赖） |
| [`scripts/release.mjs`](../../scripts/release.mjs) | 版本号 bump、打 tag 的辅助脚本 |
| [`electron-builder.yml`](../../electron-builder.yml) | 三平台打包配置 |

---

## 1. 分支模型

```
feature/xxx ──┐
fix/xxx ──────┼──> dev ──PR(CI 通过)──> main ──tag vX.Y.Z──> GitHub Release
docs/xxx ─────┘        ▲                    │
                       └──── changelog 同步 ─┘（release 工作流自动提交）
```

| 分支 | 谁能推 | 规则 |
| --- | --- | --- |
| `main` | 只能通过 PR | 受保护：禁止直接 push / 强推 / 删除；必需检查通过才可合并；只接受来自 `dev` 的 PR |
| `dev` | 维护者直接 push | 日常集成分支，不设保护；小改动直接推，大改动先开功能分支再合入 |
| `feature/*` 等 | 任意 | 从 `dev` 切出，合回 `dev` 后再统一发 PR 到 `main` |

**为什么不让功能分支直接 PR 到 main**：main 只保留"可发布状态"，`dev` 是唯一的集成点。
这样 tag 打在 main 上时，版本号、CHANGELOG、代码三者天然一致；也避免多个功能分支互相覆盖。

> 紧急修复也走同样的两条腿：从 `dev` 切 `hotfix/xxx` → 合回 `dev` → `dev` PR 到 `main`。
> 如果确实需要绕过，只能由管理员临时修改分支保护，改完记得改回来。

---

## 2. 提交信息规范

CHANGELOG 和 Release Notes 完全由提交信息生成，所以**提交信息就是发布说明**。格式：

```
<type>(<scope>)!: <subject>

<可选 body>

BREAKING CHANGE: <可选，破坏性变更说明>
```

| type | 进入 CHANGELOG 的哪一节 | 说明 |
| --- | --- | --- |
| `feat` | 新功能 | 用户可感知的新能力 |
| `fix` | 问题修复 | 缺陷修复 |
| `security` | 安全 | 权限、注入、敏感信息等 |
| `perf` | 性能优化 | |
| `refactor` | 重构 | 行为不变 |
| `docs` | 文档 | |
| `build` | 构建 | 依赖、打包配置 |
| `ci` | 持续集成 | 工作流本身 |
| `test` | 测试 | |
| `style` | 代码样式 | 格式化，无逻辑变化 |
| `revert` | 回滚 | |
| `chore` | 不显示 | `chore(release)`、`chore(changelog)` 等内部维护 |

约定：

- `scope` 可选，用模块名（`ui` / `agent` / `browser` / `llm` / `dev` …）。
- 破坏性变更在 type 后加 `!`（`feat!: remove the legacy ipc channel`），或在 body 里写 `BREAKING CHANGE: ...`；
  它会单独出现在 Release Notes 最前面的「⚠ 破坏性变更」一节。
- `chore` 不进入 CHANGELOG；但带 `!` 或 `BREAKING CHANGE:` 的 `chore` 仍会出现在破坏性变更里。
- 不符合约定式格式的提交不会丢，会落到「其他变更」，但**建议避免**。

检查最近提交是否符合格式：

```bash
git log --oneline -20
```

---

## 3. CI 工作流（`ci.yml`）

触发条件：

| 事件 | 范围 |
| --- | --- |
| `push` | `dev` |
| `pull_request` | 目标分支为 `main` |
| `workflow_dispatch` | 手动 |

任务与必需检查：

| 检查名 | 运行环境 | 内容 |
| --- | --- | --- |
| `verify` | ubuntu-latest | `pnpm install --frozen-lockfile` → `pnpm typecheck` → `pnpm build` → changelog 生成器冒烟测试 |
| `build (ubuntu-latest)` | ubuntu-latest | 安装 + 构建 |
| `build (windows-latest)` | windows-latest | 安装 + 构建 |
| `build (macos-latest)` | macos-latest | 安装 + 构建 |
| `pr-source-guard` | ubuntu-latest | PR 来源必须是 `dev`，否则失败 |

这几个名字就是 main 分支保护里的**必需检查**。增删 job 或改矩阵时，必须同步更新分支保护配置（见第 4 节），
否则 PR 会一直卡在 "Expected — Waiting for status to be reported"。

CI 里刻意**不做**的事：

- 不跑 GUI 冒烟测试（runner 没有显示器）。要验证界面请用开发机上的 `pnpm dev` + `pnpm cdp`。
- 不签名、不发布安装包（那是 `release.yml` 的事），CI 只验证能构建。

依赖版本：

- Node 22（`package.json` 的 `engines` 要求 ≥22）。
- pnpm 版本由工作流里的 `pnpm/action-setup@v4`（`version: 12.14.0`）固定，本地请保持一致。
- lockfile 是 pnpm 9 格式（`lockfileVersion: '9.0'`），改依赖后必须提交 `pnpm-lock.yaml`，否则 `--frozen-lockfile` 会失败。
- **不要**在 `package.json` 里加 `packageManager` 字段：pnpm 12 会把 pnpm 自身写进 lockfile（`packageManagerDependencies`），
  让 lockfile 平白多出一大段，且容易在不同 pnpm 版本间反复改写。

---

## 4. 分支保护（`main`）

仓库设置 → Branches → Branch protection rules（或 Rulesets）里，`main` 的规则是：

| 设置 | 值 | 原因 |
| --- | --- | --- |
| Require a pull request before merging | ✅ | 禁止直接 push |
| Required approvals | `0` | 个人项目：PR 本身就是关卡，避免自己无法合并自己的 PR |
| Dismiss stale pull request approvals | ✅ | 有新提交时旧批准作废（当前批准数为 0，保留此项为将来协作准备） |
| Require status checks to pass | ✅ | 见下方检查名 |
| Require branches to be up to date before merging | ✅ | 合并前必须与 main 同步，避免"CI 过了但合并后坏了" |
| Require conversation resolution | ✅ | 未解决的 review 评论阻止合并 |
| Enforce for administrators | ✅ | 管理员也不能直接 push，规则才有意义 |
| Allow force pushes | ❌ | |
| Allow deletions | ❌ | |
| Require linear history | ❌ | 保留 merge commit，`dev` 的每个提交都留在 main 历史里，CHANGELOG 才能按提交粒度生成 |

必需检查（contexts）：

```
pr-source-guard
verify
build (ubuntu-latest)
build (windows-latest)
build (macos-latest)
```

合并方式：**Create a merge commit**（不要 squash）。squash 会把整个 dev 压成一个提交，
main 的提交历史和 CHANGELOG 都会失真。

用 `gh` 查看/修改（需要仓库管理员权限）：

```bash
# 查看
gh api repos/tools172/BrowserPilot/branches/main/protection

# 修改必需检查（示例：只改 contexts，其余字段需按当前值一并提交）
gh api --method PUT repos/tools172/BrowserPilot/branches/main/protection \
  --input protection.json
```

`protection.json` 的结构与 GitHub REST API
[Update branch protection](https://docs.github.com/rest/branches/branch-protection#update-branch-protection) 一致。

> 分支保护不会阻止 **tag**。打 tag 是发布流程的一部分，仍然由维护者在本地执行。

---

## 5. 发布流程

### 5.1 版本号规则

语义化版本 `MAJOR.MINOR.PATCH`，与 `package.json` 的 `version` 严格一致：

- 破坏性变更 → `major`
- 新功能 → `minor`
- 修 bug / 文档 / 内部调整 → `patch`

### 5.2 一次完整发布

```bash
# 1) 在 dev 上准备版本（自动改 package.json + 重新生成 CHANGELOG + 提交）
git checkout dev
git pull origin dev
pnpm release minor            # 或 patch / major / 0.2.0

# 2) 推送并开 PR（dev -> main）
git push origin dev
# 在 GitHub 上创建 Pull Request：base=main, compare=dev
# 等 CI 全部通过（pr-source-guard + verify + 三个 build），然后 Create a merge commit

# 3) 合并后，在 main 上打 tag
git checkout main
git pull origin main
pnpm release --tag-only       # 读取 package.json 版本，创建 annotated tag v0.2.0

# 4) 推送 tag，触发 Release
git push origin v0.2.0
```

`pnpm release` 支持 `--dry-run` 先看要改什么、`--push` 自动推送当前分支。

### 5.3 Release 工作流做了什么

1. **validate**：tag 必须匹配 `vX.Y.Z`（可带预发布后缀），必须等于 `package.json` 版本，且提交必须是 `main` 的祖先。
2. **build**：Windows / macOS / Linux 三个 runner 并行执行 `pnpm build` + `electron-builder --publish never`。
3. **publish**：下载三平台产物 → 用 `scripts/changelog.mjs --version <tag> --notes` 生成正文 → 生成 `SHA256SUMS.txt` → `gh release create`。
   - 只上传三个平台的安装包与 `SHA256SUMS.txt`；`.blockmap`、`latest*.yml` 等 electron-updater 元数据不上传。
   - 重复推送同一个 tag（或重跑工作流）时会改为更新已有 Release 的资产与正文，不会报错中断。
   - 预发布 tag（如 `v0.3.0-beta.1`）自动标记为 Pre-release。
4. **changelog-sync**：把重新生成的 `CHANGELOG.md` 以 `chore(changelog): sync vX.Y.Z [skip ci]` 提交回 `dev`。
   这一步是 best-effort：即使失败，Release 也已经发布，不会回滚。

产物命名（`electron-builder.yml`）：

| 平台 | 产物 |
| --- | --- |
| Windows | `BrowserPilot-<version>-windows-x64-setup.exe`（NSIS） |
| macOS | `BrowserPilot-<version>-macos-<arch>.dmg` |
| Linux | `BrowserPilot-<version>-linux-x86_64.AppImage` |

应用内的更新检查直接读取**同一个 Release**（GitHub `/releases/latest`），并按平台/架构从 assets 里挑安装包：

- Release 必须带上面对应平台的安装包；只有 `SHA256SUMS.txt` 时，更新弹窗会退化成"打开发布页"。
- 预发布 tag（`v0.3.0-beta.1`）是 Pre-release，不会成为 `latest`，稳定版用户不会被提示升级到 beta。
- 既然版本号来自 `package.json` / tag，**发布前必须按 5.2 的顺序改版本**；`release` 工作流会校验两者一致。

### 5.4 当前没有代码签名

| 平台 | 现状 | 影响 |
| --- | --- | --- |
| Windows | 未签名 | SmartScreen 提示"未知发布者" |
| macOS | 未签名（`CSC_IDENTITY_AUTO_DISCOVERY=false`） | 首次打开需右键 → 打开，或 `xattr -dr com.apple.quarantine` |

要接入签名时，在仓库 Secrets 里配置证书，并按 electron-builder 文档把它映射到工作流环境变量
（Windows：`CSC_LINK` / `CSC_KEY_PASSWORD`；macOS：`CSC_LINK` / `CSC_KEY_PASSWORD` + 公证的 `APPLE_ID` /
`APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`）。工作流目前没有强制签名，配置好后自动生效。

---

## 6. CHANGELOG 生成

### 6.1 规则

- 已发布版本按 **tag** 切分；最新 tag 之后的提交归入 `## [Unreleased]`。
- 每个版本按 type 分节（新功能 / 问题修复 / 安全 / …），破坏性变更单独置顶。
- 每条记录带短 hash 与 GitHub 提交链接；每个版本带与上一个 tag 的对比链接。
- 提交信息里没有 `type:` 前缀的，归入「其他变更」。

### 6.2 本地命令

```bash
pnpm changelog          # 重新生成并写入 CHANGELOG.md
pnpm changelog:check    # 校验 CHANGELOG.md 是否与提交历史一致（不一致时退出码 1）
```

生成器不依赖任何第三方包，只调用 `git`。CI 的 `verify` 会跑一次生成器冒烟测试，防止脚本本身坏掉。

### 6.3 什么时候更新

- **日常开发**：不需要手动改 `CHANGELOG.md`。
- **发版时**：`pnpm release` 会自动重新生成并随版本提交。
- **发布后**：`release.yml` 的 `changelog-sync` 会把 tag 对应的正式版本小节补进 `dev` 的 `CHANGELOG.md`。

如果 `changelog:check` 报不一致，通常是：刚合并/刚打 tag 但还没跑同步，或者手工改过 `CHANGELOG.md`。
重新跑 `pnpm changelog` 即可，不要手工编辑生成区。

### 6.4 为什么不用 git-cliff / conventional-changelog

- `git-cliff` 需要额外下载二进制；`conventional-changelog` 需要新增一堆依赖。
- 本项目只需要"按 type 分组 + 对比链接 + 破坏性变更"，一个 300 行的零依赖脚本足够，行为完全可控。
- 如果将来需要更复杂的能力（按作者、按 issue 关联、多模板），再换工具也不迟，输出格式是兼容 Keep a Changelog 的。

---

## 7. 权限与 Secrets

| 项 | 值 | 说明 |
| --- | --- | --- |
| Actions 默认 `GITHUB_TOKEN` 权限 | `read`（仓库设置） | 最小权限；需要写的 job 在 YAML 里显式声明 |
| `release.yml` 的 `publish` / `changelog-sync` | `contents: write` | 创建 Release、推送 CHANGELOG 同步提交 |
| 第三方 Actions | 官方 `actions/*` + `pnpm/action-setup` | 没有引入来源不明的 Action |
| 必需的 Secrets | 无 | 未签名构建不需要任何 Secret |

---

## 8. 常见问题

### tag 推上去了，Release 没触发

按顺序检查：

1. tag 是否匹配 `v*.*.*`？（`v1.0` 不会触发，`v1.0.0` 才会）
2. `package.json` 的 `version` 是否等于 tag 去掉 `v` 后的值？
3. tag 是否打在 `main` 上？（`git merge-base --is-ancestor <tag> origin/main`）
4. 仓库 Settings → Actions 是否允许运行工作流？
5. 如果是 fork 或从别的分支推 tag，`validate` 会失败，这是预期行为。

### PR 一直显示 "Expected — Waiting for status to be reported"

分支保护里配置的检查名和实际 job 名对不上。打开 Actions 最新运行，看 check 的确切名字
（矩阵 job 会带 `(os)` 后缀），然后更新分支保护的 contexts。

### `pnpm install --frozen-lockfile` 失败

本地改了依赖但没提交 `pnpm-lock.yaml`。执行 `pnpm install` 后把 lockfile 一起提交。

### macOS 安装包打不开

未签名导致的 Gatekeeper 拦截。右键 → 打开；或：

```bash
xattr -dr com.apple.quarantine /Applications/BrowserPilot.app
```

### CI 下载 Electron 很慢

GitHub runner 访问 GitHub Release 一般没问题；国内自建 runner 可设置
`ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR`（见 [07-packaging.md](07-packaging.md) 第 5 节）。

### 发布后 `dev` 上多了一个 bot 提交

这是 `changelog-sync` 的正常行为，提交信息是 `chore(changelog): sync vX.Y.Z [skip ci]`，
只改 `CHANGELOG.md`，下次 `git pull` 拉到即可。

### 需要手动重跑发布

在 Actions 里对 `Release` 运行点 "Re-run all jobs"；或把同一个 tag 删掉重推
（不推荐删 tag，重跑更安全）。

---

## 9. 本地核查命令

```bash
# 模拟 CI 的主干检查
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build

# changelog 与提交历史是否一致
pnpm changelog:check

# 看看下个版本的 Release Notes 长什么样
node scripts/changelog.mjs --version v0.1.0 --notes

# 确认 main 保护是否生效（应被拒绝）
git push origin main

# 查看工作流运行状态（需要 gh）
gh run list --limit 10
```
