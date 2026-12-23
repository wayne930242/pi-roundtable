/** The zh-TW wording of the agent rooms' incoming webhooks, merged into the built-in catalog. */
export const ZH_TW_WEBHOOKS: Readonly<Record<string, string>> = {
	// 伺服器的拒絕訊息
	"A webhook needs a name of 1 to 80 characters.":
		"Webhook 需要 1 到 80 個字元的名稱。",
	"A webhook expires after 1 minute to 7 days, in whole minutes.":
		"Webhook 的期限須為 1 分鐘到 7 天之間的整數分鐘。",
	"once must be true or false.": "once 必須是 true 或 false。",
	"This knight already has 20 expiring webhooks. Revoke one first.":
		"這位騎士已有 20 個會到期的 Webhook，請先撤銷一個。",
	"This knight already has 10 webhooks that never expire. Revoke one first.":
		"這位騎士已有 10 個永不到期的 Webhook，請先撤銷一個。",
	"There is no such knight.": "沒有這位騎士。",
	"Only an active permanent knight has webhooks.":
		"只有啟用中的正式騎士才有 Webhook。",
	"There is no such webhook.": "沒有這個 Webhook。",
	"Invalid webhook setting.": "Webhook 設定無效。",
	"Another owner receives these tasks. Choose to receive them yourself to change this.":
		"目前由另一位擁有者收件。若要接收之後的任務，請選擇「改由我收件」。",
	"Webhook settings changed. Refresh and try again.":
		"Webhook 設定已變更，請重新整理後再試。",
	"The request body is not valid.": "請求內容無效。",
	// 騎士設定的「更多」分頁
	Webhooks: "Webhook",
	Webhook: "Webhook",
	"A JSON POST to a webhook's URL shows in this room and starts a report turn, as a Discord webhook does. What it posts is untrusted input.":
		"以 JSON POST 到 Webhook 的網址，內容會顯示在這個聊天室並啟動一次回報，就像 Discord 的 Webhook。它送來的內容一律視為不可信的輸入。",
	"No webhooks yet.": "還沒有 Webhook。",
	"One post": "限用一次",
	"Made by an owner": "由擁有者建立",
	"Made by the knight": "由騎士自己建立",
	"Created {at}": "建立於 {at}",
	"Last used {at}": "上次使用 {at}",
	"Never used": "尚未使用",
	"Expires {at}": "{at} 到期",
	"Never expires": "永不到期",
	"Webhook name": "Webhook 名稱",
	Expires: "到期",
	Never: "永不",
	"1 hour": "1 小時",
	"1 day": "1 天",
	"7 days": "7 天",
	"Make a webhook": "建立 Webhook",
	"Webhook URL of {name}": "{name} 的 Webhook 網址",
	"This URL is shown only this once, and anyone who has it can post into this room. Keep it in a secret store, such as a GitHub secret, never in a repository or a message.":
		"這個網址只會顯示這一次，任何拿到它的人都能在這個聊天室發文。請存放在機密儲存處（例如 GitHub secret），切勿放進程式庫或訊息中。",
	"Webhook URL": "Webhook 網址",
	"Revoke the webhook": "撤銷 Webhook",
	"Revoke {name}? Its URL stops working at once.":
		"要撤銷{name}嗎？它的網址會立即失效。",
	// 所有騎士的 Webhook 頁面
	"New webhook": "新增 Webhook",
	"Webhook format · Show original handoff": "Webhook 格式 · 查看交接原文",
	"Show original handoff": "查看交接原文",
	"Delegated report": "委派回報",
	"Webhook notification": "Webhook 通知",
	"Webhook notification · {name}": "Webhook 通知 · {name}",
	"Task recipient: {name} (you)": "任務收件人：{name}（你）",
	"Task recipient: {name} (another owner)":
		"任務收件人：{name}（另一位擁有者）",
	"Receive tasks myself": "改由我收件",
	"Webhook settings saved.": "已儲存 Webhook 收件設定。",
	"Search entries or tasks": "搜尋入口或任務",
	"Previous tasks": "上一頁任務",
	"Next tasks": "下一頁任務",
	"Other knight rooms": "其他騎士的聊天室",
	"Create new URL": "建立新網址",
	"Changing the destination creates a new URL. The old URL keeps sending to its original destination. Update the sending service, then revoke the old URL yourself.":
		"更換收件對象會建立新網址。舊網址仍會送到原處，請先更新外部服務使用的網址，再手動撤銷舊網址。",
	"This URL is shown only once. Anyone with it can send notifications. Keep it secret. Update the sending service before revoking any old URL.":
		"這個網址只顯示一次。任何拿到網址的人都能送出通知，請妥善保管。若要換址，請先更新外部服務，再撤銷舊網址。",
	"This webhook is about to expire. Create a new webhook instead.":
		"這個 Webhook 即將到期，請另建 Webhook。",
	"Webhook destinations": "收件設定",
	"Each webhook sends notifications to one fixed entry or one task.":
		"每個 Webhook 只把通知送到一個固定入口或一項任務。",
	"Set destination": "設定收件",
	"Set destination: {name}": "設定收件：{name}",
	"Close and keep saving": "關閉視窗，繼續儲存",
	"Each webhook sends notifications to just one destination.":
		"每個 Webhook 只送到一個地方。",
	"Fixed entry": "固定入口",
	"Fixed entry: {name}": "固定入口：{name}",
	"Choose an entry": "選擇入口",
	"Report only by default.": "預設只在入口回報。",
	"Create one task for every notification": "每收到一則通知，就建立一項任務",
	"Create tasks without starting them": "自動建立任務（不自動開工）",
	"New tasks appear on the board without starting. Only the owner can enable this option.":
		"新任務會出現在任務板，不會自動開工。只有擁有者可以開啟此選項。",
	"Create one task per notification without starting it":
		"每則通知建立一項任務，不自動開工",
	"Report only, without creating a task": "只回報，不建立任務",
	"Existing task": "指定任務",
	"Destination: existing task": "收件：指定任務",
	"Its lead knight handles the notification. No new task is created.":
		"由這項任務的主騎士處理，不另建任務。",
	"Search by task name": "搜尋任務名稱",
	"This task is archived.": "這項任務已封存",
	"This task is completed.": "這項任務已完成",
	"Saving does not unarchive the task.": "儲存設定不會解除封存。",
	"Saving does not reopen the task.": "儲存設定不會重開任務。",
	"The original task reopens only when a notification arrives.":
		"收到通知時，系統才會重開原任務。",
	"Completed and archived tasks reopen only when a notification arrives.":
		"已完成或已封存的任務仍可收件。收到通知時，系統才會重開原任務。",
	"The original task reopens for its lead knight when a notification arrives.":
		"收到通知後會重開原任務，交給主騎士處理。",
	"Webhooks for {name}": "送到 {name} 的 Webhook",
	"Webhooks for this task": "送到這項任務的 Webhook",
	"Fixed entries report by default. You can create a task for each notification instead.":
		"固定入口預設只回報，也可以設定成每則通知建立一項任務。",
	"Notifications go to this conversation for the task's lead knight.":
		"通知會進這段對話，交給主騎士處理。",
	"New webhook for this destination": "新增 Webhook 送到這裡",
	"All webhooks": "所有 Webhook",
	"To revoke a webhook, go to All webhooks.":
		"要撤銷 Webhook，請到「所有 Webhook」頁。",
	"No webhooks yet. A webhook is a URL another service, such as CI, posts to, and what it posts shows in a knight's room.":
		"還沒有 Webhook。Webhook 是一個網址，讓其他服務（例如 CI）發文到騎士的聊天室。",
};
