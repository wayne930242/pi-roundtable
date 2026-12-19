export const title = "房間收訊順序";
const label = { a: "甲", b: "乙" };
const phase = (r) => {
	if (r.truth === "no") return "已撤權";
	if (r.truth === "wait") return "查核中";
	if (r.h[2]) return r.h[1] === "card" ? "收到兩則" : "訊息早於卡片";
	if (r.h[1]) return r.h[1] === "card" ? "收到卡片" : "先收到訊息";
	return r.phase === "paint" ? "準備卡片" : "可讀未收";
};
export function state({ host, desk, reader: { a, b } }) {
	if (a) {
		if (!b.latest) return "甲乙均已訂閱";
		const posted = host[2] ? "已發兩則" : host[1] ? "已發卡片" : "尚未發送";
		return `${posted} 甲${phase(a)} 乙${phase(b)}`;
	}
	if (b.life === 3) return "已斷線";
	if (b.life === 2) return b.h[1] ? "新訂閱收到舊卡片" : "已重新訂閱";
	if (b.life === 0) return b.truth === "no" ? "已撤權" : "已取消訂閱";
	if (host[2] === "changed") {
		if (b.hold) return b.latest === 2 ? "等新查核" : "房間變更後查核中";
		return b.h[2] ? "收到卡片及變更通知" : "已恢復閱讀";
	}
	if (b.hold && desk[2]) return "提問及關閉通知待送";
	if (b.hold && desk[1]) return "提問待送";
	if (b.hold)
		return host[2] ? "卡片及訊息待送" : host[1] ? "卡片待送" : "查核中";
	if (host[2] && !b.h[1] && b.phase === "new")
		return "恢復閱讀並收到提問及關閉通知";
	if (host[2] && b.h[2]) return "依序收到卡片及訊息";
	if (b.h[1]) return "收到卡片";
	if (b.phase === "paint") return "準備卡片中";
	return host[1] ? "已發卡片" : "已訂閱";
}
export function step(action, from, to) {
	const who = Object.keys(to.reader).find(
		(id) => JSON.stringify(from.reader[id]) !== JSON.stringify(to.reader[id]),
	);
	const name = to.reader.a ? label[who] : "";
	const r = to.reader[who];
	switch (action) {
		case "Refresh":
			return to.reader.a?.hold
				? "兩人分別查核"
				: to.reader.a
					? "只查核乙"
					: "重新查核";
		case "Changed":
			return "房間變更";
		case "Replace":
			return "再次查核";
		case "Card":
			return "發卡片";
		case "Post":
			return "接著發訊息";
		case "Begin":
			return r.phase === "paint"
				? name
					? `準備${name}的卡片`
					: "準備卡片"
				: "略過已退出的訂閱";
		case "Finish":
			return name ? `${name}的卡片準備完成` : "卡片準備完成";
		case "TailFrame":
			return to.host[2] === "changed" ? "通知房間變更" : "傳送後續訊息";
		case "Reply":
			return r.truth === from.reader[who].truth
				? "舊查核回覆"
				: `${name}${r.truth === "no" ? "不再可讀" : "可繼續閱讀"}`;
		case "Prompt":
			return to.desk[2] ? "關閉提問" : "提出問題";
		case "Leave":
			return r.life === 3 ? "斷線" : "取消訂閱";
		case "Rejoin":
			return "同一連線重新訂閱";
		default:
			throw new Error(`Unlabelled step: ${action}`);
	}
}
