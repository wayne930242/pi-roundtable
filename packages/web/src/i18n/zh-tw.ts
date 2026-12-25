import { ZH_TW_APP } from "./zh-tw-app.ts";
import { ZH_TW_BATCH } from "./zh-tw-batch.ts";
import { ZH_TW_CONNECTORS } from "./zh-tw-connectors.ts";
import { ZH_TW_GUEST_PAGE } from "./zh-tw-guest-page.ts";
import { ZH_TW_KNIGHTS } from "./zh-tw-knights.ts";
import { ZH_TW_PEOPLE } from "./zh-tw-people.ts";
import { ZH_TW_POCKET } from "./zh-tw-pocket.ts";
import { ZH_TW_SETTINGS } from "./zh-tw-settings.ts";
import { ZH_TW_SPACE } from "./zh-tw-space.ts";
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
	...ZH_TW_POCKET,
	...ZH_TW_SPACE,
	...ZH_TW_GUEST_PAGE,
	"Knight roster": "騎士名單",
	"Helper templates": "小幫手範本",
	Memory: "記憶",
	"External connections": "連接外部",
	Personal: "我的",
	"Appearance, notifications and account": "外觀、通知與帳號",
	// The notebook's refusals
	"Expected a UUID.": "需要 UUID。",
	"The JSON request exceeds 400 KiB.": "JSON 請求超過 400 KiB。",
	"Expected UTF-8 JSON.": "需要 UTF-8 編碼的 JSON。",
	"Invalid pocket fields.": "筆記欄位無效。",
	"pinned must be a boolean.": "pinned 必須是 true 或 false。",
	"Invalid paper color.": "沒有這種紙色。",
	"Give a field to save.": "請給要儲存的欄位。",
	"Give the version of the note that was read.": "請給讀到的筆記版本。",
	"Give a whole body, or edits and a paragraph to add.":
		"請給整份內文，或只給要改的地方和要加的段落。",
	"Name a place or a note.": "請指定對話或筆記。",
	"Give the ids, and as=kept, undone or null.":
		"請給 ids，as 請用 kept、undone 或 null。",
	"Give the task a title.": "請給任務標題。",
	"Invalid pocket cursor.": "筆記的分頁位置無效。",
	"Use archived=0 or 1 and a limit from 1 to 100.":
		"archived 請用 0 或 1，limit 請用 1 到 100。",
	"Use a limit from 1 to 100.": "limit 請用 1 到 100。",
	"Name at most 100 notes.": "一次最多指定 100 則筆記。",
	"Use order=edited, created or title.":
		"order 請用 edited、created 或 title。",
	"That request ID already belongs to a different link.":
		"這個請求 ID 已經用在另一個連結上。",
	"That knight cannot be invited.": "這位騎士不能受邀。",
	"open must be a boolean.": "open 必須是 true 或 false。",
	// Campaign and standing to-dos
	"Back to completed to-dos": "回到已完成的待辦",
	"To-do for {title}": "{title}的待辦",
	"Result recorded by {name}": "{name}附結果勾選",
	"Created {date}": "{date} 登記",
	"Created by {name} · {date}": "{date} {name} 登記",
	"Assignment history": "指派歷程",
	"Assignment history unavailable.": "無法查看指派歷程。",
	"No assignments recorded.": "沒有指派紀錄。",
	"Load earlier assignments": "顯示較早的指派紀錄",
	"{name} assigned this to-do to {assignee} without waking them.":
		"{name}把這筆待辦指派給{assignee}，沒有喚醒騎士。",
	"{name} reassigned this to-do from {previous} to {assignee} without waking them.":
		"{name}把這筆待辦從{previous}改派給{assignee}，沒有喚醒騎士。",
	Entry: "登記",
	"Completed in campaign {number}": "在第 {number} 場完成",
	"Open source campaign {number}": "開啟原戰役・第 {number} 場",
	"Existing restrictions still apply": "原本的限制仍有效",
	"Completing a to-do does not grant approval or lift a hold on publishing.":
		"完成待辦不等於核准。若已交代「先別發」，發稿仍要等你決定。",
	"Search completed to-dos": "搜尋已完成的待辦",
	"Refresh to-dos": "重新整理待辦",
	"{count} to-do found · Newest first": "找到 {count} 筆・新的在前",
	"{count} to-dos found · Newest first": "找到 {count} 筆・新的在前",
	"No completed to-dos found.": "找不到已完成的待辦。",
	"Showing {count} to-do": "已顯示全部 {count} 筆",
	"Showing all {count} to-dos": "已顯示全部 {count} 筆",
	Discussion: "討論",
	"No comments yet": "尚無討論",
	"{count} comment": "{count} 則討論",
	"{count} comments": "{count} 則討論",
	Pending: "待處理",
	"Waiting for a reply": "等回覆",
	"Open to-dos for this campaign": "本場相關的未完待辦",
	"To-do board · Unfinished": "待辦板・未完成",
	"Only unfinished to-dos, not updates or notifications.":
		"只列未完成的待辦，不列動態和通知。",
	"New to-do": "新增待辦",
	"To-dos unavailable. Refresh to try again.":
		"無法查看待辦，請重新整理後再試。",
	"No unfinished to-dos.": "沒有未完成的待辦。",
	"Discuss this to-do…": "在這筆待辦討論…",
	"The turn may still be running. Stop it before starting again.":
		"騎士可能還在處理這筆待辦。請先停止，再重新開始。",
	"Only Start work wakes {name} for this to-do.":
		"按「開始處理」才會喚醒{name}處理這筆待辦。",
	"Post comment": "送出留言",
	"Start work": "開始處理",
	"To-do": "待辦",
	"Back to campaign {number}": "回到第 {number} 場",
	Assignee: "指派",
	"Change assignee": "更改指派",
	"Assign another knight before starting work.":
		"請先改派其他騎士，再開始工作。",
	"Assign another knight before starting a new campaign.":
		"要另開一場戰役，請先改派其他騎士。",
	"Choose another knight and save the draft before starting.":
		"請先改派其他騎士並存草稿，再按「開始」。",
	Change: "更換",
	Prerequisites: "前置",
	"{count} outstanding": "還有 {count} 件未完成",
	"{count} outstanding prerequisites": "還有 {count} 件未完成",
	"All satisfied": "已全部完成",
	"View recorded result": "查看已入帳的結果",
	"Message campaign {number}…": "在第 {number} 場說…",
	"Send to campaign {number}. Open a to-do to discuss it separately.":
		"送出會接著第 {number} 場。點一筆待辦，看它自己的討論。",
	"Assigning a to-do does not wake the knight. Only Start work does.":
		"指派和改派都不會喚醒騎士，按「開始處理」才會出勤。",
	"The knight gets only this to-do and its discussion, not the original conversation or files. The previous assignment no longer works.":
		"接手者只收到這筆待辦和討論串，不會帶過去原對話和附件。原先受派的騎士不能再用舊頁面勾選。",
	"Please choose a knight for to-do {id} on task {task}. Do not start work.":
		"請為任務 {task} 的待辦 {id} 安排騎士，先不要開工。",
	"There is an unsent draft in this chat. Finish it before preparing another.":
		"這段對話還有草稿，請先處理那份草稿。",
	"Currently assigned": "目前指派",
	"Draft only": "只擬草稿",
	"Prerequisites (optional)": "前置待辦（可不選）",
	"Review the draft in chat. Nothing is sent or assigned yet.":
		"請到對話裡確認草稿。目前尚未送出，也沒有改派。",
	"Review draft with {name}": "到 {name} 的對話確認草稿",
	"Add to-do": "加入待辦",
	"Reassign to {name}": "改派給{name}",
	"Original access rules apply": "依原權限查閱",
	"Started with the first comment": "第一則留言時建立",
	"Load earlier comments": "顯示較早的留言",
	"The first comment starts this discussion.":
		"第一則留言才會建立這筆待辦的討論串。",
	"Show {count} comment": "顯示 {count} 則留言",
	"Show all {count} comments": "顯示全部 {count} 則留言",
	"View discussion": "查看討論",
	"Check the to-do before trying again. Your change may already be saved.":
		"這次變更可能已儲存，請先確認待辦再重試。",
	"This to-do changed. Review it before trying again.":
		"待辦已更新，請確認內容後再試一次。",
	"Reassigned to {name} without waking them.":
		"你已改派給{name}，沒有喚醒騎士。",
	"The knight could not finish this turn. Check the to-do.":
		"騎士這次未能處理完，請查看待辦。",
	"The knight replied. Check the discussion and progress.":
		"騎士已回覆，請查看討論和進度。",
	"No matching turn was stopped. Check the to-do.":
		"沒有停止這次出勤，請確認待辦狀態。",
	// Standing requests
	"Standing request pending": "轉常駐申請處理中",
	"Standing request pending · Your decision": "等你確認轉常駐",
	"Standing request pending · Awaiting review": "轉常駐待查重",
	"Standing request": "轉常駐申請",
	"Request standing task": "申請轉常駐",
	"Retry request": "重送原申請",
	"This request already exists. Check its status.":
		"已有這份申請，請核對狀態。",
	"No matching request was found. You can retry the original request.":
		"沒查到這份申請。你可以重送原申請。",
	"Still pending. Review the request before deciding again.":
		"申請仍待決定，請核對內容後再操作。",
	"The request changed. Review it again.": "申請內容已變更，請重新檢視。",
	"Refresh requests": "重新整理申請",
	"Standing requests unavailable.": "無法讀取轉常駐申請。",
	"Your decision": "等你決定",
	"Awaiting review": "等待查重",
	"Requested by you": "你提出的申請",
	"Proposed by {name} via rt": "{name}透過 rt 提出",
	Reason: "理由",
	"Suggested schedule": "建議排程",
	"Future work": "後續工作",
	"Duplicate check by {name}": "{name} 查重",
	"Duplicate check": "查重",
	"Waiting for the coordinator’s check and draft.":
		"等待協調騎士查重並擬好長期職責。",
	"Review and confirm": "檢視並確認",
	"Keep as a regular task": "不轉",
	"Cancel request": "取消申請",
	"A request does not activate schedules, reassign work or merge tasks.":
		"申請不等於核准。確認前不啟用排程、不改指派，也不會合併任務。",
	"The requesting campaign can continue work but cannot close while items remain unfinished and the decision is pending.":
		"提出申請的戰役仍可處理受派工作。只要還有未完待辦，等你決定前就不收尾。",
	"Unfinished in the requesting campaign ({count})":
		"申請來源戰役的未完待辦 {count}",
	"To do": "待處理",
	"No unfinished items.": "沒有未完待辦。",
	"Make this a standing task": "轉為常駐任務",
	"Draft by {name} · Edit before confirming": "{name} 擬稿，確認前可以先修改",
	"The task changed after this draft. Check the current handoff before using it.":
		"擬稿後任務已有變更，請先核對目前的交接文件與指派。",
	"Ongoing responsibilities": "長期職責",
	"Schedule {number}": "排程 {number}",
	Frequency: "執行頻率",
	"Choose frequency": "選擇執行頻率",
	Once: "僅一次",
	Weekly: "每週",
	"Every few days": "每隔幾天",
	"Last weekday of each month": "每月最後一個指定的星期幾",
	"Time (HH:mm)": "執行時間（HH:mm）",
	"Day of the week": "星期幾",
	"Choose a weekday": "選擇星期幾",
	"Last {day} of each month": "每月最後一個{day}",
	"Start date": "開始日期",
	"Interval (1–365 days)": "間隔天數（1 至 365 天）",
	"Remove schedule {number}": "移除排程 {number}",
	"Add schedule": "新增排程",
	"Choose one campaign to carry over unfinished items":
		"轉接哪一場的未完待辦（選一場）",
	"Request origin": "申請來自這場",
	"{campaigns} is also open. Choose the source when you confirm.":
		"{campaigns}也還沒收尾，確認時再選要轉接哪一場。",
	"{campaigns} are also open. Choose the source when you confirm.":
		"{campaigns}也還沒收尾，確認時再選要轉接哪一場。",
	"No campaign is selected automatically based on recent messages.":
		"系統不依最近發言自動選。",
	"The original instructions stay with {campaigns}.":
		"原交辦仍保留在{campaigns}。",
	"{campaigns} keeps its own list.": "{campaigns}保留自己的臨時清單。",
	"{campaigns} keep their own lists.": "{campaigns}各自保留原本的臨時清單。",
	"{count} unfinished": "未完 {count}",
	"A different decision was recorded. Check this task.":
		"已記錄另一個決定，請核對這項任務。",
	"Back to request": "回到申請",
	"No open campaign. No items will move.": "沒有尚未收尾的戰役，不轉接待辦。",
	"That campaign closed. Review the request again.":
		"你選的戰役已收尾，請回到申請重新檢視。",
	"Campaign {number} · All unfinished items ({count})":
		"第 {number} 場的未完待辦全部轉入（{count} 件）",
	"All items still unfinished when you confirm keep their assignments, progress and dependencies. Completed results stay put.":
		"確認當下仍未完成的待辦，沿用原指派、進度和前置關係。已完成的結果留在原戰役。",
	"The new handoff starts next campaign. This won’t interrupt or repeat any work.":
		"原戰役不中斷、不重跑，下次出勤才用新版職責。",
	"Check decision": "查詢決定結果",
	"Confirm once to apply these changes. Cancelling ends this request only.":
		"確認一次就生效。取消只撤回這份申請，任務、待辦和排程都維持原狀。",
	"Confirm standing task": "確認轉常駐",
	"Standing task confirmed.": "已轉為常駐任務。",
	"Request submitted.": "已送出申請。",
	"The task stays as it was.": "任務維持原狀。",
	"Check the request. No change was sent again.":
		"請核對申請狀態，系統沒有重送。",
	"The suggested knight was replaced by another knight with the same name. Choose a different knight.":
		"原先建議的騎士已由另一位同名騎士取代，請改選其他騎士。",
	"Check the document, knight and schedule dates and times.":
		"請核對長期職責、指派的騎士、排程日期與時間。",
	// Campaign history
	"Task overview": "概要",
	Campaigns: "戰役",
	"Campaign {number}": "第 {number} 場",
	"{count} campaign": "已出勤 {count} 場",
	"{count} campaigns": "已出勤 {count} 場",
	"{count} campaign found · Newest first": "找到 {count} 場 · 新的在前",
	"{count} campaigns found · Newest first": "找到 {count} 場 · 新的在前",
	"Search campaigns": "搜尋戰役",
	"Include closing records": "含收尾紀錄",
	"Refresh campaigns": "重新整理戰役",
	"Load more campaigns": "顯示更多戰役",
	"No matching campaigns.": "找不到符合的戰役。",
	"Showing all {count} campaign": "已顯示全部 {count} 場",
	"Showing all {count} campaigns": "已顯示全部 {count} 場",
	"Campaigns unavailable. Refresh to try again.":
		"無法查看戰役，請重新整理後再試。",
	"Closing record": "收尾紀錄",
	Closed: "已收尾",
	"Not closed": "未收尾",
	"No closing record yet": "還沒有收尾紀錄",
	Result: "結果",
	Evidence: "依據",
	"Supporting evidence": "核對依據",
	Unfinished: "未完",
	"Unfinished work": "未完事項",
	"Submitted by {name} · Result recorded": "{name}提交 · 結果已入帳",
	"Ask about this campaign": "追問這場",
	"Run again with current data": "用最新資料再做一次",
	"Open campaign thread": "查看本場討論串",
	"Follow up in campaign {number} for existing evidence only. The work won’t run again.":
		"追問回到第 {number} 場，只說明已有的依據，不重跑。",
	"A new run starts campaign {next} with current data. Campaign {number} and its closing stay on file.":
		"再做一次會用最新資料另開第 {next} 場，第 {number} 場的結果和收尾紀錄都保留。",
	"Back to campaigns": "回到戰役列表",
	"What’s next": "接下來要",
	"Follow up in campaign {number}": "在第 {number} 場追問",
	"Do it again · New campaign": "再做一次 · 另開一場",
	"Ask about campaign {number}…": "追問第 {number} 場…",
	"What should the new campaign do?": "新的一場要做什麼？",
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
	"New chat": "新的對話",
	"Change template": "換範本",
	"What would you like {name} to do?": "想請{name}做什麼？",
	"Write the first message. The knight starts and the task appears on the board only when you send it.":
		"直接寫下第一句。送出後騎士才開始，這項任務才會出現在任務板。",
	"Leaving before you send won’t create an empty task.":
		"還沒送出就離開，不會留下空白任務。",
	"Choose a knight to start a conversation, or write a handoff for later.":
		"選一位騎士直接開始，或先寫交接文件留待以後。",
	"Start a conversation": "直接開始對話",
	"Open a blank chat. The knight starts when you send the first message.":
		"打開空白對話，送出第一句，騎士才開始。",
	"For later": "留待以後",
	"Write a handoff first": "先寫交接文件",
	"Describe the task, references and deliverable. Only Start sends it to the knight.":
		"記下要做什麼、可用資料和希望交付的結果，按「開始」才交給騎士。",
	"Handoff document": "交接文件",
	"Handoff document (editable)": "交接文件（可修改）",
	"What needs doing?": "要做什麼",
	"References (names only, no change to file access)":
		"可用資料（只列名稱，不變更檔案權限）",
	References: "可用資料",
	"Reference name": "參考資料名稱",
	"Remove reference": "移除參考",
	"Add reference": "加入參考",
	Deliverable: "希望交付",
	"Assign to": "交給誰",
	"Save draft": "存草稿",
	Start: "開始",
	"Saving does not notify the knight. If the document or knight has changed, you must confirm both before work starts.":
		"儲存不會通知騎士。文件或騎士有變動時，你必須先確認文件和騎士，才會開工。",
	"Review the handoff for {knight}": "核對要交給 {knight} 的文件",
	"The document or knight has changed. Confirm only this handoff. The schedule and future instructions stay the same.":
		"文件或騎士有變動。這次確認只適用於本次派送，不會更改排程或日後的交接文件。",
	"Confirm and start": "確認並開工",
	"Saving does not notify the knight. Start sends this document and begins work.":
		"現在只存成交接文件，騎士不會收到。按「開始」後，騎士才會收到這份文件並開工。",
	"Unsaved changes": "尚未儲存",
	"Use current version": "採用目前版本",
	"Create branch task": "建立分支任務",
	"Select original text": "選取原文",
	"Branch from “{title}” with a separate handoff and conversation.":
		"從「{title}」分出，有自己的交接文件和對話。",
	"Start blank": "空白開始",
	"Use selected text": "用選取的文字",
	"To include text, select a passage in the original message first.":
		"要帶入原對話的文字，先在對話裡選取一段。",
	"The selected passage is gone from the conversation. You can still save the branch without it.":
		"選取的文字已經不在對話裡了。分支仍然可以儲存，只是不再引用那段文字。",
	"The knight receives only the document above.":
		"接手的騎士只會收到上面這份文件。",
	"Original messages and attachments stay behind. Paste anything needed into the document.":
		"原對話的訊息和附件都不會帶過去。需要的內容，請先貼進文件。",
	"Save branch draft": "存為分支草稿",
	"New task": "新任務",
	"Knight templates": "騎士範本",
	"Fixed entries": "固定入口",
	"Fixed entry": "固定入口",
	"More entries": "更多入口",
	"All schedules": "所有排程",
	"Complete task": "完成任務",
	"Pending {count}": "待核准 {count}",
	"{count} card to approve": "{count} 張卡片等你核准",
	"{count} cards to approve": "{count} 張卡片等你核准",
	"Scheduled work": "常態工作",
	"Standing tasks": "常駐任務",
	"Standing task": "常駐任務",
	"Long-term duties": "長期職責",
	"Current handoff for manual starts": "手動開始時的交接內容",
	"The assignment changed after confirmation.": "確認後已改派騎士。",
	"No next run": "沒有下次執行",
	"Ran · Campaign {number}": "已執行 · 第 {number} 場",
	"To-dos: {count}": "待辦 {count}",
	"The standing task and its to-do board stay here.":
		"常駐任務和待辦板都保留。",
	"To-dos, assignments and progress are kept. No schedule is added and no knight is woken automatically.":
		"待辦、指派和進度都保留。系統不會自行加排程，也不會喚醒騎士。",
	"Manage schedules": "管理排程",
	"Schedules unavailable.": "無法查看排程。",
	"Last {days} of every month at {time}": "每月最後一個{days} {time}",
	Pause: "暫停",
	"Continue manually": "手動接續",
	"Start a campaign": "開始一場",
	"Review the handoff before the first manual start.":
		"首次手動開工前，請先確認交接文件。",
	"Viewing does not wake the knight. A manual start opens a new campaign.":
		"只是查看不會喚醒騎士。手動開始會另開一場戰役。",
	"Past and archived": "過往與封存",
	"Needs you": "等你處理",
	"Recent conversations": "最近對話",
	"Waiting for your approval": "等你核准",
	"Search tasks and conversations": "搜尋任務和對話",
	"Nothing on the list yet.": "目前沒有任務，也沒有最近的對話。",
	"Nothing here yet.": "這裡還沒有東西。",
	"Back to tasks": "回到任務",
	Past: "過往",
	"Search tasks, conversations and handoffs": "搜尋任務、對話與交接文件",
	"Include completed and archived": "含已完成與已封存",
	"Earlier records": "舊紀錄",
	"Open the original conversation": "回到原對話",
	"Earlier conversation": "先前的對話",
	"Unsent draft": "尚未送出的草稿",
	"Load newer messages": "顯示較新的訊息",
	"Load more": "顯示更多",
	"{count} schedule": "{count} 個排程",
	"{count} schedules": "{count} 個排程",
	"{count} branch": "{count} 個分支",
	"{count} branches": "{count} 個分支",
	"{count} result": "找到 {count} 項",
	"{count} results": "找到 {count} 項",
	"{count} or more results": "找到 {count} 項以上",
	Dismissed: "已收起",
	Conversation: "對話",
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
	"“{title}” may not have been saved. Check the task list.":
		"「{title}」可能沒有存好，請先確認任務清單。",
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
	Paused: "已暫停",
	"All paused": "都暫停",
	"Not started": "尚未開工",
	Unassigned: "未指派",
	Completed: "已完成",
};
