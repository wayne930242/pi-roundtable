import { afterEach, expect, test } from "bun:test";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import { standingSchedules } from "../schedules/standing.ts";

const hosts: Awaited<ReturnType<typeof draftHost>>[] = [];
async function boot(team: string, campaigns: boolean) {
	const host = await draftHost(team, { campaigns });
	hosts.push(host);
	return host;
}
type Host = (typeof hosts)[number];
function must<T>(value: T | undefined): T {
	if (!value) throw new Error("missing fixture");
	return value;
}
const submit = () => ({
	requestId: crypto.randomUUID(),
	recheck: async () => {},
	veto: () => false,
});
const draft = {
	work: { source: "branch" },
	description: "confirmed",
	assignee: "scout",
};
async function promote(h: Host, id: string) {
	const task = must(await h.book.get(id));
	const request = must(
		await h.book.requestStanding?.({
			taskId: id,
			requestId: crypto.randomUUID(),
		}),
	);
	await h.book.confirmStanding?.({
		id: request.id,
		version: request.version,
		taskId: id,
		taskVersion: task.version,
		document: "standing brief",
		assignee: "scout",
		source: null,
		schedules: [{ kind: "once", date: "2099-05-01", time: "12:00" }],
	});
	return must(await h.book.get(id));
}
async function initial(
	h: Host,
	stage: "prepared" | "published" | "veto" | "answered",
) {
	const task = await h.book.create(draft);
	const request = submit();
	let interrupted = false;
	request.recheck = async () => {
		if (interrupted || stage === "answered") return;
		const link = (await h.book.get(task.id))?.work?.initial;
		if (!link) return;
		if (
			stage !== "prepared" &&
			!(await h.book.statusCards({ requests: true })).some(
				(card) => card.requestId === request.requestId,
			)
		)
			return;
		interrupted =
			stage === "veto" ||
			(await (
				await h.open(link.conversationId)
			).stopRequest?.(request.requestId)) === true;
	};
	request.veto = () => stage === "veto" && interrupted;
	const start = h.book.startDraft(task, request);
	if (stage === "veto") await expect(start).rejects.toThrow();
	else
		expect((await start).status).toBe(
			stage === "answered" ? "answered" : "stopped",
		);
	const saved = must(await h.book.get(task.id));
	const id = must(saved.work?.initial).conversationId;
	expect((await h.book.history(id))?.messages.map((m) => m.role)).toEqual(
		stage === "prepared"
			? []
			: stage === "answered"
				? ["handoff", "assistant"]
				: ["handoff"],
	);
	return saved;
}

describeDb("draft handoff evidence across campaign upgrades", () => {
	afterEach(async () => {
		for (const h of hosts.splice(0)) await h.stop();
	});
	for (const stage of ["prepared", "published", "veto", "answered"] as const)
		test(`legacy initial ${stage} before opt-in and a real scheduled outing`, async () => {
			const team = crypto.randomUUID();
			const old = await boot(team, false);
			const task = await initial(old, stage);
			if (stage === "answered")
				await old.sql`UPDATE ledger_turn_requests SET progress_after=NULL WHERE conversation_id=${must(task.work?.initial).conversationId}`;
			await must(hosts.pop()).stop();
			const h = await boot(team, true);
			const text = "between attempts";
			await h.book.change(task, { kind: "progress", text });
			await promote(h, task.id);
			const due = must(
				(await standingSchedules(h.ledger)?.(new Date("2099-05-03")))?.[0],
			);
			await must(await due.claim(undefined))(() => false);
			const { agent, channel, speaker } = must(h.runtime.turns[0]);
			const view = h.ledger.forTurn({ agent, channel, speaker });
			const detail = must(await view.get(task.id));
			expect(await h.book.list({ query: text })).toHaveLength(1);
			const answered = stage === "answered";
			expect({
				progress: detail.progress,
				entries: detail.history.length,
				hits: (await view.list({ query: text })).length,
			}).toEqual({
				progress: answered ? text : "",
				entries: answered ? 1 : 0,
				hits: answered ? 1 : 0,
			});
		});

	for (const campaigns of [false, true])
		test(`an answer to later speech cannot prove a stopped handoff (campaigns=${campaigns})`, async () => {
			const h = await boot(crypto.randomUUID(), campaigns);
			const saved = await initial(h, "published");
			const id = must(saved.work?.initial).conversationId;
			await h.book.change(saved, { kind: "progress", text: "before speech" });
			expect((await (await h.open(id)).run("continue")).ok).toBeTrue();
			const { agent, channel, speaker } = must(h.runtime.turns[0]);
			const view = h.ledger.forTurn({ agent, channel, speaker });
			await h.sql`UPDATE ledger_turn_requests SET progress_after=NULL WHERE conversation_id=${id}`;
			expect(await view.get(saved.id)).toMatchObject({
				progress: "",
				history: [],
			});
			expect(await view.list({ query: "before speech" })).toEqual([]);
		});

	test("a draft campaign records both dispatches but only the opening sets a progress cutoff", async () => {
		const h = await boot(crypto.randomUUID(), true);
		const saved = await initial(h, "answered");
		const id = must(saved.work?.initial).conversationId;
		await h.book.change(saved, { kind: "progress", text: "after opening" });
		expect((await (await h.open(id)).run("continue")).ok).toBe(true);
		const rows =
			await h.sql`SELECT m.role, r.progress_after FROM ledger_turn_requests r
			LEFT JOIN ledger_messages m ON m.conversation_id=r.conversation_id
			AND m.turn_id=r.dispatch_turn_id AND m.role <> 'assistant'
			WHERE r.conversation_id=${id} ORDER BY r.admission`;
		expect([...rows]).toEqual([
			{ role: "handoff", progress_after: saved.version },
			{ role: "user", progress_after: null },
		]);
		const { agent, channel, speaker } = must(h.runtime.turns[1]);
		const view = h.ledger.forTurn({ agent, channel, speaker });
		expect((await view.get(saved.id))?.progress).toBe("after opening");
	});

	test("an older successful standing repeat proves its exact manual handoff even if the initial attempt stopped", async () => {
		const h = await boot(crypto.randomUUID(), true);
		const saved = await initial(h, "published");
		await h.book.change(saved, { kind: "progress", text: "private" });
		const task = await promote(h, saved.id);
		const second = must(await h.book.startNextCampaign?.(task, submit()));
		expect(second.status).toBe("answered");
		const { agent, channel, speaker } = must(h.runtime.turns[0]);
		const view = h.ledger.forTurn({ agent, channel, speaker });
		const report = await view.change(must(await h.book.get(task.id)), {
			kind: "progress",
			text: "worker report",
		});
		await h.book.change(report, { kind: "progress", text: "owner follow-up" });
		await h.sql`UPDATE ledger_turn_requests SET progress_after=NULL WHERE conversation_id=${second.session.conversationId}`;
		expect(await view.list({ query: "private" })).toEqual([]);
		const detail = must(await view.get(task.id));
		expect({
			progress: detail.progress,
			notes: detail.history.map((event) => event.change),
			hits: (await view.list({ query: "worker report" })).length,
		}).toEqual({
			progress: "owner follow-up",
			notes: [
				{ kind: "progress", text: "worker report" },
				{ kind: "progress", text: "owner follow-up" },
			],
			hits: 1,
		});
	});
});
