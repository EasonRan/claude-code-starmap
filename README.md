# Claude Code Starmap · Claude Code 工作星图

Watch your Claude Code agents work, live, as a 3D galaxy.
Every tool call flies out as a light arc and its result flows back. Subagents orbit their parent, and memory reads ripple along linked notes.
**Wasted steps glow orange**, so you can see where an agent is going in circles.

把 Claude Code 干活的过程实时画成一片 3D 星系。
每调用一次工具，就有一道光飞出去，结果再流回来。子任务绕着主对话转；读一条记忆时，光会顺着相关记忆一路亮过去。
**原地打转的步骤会变成橙色**，一眼就能看出它在哪儿浪费时间。

> Unofficial community tool. Not affiliated with Anthropic.
> 非官方社区小工具，与 Anthropic 无关。

![Claude Code Starmap](docs/screenshot-en.png)

---

## Quick start · 快速开始

```bash
git clone <this repo>
cd claude-code-starmap
npm install
npm start
```

Then open **http://localhost:4321**, and keep Claude Code working in another window.
然后打开 **http://localhost:4321**，另开一个窗口让 Claude Code 正常干活就行。

No Claude Code history yet, or just want a look first? Run the demo, which writes fake agent activity into a temp folder and never touches your real `~/.claude`:
还没用 Claude Code 干过活，或者只想先看看效果？跑演示模式就行。它把假的干活数据写进一个临时文件夹，不碰你真实的 `~/.claude`：

```bash
npm run demo
```

Add `?lang=zh` or `?lang=en` to the URL to switch language.
在网址后面加 `?lang=zh` 或 `?lang=en` 可以切换语言。

<img src="docs/screenshot-zh.png" alt="中文界面" width="720">

Requirements: Node 18+, and a WebGL-capable browser (Chrome / Edge / Safari / Firefox).
要求：Node 18 以上，浏览器支持 WebGL（Chrome、Edge、Safari、Firefox 都可以）。

## What you see · 能看到什么

| On screen 画面 | Meaning 含义 |
|---|---|
| Bright dot with a ring 带圈的亮点 | A Claude Code session 一个对话 |
| Small dots orbiting it 绕着转的小点 | Its subagents 它派出的子任务 |
| Arc flying out → thinner arc back 飞出的光弧和回流 | A tool call → its result (thicker = more output) 一次工具调用和它的结果（回来的内容越多，光越粗） |
| Beads spiralling around a session 对话身边的一圈珠子 | Its recent steps; the blinking one is still running 最近的每一步，闪的那颗还在跑 |
| **Orange** beads / arcs **橙色**珠子和光弧 | Wasted steps (see below) 冗杂的步骤（见下） |
| Red beads 红色珠子 | Tool errors 工具报错 |
| Clusters 星团 | Your workspaces (each folder you run Claude in) 你的工作区（每个跑过 Claude 的文件夹） |
| Central spiral 中心旋臂 | Your memory (see below) 你的记忆（见下） |
| Bottom-left panel 左下角面板 | Step-by-step log of the session in focus, with a 10-minute activity bar 当前对话一步步在干什么，上面是最近 10 分钟的节奏柱 |

**Click a cluster** to see its memory, lessons and docs, and recent work. Click a memory to read it, and the light follows its `[[links]]`.
**Click a session** (in the left list or in space) to see its recent conversation, plus a summary of where it went in circles.

**点星团**能看到这个项目的记忆、沉淀的经验和最近的活。点一条记忆可以展开内容，光会顺着它的 `[[链接]]` 流过去。
**点对话**（左边列表或画面里都行）能看到最近的聊天记录，顶上会列出它在哪些地方原地打转。

## Your memory · 连上你自己的记忆

It reads your own memory automatically, with no setup:
不用设置，装好就会自动读你自己的记忆：

- Claude Code auto-memory · Claude Code 自动记下的记忆：`~/.claude/projects/*/memory/*.md`
- Your instructions · 你写给 Claude 的规矩：`~/.claude/CLAUDE.md` and each project's `CLAUDE.md`
- Optional · 可选：any folder of Markdown notes, such as an Obsidian vault, via `memoryDirs` in the config.
  任何一个放 Markdown 笔记的文件夹，比如 Obsidian 笔记库，在配置里写进 `memoryDirs` 就行。

