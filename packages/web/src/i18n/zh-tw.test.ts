import { describe, expect, test } from "bun:test";
import { CATALOG } from "pi-roundtable/characters";
import { message } from "../features.ts";
import { BUILDER_ABOUT } from "../space/helper-kind.ts";
import { clientMessages, serverMessages } from "../testing/source-messages.ts";
import { builtInMessages, isTraditionalChineseTaiwan } from "./index.ts";
import { ZH_TW } from "./zh-tw.ts";

const client = clientMessages();
const server = serverMessages();

/** The keys `characterLabel` and `characterJobs` ask for: what the character creator names. */
function characterKeys(): string[] {
	const classes = Object.keys(CATALOG.classes);
	const parts: Record<string, readonly string[]> = {
		outfit: CATALOG.outfits,
		hat: CATALOG.hats,
		prop: CATALOG.props,
		hair: CATALOG.hair,
		beard: ["none", ...CATALOG.beards],
		accessory: ["none", ...CATALOG.accessories],
		palette: Object.keys(CATALOG.palettes),
		class: classes,
	};
	return [
		...Object.entries(parts).flatMap(([kind, ids]) =>
			ids.map((id) => `character.${kind}.${id}`),
		),
		...classes.map((id) => `character.jobs.${id}`),
	];
}

const missing = (keys: Iterable<string>): string[] =>
	[...keys].filter((key) => !(key in ZH_TW));

