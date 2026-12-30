<p align="center">
  <img width="96" height="96" alt="VibeBoss" src="assets/readme/vibeboss-icon.png">
</p>

<h1 align="center">VibeBoss</h1>

<p align="center">An agent workspace built for office work, made for product managers, operators and other non-engineers.<br>You talk to one lead agent; it puts Claude, GPT, Gemini and Doubao to work and brings the results back. Lark (Feishu) to-dos and meetings, a local knowledge base and project memory all live in the same window.</p>

<p align="center">
  <a href="https://vibeboss.io"><b>Website</b></a> ·
  <a href="#getting-started"><b>Getting started</b></a> ·
  <a href="#what-it-does">Features</a> ·
  <a href="#one-lead-agent-one-team">Multi-agent</a> ·
  <a href="#today-lark-to-dos-meetings-and-daily-insights">Lark to-dos</a> ·
  <a href="#local-knowledge-base">Knowledge base</a> ·
  <a href="#memory-that-follows-the-project">Memory</a> ·
  <a href="#privacy-and-accounts">Privacy</a> ·
  <a href="README.md">中文</a>
</p>

<p align="center">
  <a href="https://vibeboss.io"><img src="https://img.shields.io/badge/website-vibeboss.io-7C3AED?style=flat-square" alt="Website vibeboss.io"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%2B%20Windows-16A34A?style=flat-square" alt="macOS and Windows">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-475569?style=flat-square" alt="MIT license"></a>
</p>

<p align="center"><img width="100%" alt="VibeBoss app screenshot" src="assets/readme/app-screenshot.png"></p>

> VibeBoss is built with Chinese users in mind: the Today page and Doubao features work with Lark (Feishu). Multi-agent teams, the knowledge base and project memory work with any of the supported agents.

## What it does

|                                             |                                                                                                                                                                                                                      |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🧭 **One lead agent, a whole team**         | You only deal with the lead. It splits tasks according to team rules you write in plain language, hands them to the right agents and collects the results. When a model gets better, make it the lead in one click.  |
| 📅 **Lark to-dos, meetings, insights**      | Doubao reads your Lark chats on a schedule, pulls out what needs your action, groups it by project and keeps following up. Meetings come from your system calendar, and a work insight report arrives every morning. |
| 📚 **Local knowledge base**                 | Drop files into a folder and they get named and filed automatically, with versions of the same document grouped together. Tick it in the chat and agents check your material before answering.                       |
| 🧠 **Memory follows the project**           | Each project has one memory shared by every agent: status, decisions, conventions and tasks. Hand the work to another agent and you don't have to explain the background again.                                      |
| 🇨🇳 **Built for Chinese users**              | Supports the Doubao agent, which reads your own Lark after a QR-code login. The UI defaults to Chinese and chat titles follow the language you write in.                                                             |
| 🧰 **Skills**                               | Browse the Developer Community for writing, UI design, video and Lark skills. Choose which agents to install them for.                                                                                               |
| 🧩 **Skills, MCP and plugins in one place** | See what every agent has installed on one page, roughly how much context it takes, and switch off what you don't need.                                                                                               |

## Who it's for

VibeBoss is made for people who don't write code: product managers, operators and anyone whose work is documents, follow-ups and decisions. It started as a tool for product managers and has grown into a personal office assistant: writing proposals, building demos, following up on Lark, organizing documents. You never need the command line or each agent's flags; developer-only settings are tucked away.

## One lead agent, one team

<p align="center"><img width="100%" alt="Usual multi-agent usage compared with VibeBoss's lead-agent delegation" src="assets/readme/collaboration-v2.png"></p>

On the Team page, pick a **lead** and a few **members**. Each member has its own name, agent, model and reasoning effort. From then on you only talk to the lead. It splits the work, prepares context, delegates and summarizes, so you never copy and paste between windows.