`[[wiki links]]` between notes become lines in the galaxy. When Claude reads one, light flows along its links.
笔记之间的 `[[双链]]` 会画成星系里的连线。Claude 读到哪一条，光就顺着它的链接流过去。

```json
{ "memoryDirs": ["~/Documents/MyVault"] }
```

## Waste detector · 冗杂检测

| Tag 标签 | Rule 判断规则 |
|---|---|
| re-read 重复读 | Same file and range read again with no edit to it in between (30 min) 同一个文件、同一段又读一遍，中间没改过它（30 分钟内） |
| re-run 重复跑 | The exact same shell command again within 10 min 10 分钟内跑了一模一样的命令 |
| re-search 重复搜 | Same grep / web search / fetch / tool lookup again (30 min) 同样的搜索、抓取或查工具又来一遍（30 分钟内） |
| idle wait 干等 | `sleep` / polling 用 `sleep` 干等、反复轮询 |
| retry 出错重试 | Same tool called right after it failed 工具刚报错就原样再调一次 |

These rules are heuristics: a re-read can be legitimate, so treat the share of wasted steps as a signal, not a verdict.
The bottom-left panel shows the waste rate for the session in focus; the left list shows it once a session passes 5%.

这些规则是经验判断，有时重复读也是必要的，所以冗杂比例当作提醒看就好，不是定论。
左下角面板显示当前对话的冗杂比例，左边列表里超过 5% 才会标出来。

## Privacy · 隐私

- **Read-only.** It reads `~/.claude/projects/**/*.jsonl` (only the last 256 KB, then only new bytes), your memory `.md` files, and the *names* of files in your workspaces. It never writes to Claude's files.
- **Local only.** The server binds to `127.0.0.1` and refuses requests addressed to any other host name. Nothing is sent anywhere, and no analytics are collected.
- **No tokens used.** It only reads log files; it does not call any model.

- **只读。** 只读 `~/.claude/projects/**/*.jsonl`（每个文件只读最后 256 KB，之后只读新增的部分）、记忆 `.md` 文件，以及工作区里的文件**名**，从不写 Claude 的文件。
- **只在本机。** 服务只监听 `127.0.0.1`，发给其他主机名的请求一律拒绝。不往外发任何东西，也没有统计。
- **不耗 token。** 它只读日志文件，不调用任何模型。

## Config (optional) · 配置（可选）

With no config, each workspace becomes one cluster. To split one big workspace into topics, rename things or change the language, copy `starmap.config.example.json` to `~/.config/claude-code-starmap/config.json` (or `./starmap.config.json`, or set `STARMAP_CONFIG=/path`).

不配置时，每个工作区就是一个星团。想把一个大工作区按主题拆成几团、改名字或换语言，就把 `starmap.config.example.json` 复制到 `~/.config/claude-code-starmap/config.json`（也可以放在 `./starmap.config.json`，或者用 `STARMAP_CONFIG=/路径` 指定）。

| Key | Default | |
|---|---|---|
| `lang` | browser language | `zh` or `en` |
| `title` | Claude Code Starmap | page title |
| `port` | 4321 | also `PORT=` env |
| `projects` | all | folder names under `~/.claude/projects` to watch |
| `topics` | one per workspace | `[[id, name, regex], …]`, where the regex matches file paths and commands |
| `docRoots` | whole workspace | subfolders to scan in topic mode |
| `activeHours` | 2 | how far back to load sessions |
| `maxWorkspaces` | 10 | most recently active workspaces |
| `maxFilesPerWorkspace` | 2500 | file stars per cluster |
| `memoryDirs` | none | extra folders of `.md` notes to show as memory (e.g. an Obsidian vault) |
| `experienceRegex` | docs / notes / README / CLAUDE.md … | what counts as “lessons” in the cluster panel |

## Controls · 操作

Drag to orbit · right-drag to pan · scroll to fly toward the cursor · WASD / QE to move (Shift = faster) · double-click empty space to return to the auto camera.
When you are idle, the camera follows whichever agent is busy and switches only when it pauses.

左键拖动旋转 · 右键拖动平移 · 滚轮朝鼠标位置飞进去 · WASD / QE 移动（按住 Shift 更快）· 双击空白回到自动镜头。
你不操作时，镜头会自动盯着正在干活的那个对话，等它停下来才换。

## License

MIT