describe("the built-in zh-TW catalog", () => {
	test("says 騎士, never 夥伴 or 助理", () => {
		const hits = Object.entries(ZH_TW).filter(
			([, text]) => text.includes("助理") || text.includes("夥伴"),
		);
		expect(hits).toEqual([]);
	});

	test("the first manual start need not be the first campaign", () => {
		expect(ZH_TW["Review the handoff before the first manual start."]).toBe(
			"首次手動開工前，請先確認交接文件。",
		);
	});

	test("standing drafts distinguish saving from required confirmation", () => {
		const notice =
			ZH_TW[
				"Saving does not notify the knight. If the document or knight has changed, you must confirm both before work starts."
			];
		expect(notice).toContain("儲存不會通知騎士。");
		expect(notice).toContain("必須先確認");
	});

	test("covers every string the browser app translates", () => {
		expect(missing([...client.client.keys(), BUILDER_ABOUT])).toEqual([]);
	});

	test("covers the fixed wording of the server's refusals and login page", () => {
		expect(missing(server.keys())).toEqual([]);
	});

	test("covers every class, part and palette the character creator names, and what each class suits", () => {
		expect(missing(characterKeys())).toEqual([]);
	});

	test("reads a translation call only when its key is a literal or comes from a table of marked strings", () => {
		// A call whose key is not a literal reads from a `wording(...)` table, the server's text, or a key built from the catalog.
		expect([...client.dynamic].sort()).toEqual(
			[
				"web/lib/nav-items.ts: t(PANE_LABELS[pane])",
				"web/components/agent-fields.tsx: t(AUTOMATIC)",
				"web/components/agent-fields.tsx: t(THINKING_LABELS[level])",
				"web/components/agent-fields.tsx: t(THINKING_LABELS[value as (typeof THINKING)[number]] ?? value)",
				"web/components/cards-shell.tsx: t(OUTCOMES[outcome])",
				"web/components/creator-parts.ts: t(BUILD_LABELS[build])",
				"web/components/character-creator.tsx: t(STATE_LABELS[state])",
				"web/components/character-creator.tsx: t(STATE_LABELS[state])",
				"web/components/creator-fields.tsx: t(part.title)",
				"web/components/creator-fields.tsx: t(part.title)",
				"web/components/composer.tsx: t(plan.text)",
				"web/components/round-table.tsx: t(SEAT_STATE_LABELS[state])",
				"web/lib/features-grid.ts: t(PANE_LABELS[name])",
				"web/lib/api.ts: t(text)",
				"web/lib/character-labels.ts: translate(key)",
				"web/lib/character-labels.ts: translate(key)",
				"web/lib/host-api.ts: t(error)",
				"web/lib/prompt-text.ts: t(CORE[source] ?? source)",
				"web/pages/conversations.tsx: t(section.note)",
				"web/pages/conversations.tsx: t(section.title)",
				"web/pages/notes.tsx: t(entry.label)",
				"web/pages/notes.tsx: t(entry.label)",
				'web/pages/notes.tsx: t(KINDS.find((entry) => entry.kind === kind)?.hint ?? "")',
				"web/pages/onboarding.tsx: t(step.waiver.confirm)",
				"web/pages/onboarding.tsx: t(step.waiver.label)",
				"web/pages/onboarding.tsx: t(step.waiver.label)",
				"web/components/overview-cards.tsx: t(labels[p.container])",
				"web/pages/presets.tsx: t(about)",
				"web/pages/profile.tsx: t(TIER_LABELS[profile.tier])",
				"web/pages/profile.tsx: t(source.label)",
				"web/pages/schedules.tsx: t(WEEKDAYS[String(day)] ?? String(day))",
				"web/pages/settings.tsx: t(option.label)",
				'web/pages/settings.tsx: t(LOOKS.find((option) => option.value === look)?.hint ?? "")',
				"web/pages/settings.tsx: t(theme.label)",
				"web/pages/transcript.tsx: t(LABELS[entry.role])",
				"web/workspace/file-view.tsx: t(REASONS[reason])",
			].sort(),
		);
	});

	test("holds nothing the code no longer asks for", () => {
		// The label the host gives the sign-in account (`sessionLabel`, set in the core's notices mount).
		const used = new Set([
			...client.client.keys(),
			...server.keys(),
			"Sign-in account",
			BUILDER_ABOUT,
		]);
		const extra = Object.keys(ZH_TW).filter(
			(key) => !used.has(key) && !characterKeys().includes(key),
		);
		expect(extra).toEqual([]);
	});

	test("keeps every {placeholder} of its English key", () => {
		const tokens = (text: string) =>
			[...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
		for (const [key, wording] of Object.entries(ZH_TW))
			expect({ key, tokens: tokens(wording) }).toEqual({
				key,
				tokens: tokens(key),
			});
	});

	test("words the boss's terms as decided", () => {
		expect(ZH_TW.Pause).toBe("暫停");
		expect(ZH_TW.Paused).toBe("已暫停");
		expect(ZH_TW.Knights).toBe("騎士");
		expect(ZH_TW["Rule: {name}"]).toBe("守則：{name}");
		expect(ZH_TW["Knight: {name}"]).toBe("騎士：{name}");
		expect(ZH_TW["Assign rule"]).toBe("指定守則");
		expect(ZH_TW["Let {name} decide"]).toBe("讓 {name} 決定");
		expect(
			ZH_TW[
				"Choosing a rule does not start work. Start the knight or send the first message when you’re ready."
			],
		).toContain("不會自動開始");
		expect(ZH_TW["Start knight"]).toBe("啟動騎士");
		expect(ZH_TW["Ran · Campaign {number}"]).toBe("已執行 · 第 {number} 場");
		expect(ZH_TW["To-dos: {count}"]).toBe("待辦 {count}");
		expect(ZH_TW["Untitled task"]).toBe("未命名任務");
		expect(ZH_TW["Wake and send"]).toBe("喚醒並送出");
		expect(ZH_TW.Rooms).toBe("聊天室");
		expect(ZH_TW["Round table"]).toBe("圓桌");
		expect(ZH_TW.More).toBe("更多");
		expect(ZH_TW.Notes).toBe("記憶");
		expect(ZH_TW.Skills).toBe("技能");
		expect(ZH_TW.Connectors).toBe("連接器");
		expect(ZH_TW.Settings).toBe("設定");
		expect(ZH_TW["Last edited"]).toBe("最近修改");
		expect(ZH_TW["Last created"]).toBe("最近建立");
		expect(ZH_TW.Title).toBe("標題");
		expect(ZH_TW["character.class.wizard"]).toBe("巫師");
		expect(ZH_TW["character.class.knight"]).toBe("騎士");
		expect(ZH_TW["character.class.healer"]).toBe("治療師");
		expect(ZH_TW["character.class.navigator"]).toBe("領航員");
		expect(ZH_TW["character.class.engineer"]).toBe("工程師");
	});

	test("is Traditional Chinese with full-width punctuation, and no Simplified-only characters", () => {
		const simplified =
			/[这个们为说对时务设开关还进过种无与联线级动态览页载连户键签账记库项显删复确认检请应读写样图头边称]/;
		const half =
			/[\u4e00-\u9fff][,;:?!()]|[,;:?!)]\s*[\u4e00-\u9fff]|[\u4e00-\u9fff]\(|\)[\u4e00-\u9fff]/;
		const offenders = Object.entries(ZH_TW).filter(
			([, wording]) => simplified.test(wording) || half.test(wording),
		);
		expect(offenders).toEqual([]);
	});

	test("names no word the console's own vocabulary avoids", () => {
		// Taiwan usage: these Mainland terms must not appear.
		const mainland =
			/服务器|文件夹|设置|信息|默认|软件|用户名|网络|登录|退出登录/;
		expect(
			Object.entries(ZH_TW).filter(([, wording]) => mainland.test(wording)),
		).toEqual([]);
	});
});

