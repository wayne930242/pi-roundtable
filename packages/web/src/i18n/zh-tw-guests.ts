/** The public entry's own words. No app dictionary goes to a signed-out browser. */
export const entryWords = {
	book: (owner: string) => `${owner}的空間`,
	sign: (owner: string) => `${owner}分享了東西給你`,
	invited: "用收到邀請的 Google 帳號登入，就看得到。",
	restart: "這次登入已失效，請重新登入。",
	login: "使用 Google 帳號登入",
	hint: "按了沒有反應的話，用 Safari 或 Chrome 打開",
	browser: "請換到瀏覽器打開",
	switch:
		"在 LINE 這類 App 裡面，Google 不讓人登入。打開這一頁的選單，選「用瀏覽器開啟」。",
	paste: "或把這個網址貼到 Safari、Chrome",
	here: "還是在這裡登入",
	refused: "這個帳號不能使用",
	retry: (owner: string) =>
		`${owner}邀請的可能是你另一個帳號，看一下他傳給你的那段文字。帳號沒錯的話，請他再邀一次。`,
	another: "換一個帳號",
	away: "現在連不上 Google",
	later: "暫時不能登入，過幾分鐘再試。你的邀請還在。",
	again: "再試一次",
};
