# 个人记忆生成与整理

## 子功能

从历史对话生成，预览、放弃、写入、重新生成、版本冲突，手动和每日整理只追加。界面用临时数据和本地模拟 API。模型效果另用评测器验证。

## 入口

设置 → 记忆 → 个人记忆。配对后也能打开 `/settings/memory?tab=personal`。确认右上角是测试环境，整理模型是本地测试模型。

## 操作

1. 按主技能体检。参考[首次启动安装引导](first-run-guide.md)隔离 HOME、PATH 和数据目录。先运行 `mkdir -p "$qa/qa-project"`，用 `node apps/server/src/bin.ts project add --base-dir "$qa/state" "$qa/qa-project"` 注册。启动前在这个临时目录设置一个启用的 OpenAI 兼容文本生成器，地址指向本机随机端口。把个人记忆的 memoryApi 设成该生成器和测试模型。用 `vp run dev --home-dir "$qa/state" --no-seed`，核对日志里的 baseDir、端口和 PID，按 test-vibeboss-app 用独立隐私标签配对。
2. 在 Replay (dev) 会话中从网页输入「我是牙医，每个周六去观鸟。」。只用 CLI 建会话时，首条消息的 createdBy 可能是 agent。再用界面发一条，确认临时 statev2.sqlite 的 orchestration_v2_projection_messages 中有 role 和 payload_json.createdBy 均为 user 的消息。不要用真实账号发消息。
3. 模拟 API 的 /chat/completions 返回 choices[0].message.content，内容是 JSON 字符串，内层 transcription 也是 JSON 字符串。提取时按真实消息编号返回下列第一组，合并时返回第二组。先只返回各组第一项，重新生成时再返回两项。

   ```jsonl
   {"items":[{"kind":"stated","category":"background","topic":"dentist","line":"我是牙医。","evidence":[1]},{"kind":"stated","category":"habits","topic":"birdwatching","line":"每周六去观鸟。","evidence":[1]}]}
   {"language":"zh","items":[{"category":"background","id":"c1"},{"category":"habits","id":"c2"}]}
   ```

4. 点「从历史对话生成」。截图记录空白态、单条预览、放弃后的空白态。再次生成并写入，核对正文、记录、智能体规则预览文件和已读位置。已有正文后，每次点「重新生成」前先从界面发一条新消息，确认请求里只有新消息。点「重新生成」，展开「当前个人记忆」，上方两条、下方一条。切换「修改个人记忆前确认」，保存完成后旧预览和写入按钮应自动消失，旧预览不能覆盖原文。再次生成、写入，记录应恰好两次，作者均为 generate。
5. 每一步核对 `$qa/state/userdata/vibeboss/` 下 config.json 的 sharedRules、draftRevisions.memory，personal-memory.jsonl 的版本数和作者，personal-memory.meta.json 的 watermark，以及 preview/ 下的规则副本。预览期间不应写入，放弃不增加历史，已有正文时放弃就标已读，和每日整理开关无关，正文为空时不标。截图只存本地。关闭临时标签和自己记录 PID 的进程，核对端口释放。
6. 在仓库根执行下列测试，核对保护行不占条数、上限含换行、同一会话跨批去重、无来源条目丢弃和自动整理暂停。真实模型只在获得费用授权后按 evals/personal-memory/README.md 跑。保留逐项结果和模型原文，区分漏收、误收与判分器漏认同义句。

   ```sh
   vp test run apps/server/src/vibeboss/PersonalMemory*.test.ts apps/server/src/vibeboss/MemoryHistory.test.ts evals/personal-memory/run.test.ts apps/server/src/auth/RpcAuthorization.test.ts packages/contracts/src/vibebossTaste.test.ts apps/web/src/components/settings/MemorySettingsPanel.browser.test.tsx
   ```

## 容易出错

- 纯派活和纯规则分开验。本人连续用编号描述业务可以作为表达习惯的证据，要求助手分点回复不算。本人写的规则和派活也可以证明语言和领域，引用和粘贴除外。混合及纯规则样本可以有一条中文事实，不能夹带协作规则。
- 已有正文时，主动生成零条或与原文相同，watermark 和 lastTidyAt 都会更新，之后不再重读同一批。正文为空时两者不变，下次生成仍读全部历史。
- 自动整理启动后，写入、零条、失败都算一次，24 小时内不再自动运行。失败时 watermark 不变，下一次仍能读到这批消息。手动整理不受限制。
- 不要在真实数据上做生成或恢复测试。模拟接口只能证明预览和落盘流程。每日定时执行、只读账号及远程环境没有实测时单独标明。