- **Each model where it's strongest**: for example Claude for proposals and frontend, GPT for backend, Gemini for review. Having a different model review the work also catches mistakes a model can't see in its own output.
- **Rules in plain language**: write down who handles what and how work is accepted. No fixed workflow to build. If you're not sure how to write it, describe your idea and let an agent draft it.
- **Swap the lead anytime**: when another model is ahead, make it the lead on the Team page and the lead rules follow automatically.
- **Swap members without rewriting rules**: rules refer to members as `@name`. If a member moves to a different agent or model, `@name` points to the new one.
- **No endless sub-delegation**: every member is told to do the task it was given and not delegate further.

Team rules look like this:

> Send big proposals to @reviewer first, with only the user's own words and the necessary background. Frontend goes to @frontend, larger backend work to @backend; you define the interfaces and acceptance criteria.

When comparing design drafts, demos from the lead and members appear side by side in the Demo panel on the right, up to 3 per round, and you can circle the parts you want changed directly on them.

## Today: Lark to-dos, meetings and daily insights

<p align="center"><img width="100%" alt="Doubao reads Lark and turns it into to-dos and insights; meetings come from the system calendar" src="assets/readme/today.png"></p>

The Today page in the sidebar gathers everything for the day under three tabs.

**To-dos**

- At times you choose (08:30 every day by default), Doubao reads your pinned Lark chats, messages that @mention you and direct messages, pulls out what needs your action and groups it by project. You can also run it anytime.
- Each to-do comes with a short summary: the background, what you need to do, who is waiting and the deadline. The original messages are folded underneath and link back to Lark.
- New messages about the same matter attach to the existing to-do. A finished item that gets new activity reopens and is marked.
- Priority has three levels: important, normal and no action needed. Write your current focus in plain language under Goals and Principles and it ranks by that. Your own edits to priority and project are remembered for the next run.
- Mac Reminders merge into the same list, with completion synced both ways. Finished to-dos are archived after 30 days and stay searchable for weekly and monthly reports.

**Meetings**

Reads every account in your system calendar (Lark events show up once synced to the calendar), with day, week and month views, attendees and one-click video join.

**Work insights**

Every workday at 09:00, Doubao writes a report in a fixed format: what to watch today, who is waiting on you, what needs attention, progress related to you and what you finished yesterday. Every item links to its source and can be acted on directly. Groups it couldn't read are listed at the end.

> Meetings and reminders come from the Mac's built-in Calendar and Reminders.

## Local knowledge base

<p align="center"><img width="100%" alt="Loose files are named and filed into the knowledge base automatically; agents check it first when it's ticked in the chat" src="assets/readme/knowledge.png"></p>

The knowledge base is a plain folder on your computer (`~/VibeBoss/Knowledge` by default).

- **Organized automatically**: a small model names new files as topic-version-date and files them under the right category. Every run is logged and can be undone.
- **Versions together**: multiple versions of the same document are grouped, newest first.
- **Load it from the chat**: tick the knowledge base next to the input box, choose specific categories, or make it the project default. Agents check the index before answering.
- **Cloud libraries**: Lark folders and wiki spaces can be added as links and read by agents through their own MCP servers. A local knowledge base can also sync to a Lark folder.

## Memory that follows the project

<p align="center"><img width="100%" alt="Project memory is written by the lead and readable by all members; personal memory goes with every agent" src="assets/readme/memory.png"></p>

Each agent normally keeps its own memory that the others can't see. VibeBoss manages memory in two layers.

- **Project memory**: every project folder has a `.vibeboss-memory/` with status, decisions, conventions, tasks and archive. The lead writes it and every member can read it, so a new agent knows where the project stands and what has been decided. You can read and edit it in the Memory panel on the right; every change is recorded and can be undone.
- **Personal memory**: how you like to be addressed, your habits and preferences are written once and synced into every agent's rules file. The lead records new habits it notices during chats, and the first version can be generated from your chat history. Original files are backed up before writing.

## Skills

Choose skills in the Developer Community and install them for Claude, Codex or Antigravity. The built-in Create skill guide works offline. Configure Lark MCP under Skills, MCP & Plugins.