describe("choosing the catalog by locale", () => {
	test("accepts Traditional Chinese as written in Taiwan in its usual forms", () => {
		for (const locale of [
			"zh-TW",
			"zh-tw",
			"zh_TW",
			"zh-Hant-TW",
			"zh-hant-tw",
			"zh-Hant",
			"zh-TW-u-ca-roc",
		])
			expect([locale, isTraditionalChineseTaiwan(locale)]).toEqual([
				locale,
				true,
			]);
	});

	test("leaves other locales in English", () => {
		for (const locale of [
			"en",
			"en-GB",
			"zh",
			"zh-CN",
			"zh-Hans",
			"zh-Hans-CN",
			"zh-HK",
			"zh-Hant-HK",
			"ja",
			"not a locale",
			"",
		])
			expect([locale, builtInMessages(locale)]).toEqual([locale, undefined]);
		expect(builtInMessages(undefined)).toBeUndefined();
	});

	test("the host's messages win key by key, and the catalog fills the rest", () => {
		const presentation = {
			locale: "zh-TW",
			messages: { Rooms: "Host rooms", Settings: "" },
		};
		expect(message(presentation, "Rooms")).toBe("Host rooms");
		// An empty string is the host's wording too.
		expect(message(presentation, "Settings")).toBe("");
		expect(message(presentation, "More")).toBe(ZH_TW.More as string);
		expect(message(presentation, "A key nobody worded")).toBe(
			"A key nobody worded",
		);
	});

	test("without a locale, or with another, nothing is translated and a host's wording still applies", () => {
		expect(message(undefined, "Rooms")).toBe("Rooms");
		expect(message({ locale: "fr" }, "Rooms")).toBe("Rooms");
		expect(
			message({ locale: "fr", messages: { Rooms: "Salons" } }, "Rooms"),
		).toBe("Salons");
	});

	test("the notebook and what it offers are worded as the design words them", () => {
		for (const [key, wording] of Object.entries({
			Notebook: "筆記",
			"Pocket notebook": "隨身筆記",
			"Jot something down…": "記點什麼…",
			"Saving…": "儲存中…",
			"All saved": "已儲存",
			"Waiting to be sent": "尚未送出",
			"Make it a task": "轉成任務",
			"Make the note a task": "把筆記轉成任務",
			"What the note says goes to the knight with it.":
				"筆記內容會一起交給騎士",
			"Nobody yet": "先不指派",
			"Keep for later": "先留著",
			"See the task": "看任務",
			"From a note": "來自筆記",
			"Make it a note": "做成筆記",
		}))
			expect({ key, wording: ZH_TW[key] }).toEqual({ key, wording });
	});

	test("a Space is worded as the design words it", () => {
		for (const [key, wording] of Object.entries({
			"This Space is not shared with you now.": "這個空間現在沒有分享給你",
			"Out of reach. This is how it was at {time}.":
				"連不上，這是 {time} 的樣子",
			"The newest version does not open here, so this is the one before.":
				"新的樣子打不開，先用前一版",
			"This part could not be read.": "這一塊讀不到資料",
			"This knight is gone.": "這位騎士不在了",
			"This schedule is gone.": "這個排程不在了",
			"What you were writing is still here": "你剛才寫的還在",
			"Not sure whether it was saved.": "不確定有沒有存進去。",
			"Asking again never records it twice.": "再問一次，不會記成兩筆。",
			"It was saved, and only once.": "有存進去，只記了一筆",
			"This page has just changed. Press again.": "這一頁剛換過，再按一次。",
			"It has not run yet.": "還沒跑過。",
			"Back to all Spaces": "回到所有空間",
		}))
			expect({ key, wording: ZH_TW[key] }).toEqual({ key, wording });
	});

	test("writing a note with a knight is worded as the design words it", () => {
		for (const [key, wording] of Object.entries({
			"Invite a knight to write along": "邀請騎士共筆",
			"{name} is writing along": "{name}正在共筆",
			"Keep writing together": "繼續共筆",
			"Writing along": "共筆中",
			"{count} suggestions": "{count} 則建議",
			"Changed by knights": "騎士改過的",
			"{name} also changed this note.": "{name}也改了這則筆記。",
			"{name} suggests": "{name}建議改成",
			"Use this": "採用",
			"No thanks": "不用",
			"Ask it to leave": "請它離開",
			"Suggestion used": "已採用",
			"Waiting for you to pause": "等你停筆",
			"{name} is thinking": "{name}正在想",
		}))
			expect({ key, wording: ZH_TW[key] }).toEqual({ key, wording });
	});
});
