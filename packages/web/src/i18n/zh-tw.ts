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
	"Task title": "任務名稱",
	"Edit task": "編輯任務",
	"Task history": "任務歷程",
	"Update progress": "更新進度",
	Progress: "進度",
	Complete: "完成",
	Reopen: "重新開啟",
	Reopened: "已重新開啟",
	"Conversation {number}": "第 {number} 段對話",
	"Send the first message…": "輸入第一則訊息…",
	"Reopen and send": "重新開啟並送出",
	Handoff: "交接內容",
	"Could not load this conversation.": "無法讀取這段對話。",
	"Check the task before trying again.": "請先確認任務和對話內容，再試一次。",
	"This task changed. Check it before trying again.":
		"任務已更新，請確認內容後再試一次。",
	"Could not load tasks.": "無法讀取任務。",
	"Refresh tasks": "重新整理任務",
	"Back to task board": "回到任務板",
	"Back to {name}": "回到{name}",
	"Blank task": "空白任務",
	"New task": "新的工作",
	Assign: "指定",
	"What needs doing? (optional)": "要做什麼（可留空）",
	"For example: Draft the year-end survey questions":
		"例如：整理年終問卷的題目",
	"Handoff summary (optional)": "交接摘要（可留空）",
	"The new knight gets only this summary, not prior messages.":
		"新騎士只會收到這份交接摘要，看不到先前的對話。",
	"Which rule?": "用哪個守則",
	"Let {name} decide": "讓 {name} 決定",
	"Choose at start": "開工時再挑",
	"Choosing a rule does not start work. Start the knight or send the first message when you’re ready.":
		"選好守則後，工作不會自動開始。按「啟動騎士」或送出第一則訊息，騎士才會動手。",
	"That rule is no longer available. Choose another.":
		"這個守則已無法使用，請重新選擇。",
	"Check the task list before trying again. Your changes may already be saved.":
		"這次變更可能已經儲存。請先確認任務清單，再決定是否重試。",
	"Current assignment": "回到目前的指派",
	"First message draft": "尚未指定對話的首則草稿",
	"Restore draft": "將草稿帶入這段對話",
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
	"Foreign origin.": "請從本站送出請求。",
	"Invalid archive request.": "封存歷程請求的格式不正確。",
	"Invalid task request.": "任務請求的格式不正確。",
	"This task has changed. Reload it and try again.":
		"任務已更新，請重新載入後再試一次。",
	"The current task status does not allow this change.":
		"任務目前的狀態不允許這項變更。",
	"Task actions": "任務選單",
	"Select a task to see its conversations.": "選擇任務，查看對話。",
	"Rule: {name} · No conversation yet": "已指定守則「{name}」，還沒有對話",
	"No conversation yet": "還沒有對話",
	"Knight: {name}": "騎士：{name}",
	"Rule: {name}": "守則：{name}",
	"Assign rule": "指定守則",
	"Start knight": "啟動騎士",
	"Handoff summary": "交接摘要",
	"Task: ": "任務：",
	"Description: ": "說明：",
	"Handoff summary: ": "交接摘要：",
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
	"Check the conversation before trying again. If the message was not sent, you can use this draft.":
		"已保留草稿。請先查看對話，確認訊息未送出再重試。",
	Paused: "暫停",
	"All paused": "都暫停",
	"Not started": "尚未開工",
	Unassigned: "未指派",
	Completed: "已完成",
};
