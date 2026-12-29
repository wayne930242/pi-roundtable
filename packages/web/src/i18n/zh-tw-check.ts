/** The built-in zh-TW wording of the coordinator's look at a new task and of what its owner decides then: part of `ZH_TW`, kept apart so the catalog stays within its size. */
export const ZH_TW_CHECK: Readonly<Record<string, string>> = {
	"The coordinator": "協調騎士",
	Repeat: "重複執行",
	"Let {name} suggest": "由 {name} 挑",
	"Have {name} look at it": "交給 {name} 看過",
	"{name} looks for duplicates and drafts the handoff. No knight starts until you confirm it.":
		"{name} 會先查有沒有重複，再擬好交接文件。你確認之前，騎士不會開始。",
	"{name} reads what the note says and drafts the handoff. No knight starts until you confirm it.":
		"{name} 會讀這則筆記的內容，擬好交接文件。你確認之前，騎士不會開始。",
	"What you send goes to {name} first. No knight starts until you confirm the handoff.":
		"你送出的內容會先交給 {name} 看。你確認交接文件之前，騎士不會開始。",
	"Describe the task, references and deliverable.":
		"記下要做什麼、可用資料和希望交付的結果。",
	"Say what is to be done.": "請先寫下要做什麼。",
	"Choose when it is to run.": "請選好執行的時間。",
	"{name} is looking at it": "{name} 正在看",
	"It looks for duplicates and drafts the handoff. You can leave this page; no knight starts until you confirm.":
		"正在查有沒有重複，並擬交接文件。你可以先離開，確認之前騎士不會開始。",
	"The check did not finish": "沒有看完",
	"{name} is not there to look at it. Nothing was started.":
		"{name} 目前不在，沒辦法看。任務還沒開始。",
	"{name} ended without an answer. Nothing was started.":
		"{name} 這次沒有看出結果。任務還沒開始。",
	"Cancel this task": "取消這項任務",
	"Use this suggestion": "採用建議",
	"Write what the knight is to do.": "請寫下要騎士做什麼。",
	"Run it now?": "要現在執行嗎？",
	"Run it now": "現在執行",
	"New standing task": "新的常駐任務",
	"Confirm as a standing task": "確認常駐",
	"Confirm once to apply these changes. Cancelling archives the task.":
		"確認一次就會套用。取消會把任務封存。",
	"The task changed after this draft. Check the current handoff before using it.":
		"擬稿後任務已有變更，請先核對目前的交接文件與指派。",
};
