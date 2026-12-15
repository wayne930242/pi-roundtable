import { ZH_TW_APP } from "./zh-tw-app.ts";
import { ZH_TW_BATCH } from "./zh-tw-batch.ts";
import { ZH_TW_CONNECTORS } from "./zh-tw-connectors.ts";
import { ZH_TW_KNIGHTS } from "./zh-tw-knights.ts";
import { ZH_TW_PEOPLE } from "./zh-tw-people.ts";
import { ZH_TW_SETTINGS } from "./zh-tw-settings.ts";
import { ZH_TW_WEBHOOKS } from "./zh-tw-webhooks.ts";

/** Built-in zh-TW wording keyed by the English source strings, a host's `presentation.messages` winning key by key; a class, part or palette is `character.<kind>.<id>`, what a class suits `character.jobs.<id>`. */
export const ZH_TW: Readonly<Record<string, string>> = {
	...ZH_TW_WEBHOOKS,
	...ZH_TW_APP,
	...ZH_TW_BATCH,
	...ZH_TW_KNIGHTS,
	...ZH_TW_SETTINGS,
	...ZH_TW_PEOPLE,
	...ZH_TW_CONNECTORS,
	// Task board
	"Task board": "任務板",
	"Back to task board": "回到任務板",
	"Blank task": "空白任務",
	"Search tasks, including past tasks": "搜尋任務，含過往",
	"Search tasks, including completed and archived":
		"搜尋任務，含已完成與已封存",
	"No matching tasks.": "找不到符合的任務。",
	"No tasks yet.": "還沒有任務。",
	"Set aside": "留待處理",
	"Past tasks": "過往任務",
	"View all {count} past tasks": "查看全部 {count} 個過往任務",
	"Untitled task": "未命名任務",
	"Task unavailable.": "無法查看這個任務。",
	"Task actions": "任務選單",
	"Select a task to see its conversations.": "選擇任務，查看對話。",
	"Rule: {name} · No conversation yet": "已指定守則「{name}」，還沒有對話",
	"No conversation yet": "還沒有對話",
	"Knight: {name}": "騎士：{name}",
	"Rule: {name}": "守則：{name}",
	"Assign rule": "指定守則",
	"Start knight": "啟動騎士",
	"Handoff summary": "交接摘要",
	"Previous assignments · Read-only": "先前的指派・唯讀",
	"New conversation": "另開對話",
	"Choose a conversation.": "請選擇對話。",
	"{count} chats · {date}": "{count} 段・{date}",
	"{count} conversation": "{count} 段對話",
	"{count} conversations": "{count} 段對話",
	"{count} message": "{count} 則訊息",
	"{count} messages": "{count} 則訊息",
	"Latest messages in “{title}”": "「{title}」最後幾則",
	"Continue “{title}”…": "接著「{title}」說…",
	"Viewing does not wake {name}. Send a message to resume this conversation.":
		"只是查看不會喚醒；送出訊息，{name}才會接著這段對話做。",
	"Wake and send": "喚醒並送出",
	"Message not sent. Your draft is here.": "訊息未送出，已保留草稿。",
	Paused: "暫停",
	"All paused": "都暫停",
	"Not started": "尚未開工",
	Unassigned: "未指派",
	Completed: "已完成",
};