| Skill           | What it's for                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| PRD writing     | Questions an idea until it's clear, then writes a complete requirements document                      |
| Chinese writing | Writes and edits articles, docs, reviews and tutorials without the AI tone, and learns your own style |
| UI design suite | 6 skills: finding a style, clickable demos, production UI, review and fixes, extracting a style       |
| Video suite     | 5 skills: scripts, animation and editing, captions, translation, breaking down reference videos       |
| Lark skills     | 11 skills, read from the Lark CLI on your machine and installed                                       |
| Lark MCP        | Paste your own server URL and it's written into each agent's config                                   |

Skills with the same name as ones you already have are never overwritten.

## Skills, MCP and plugins in one place

<p align="center"><img width="100%" alt="Merged view of skills, MCP servers and plugins" src="assets/readme/capabilities.png"></p>

Skills, MCP servers and plugins from every agent are merged into one page. Each row shows which agents use it, and you can filter by shared, single-agent or mismatched versions.

The page also estimates how much context everything currently enabled takes, and flags it as high above 10% of the window. Every row has a toggle that writes back to that agent's own config, with a backup first so it can be undone.

<details>
<summary>More features</summary>

| Feature           | What it does                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| One-click sign-in | When an agent shows "Not authenticated", sign in from Settings; Doubao can be downloaded and installed in one click |
| Chats by project  | Two columns, projects and chats; chats can go into your own sections or move to another project                     |
| Context usage     | See how much context a chat has used and compact it in one click                                                    |
| Usage at a glance | Remaining quota for every provider in one place                                                                     |
| Network egress    | Follows the system proxy by default, or set your own                                                                |
| Auto update       | New versions are announced in the app and install with one click                                                    |

</details>

## Getting started

1. **Install**: download from the [website](https://vibeboss.io/download/) or [GitHub Releases](https://github.com/AKin-lvyifang/vibeboss/releases/latest). Use the `.dmg` on Mac (Apple silicon) and the `.exe` on Windows. The installers aren't signed by Apple or Microsoft, so the first launch is blocked once:
   - Mac says the app "is damaged" or "can't be verified": move VibeBoss to Applications, run `xattr -dr com.apple.quarantine /Applications/VibeBoss.app` in Terminal, then open it.
   - Windows says "Windows protected your PC": click "More info", then "Run anyway".
2. **Sign in to agents**: sign in to Claude, Codex and Antigravity in Settings, all with your own accounts. The Claude Code and Codex CLIs need to be installed first; VibeBoss downloads Antigravity for you.
3. **Add Doubao (for Lark to-dos)**: add Doubao Work under Agent providers and log in by scanning the QR code.
4. **Set up the team**: on the Team page, choose a lead, add a few members, write the team rules and click Sync.
5. **Start**: open a new chat and tell the lead what you want done.

## Privacy and accounts

- **Your accounts, your quota**: everyone signs in with their own accounts and uses their own quota. VibeBoss bundles no accounts, tokens or relay gateways.
- **Data stays on your machine**: chats, to-dos, reports, the knowledge base and memory are all stored locally, with no VibeBoss cloud service. Chat content goes only to the model provider you signed in to; Lark messages are read and organized by your own Doubao.
- **No AI data reporting**: we never report, inspect or store anything you send to AI.
- **Local files it changes**: Sync writes each agent's global rules file, and the toggles on the Skills page write that agent's config. Everything is backed up first.

<details>
<summary>Build it yourself</summary>

Requires Node 26 and [Vite+](https://viteplus.dev) (`vp`).

```bash
vp install
# Mac (Apple silicon)
VIBEBOSS_SKIP_APPLE_SPEECH=true node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64
```

The Windows installer is built by the "VibeBoss Windows" workflow in GitHub Actions.

</details>

## License and acknowledgements

VibeBoss is open source under the [MIT license](LICENSE).

VibeBoss is built on [T3 Code](https://github.com/pingdotgg/t3code) (MIT) and keeps merging its updates. It is an independent, unofficial derivative and is not affiliated with the T3 team. Thanks to the T3 team for open-sourcing such a solid multi-agent foundation; the original authors' copyright notice is kept in the license.
