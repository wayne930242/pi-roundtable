/** The built-in zh-TW wording of the task column's row menus and their questions: part of `ZH_TW`, kept apart so the catalog stays within its size. */
export const ZH_TW_COLUMN: Readonly<Record<string, string>> = {
	"Pause all": "全部暫停",
	"Resume all": "全部繼續",
	Reassign: "改派",
	"End standing": "結束常駐",
	"End standing?": "要結束常駐嗎？",
	"Archive this conversation": "封存這段對話",
	"Archive this conversation with {name}?": "要封存和{name}的這段對話嗎？",
	"The conversation is archived. Memory and schedules are kept, and the next message begins a new one.":
		"這段對話會封存起來，記憶與排程保留，下一則訊息開始新的對話。",
	"Conversation archived.": "對話已封存。",
	"This cancels the {count} schedule of {name}.":
		"會取消{name}的 {count} 個排程。",
	"This cancels all {count} schedules of {name}.":
		"會取消{name}的全部 {count} 個排程。",
	"The conversation stays and moves to Recent conversations.":
		"對話保留，移到「最近對話」。",
	"The conversation stays and moves to Past and archived.":
		"對話保留，移到「過往與封存」。",
	"This marks “{name}” completed. A standing task cannot become an ordinary task again.":
		"會把「{name}」標為完成。常駐任務無法改回一般任務。",
	"This removes the {count} schedule of “{name}” and then marks the task completed. A standing task cannot become an ordinary task again.":
		"會移除「{name}」的 {count} 個排程，然後把任務標為完成。常駐任務無法改回一般任務。",
	"This removes all {count} schedules of “{name}” and then marks the task completed. A standing task cannot become an ordinary task again.":
		"會移除「{name}」的全部 {count} 個排程，然後把任務標為完成。常駐任務無法改回一般任務。",
	"Standing work ended.": "已結束常駐。",
	"Schedules paused.": "排程已暫停。",
	"Schedules resumed.": "排程已繼續。",
	"No schedule is running.": "目前沒有進行中的排程。",
	"No schedule is left here.": "這裡沒有排程了。",
	"Paused {done} of {total} schedules: {reason}":
		"只暫停了 {done}／{total} 個排程：{reason}",
	"Resumed {done} of {total} schedules: {reason}":
		"只繼續了 {done}／{total} 個排程：{reason}",
	"Cancelled {done} of {total} schedules. The rest are still set: {reason}":
		"只取消了 {done}／{total} 個排程，其餘仍保留：{reason}",
	"Removed {done} of {total} schedules. The task is not completed: {reason}":
		"只移除了 {done}／{total} 個排程，任務尚未完成：{reason}",
	"All schedules were removed, but the task is not completed: {reason}":
		"排程已全部移除，但任務尚未完成：{reason}",
	"Remove this schedule?": "要移除這個排程嗎？",
	"It will not run again, and it cannot be brought back.":
		"移除後不會再執行，也無法復原。",
	"“{name}” is removed for good. This cannot be undone.":
		"「{name}」會永久刪除，無法復原。",
	"The conversation with {name} from {when} is removed for good. This cannot be undone.":
		"和{name}在 {when} 的對話會永久刪除，無法復原。",
	"Deleted for good.": "已永久刪除。",
	"It is not there any more.": "這個項目已經不在了。",
	"The room still continues this conversation. Start it over first.":
		"這段對話還在進行，請先封存再刪除。",
	"The room has not finished starting over. Send it a message first, then try again.":
		"上一段對話還沒封存完成。請先傳一則訊息，再試一次。",
	"Something of this conversation is still running or waiting. Try again when it has ended.":
		"這段對話還有工作在進行或等待回覆，結束後再試一次。",
	"Something of this task is still running or waiting. Try again when it has ended.":
		"這項任務還有工作在進行或等待回覆，結束後再試一次。",
};
