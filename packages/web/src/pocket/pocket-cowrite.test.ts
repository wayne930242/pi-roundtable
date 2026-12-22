import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import type { PocketNote } from "../api-types.ts";
import { until } from "../testing/app-fixture.ts";
import { ofType } from "../testing/e-host.ts";
import { FakeModel, type ModelCall } from "../testing/fake-completions.ts";
import { pocketHost } from "../testing/pocket-host.ts";
import { READING } from "./limits.ts";

const says = (...suggestions: object[]) => JSON.stringify({ suggestions });
const fix = (at: number, after: string, reason = "clearer") => ({
	at,
	after,
	reason,
});

describeDb("writing a note with one invited knight", () => {
	const model = new FakeModel();
	const { gapMs, settleMs } = READING;
	let app: Awaited<ReturnType<typeof pocketHost>>;
	beforeAll(async () => {
		Object.assign(READING, { gapMs: 0, settleMs: 0 });
		app = await pocketHost(true, false, [model.plugin]);
	});
	afterAll(async () => {
		Object.assign(READING, { gapMs, settleMs });
		await app?.stop();
	});

	/** An open page and one note of its own, with what a page does to it. */
	async function desk(body: string, title = "Draft") {
		const id = crypto.randomUUID();
		await app.put(id, { title, body });
		const client = await app.ready();
		const { page } = client.frames.find(ofType("ready")) as { page?: string };
		const send = (method: string, path: string, input?: object) =>
			app.request(`/${id}${path}`, method, input);
		const get = () => app.put(id);
		return {
			id,
			client,
			page,
			send,
			get,
			look: async (open = true, from = page) =>
				app.post(`${id}/look`, {
					version: (await get()).version,
					open,
					page: from,
				}),
			invite: (agent = "scout") => send("PUT", "/knight", { agent }),
			edit: async (fields: object) => {
				const { version } = await get();
				const response = await send("PATCH", "", { version, ...fields });
				expect(response.status).toBe(200);
				return (await response.json()) as PocketNote;
			},
			/** Waits until the note reads as `check` wants. */
			sees: (check: (note: PocketNote) => boolean) =>
				until(async () => {
					const note = await get();
					return check(note) ? note : undefined;
				}),
			async close() {
				client.close();
				await until(async () => (client.closed ? true : undefined));
			},
		};
	}
	type Desk = Awaited<ReturnType<typeof desk>>;

	/** A desk whose invited knight is reading now. */
	async function reading(body: string, title?: string) {
		const it = await desk(body, title);
		expect((await it.invite()).status).toBe(200);
		await it.look();
		return { ...it, call: await model.next() };
	}
	/** A desk whose knight has proposed `suggestions`. */
	async function proposed(body: string, ...suggestions: object[]) {
		const it = await reading(body);
		it.call.answer(says(...suggestions));
		const note = await it.sees((n) => n.suggestions.length > 0 && !n.looking);
		return { ...it, note };
	}
	const ids = (note: PocketNote) => note.suggestions.map((s) => s.id);
	const places = (note: PocketNote) =>
		note.suggestions.map(({ at, before }) => [at, before]);

	test("the model reads the knight's prompt, this note and what was declined, and nothing else", async () => {
		await app.put(crypto.randomUUID(), { title: "Other", body: "other note" });
		const it = await desk("First line.\n\nSecond line.\r", "My title");
		await app.task(it.id, {
			requestId: crypto.randomUUID(),
			title: "linked work",
			assignee: null,
		});
		await app.agents.team.update("scout", { thinking: "medium" });
		await it.invite();
		await it.look();
		const call = await model.next();
		const { signal, answer, fail, ...request } = call;
		const expected = {
			system: expect.stringMatching(/^You are scout\.\n\n/),
			text: JSON.stringify({
				title: "My title",
				paragraphs: [
					{ at: 0, text: "First line." },
					{ at: 2, text: "Second line.\r" },
				],
				declined: [],
			}),
			model: app.agents.team.modelOf("scout").model,
			thinking: "medium",
		};
		expect(request).toEqual(expected as never);
		for (const hidden of ["other note", "linked work", "Knight scout", it.id])
			expect(JSON.stringify(request)).not.toContain(hidden);
		expect((await it.get()).looking).toBe(true);
		answer(says(fix(0, "Line one."), fix(2, "Line two.")));
		const note = await it.sees((n) => n.suggestions.length === 2);
		for (const sid of ids(note))
			expect((await it.send("POST", `/suggestions/${sid}/skip`)).status).toBe(
				200,
			);
		// A declined proposal is told only while its paragraph is still in the note.
		await it.edit({ body: "Third line.\n\nSecond line.\r" });
		await it.look();
		const again = await model.next();
		expect(again.system).toBe(request.system);
		expect(JSON.parse(again.text)).toEqual({
			title: "My title",
			paragraphs: [
				{ at: 0, text: "Third line." },
				{ at: 2, text: "Second line.\r" },
			],
			declined: [{ before: "Second line.\r", after: "Line two.\r" }],
		});
		again.answer(says());
		await it.sees((n) => !n.looking);
		expect(app.state.turns).toBe(0);
		await it.close();
	});

	test("a proposal waits beside the note and reaches it only when taken, touching one paragraph", async () => {
		const it = await reading("# A\r\nsame\n\n  same\n\ttail  \n");
		const before = await it.get();
		it.call.answer(says(fix(3, "  better", "stronger word"), fix(0, "# B")));
		const note = await it.sees((n) => n.suggestions.length === 2);
		expect(note).toEqual({
			...before,
			looking: false,
			suggestions: [
				{
					id: expect.any(String),
					at: 0,
					before: "# A\r",
					after: "# B\r",
					reason: "clearer",
				},
				{
					id: expect.any(String),
					at: 3,
					before: "  same",
					after: "  better",
					reason: "stronger word",
				},
			],
		} as never);
		const listed = (await app.page()).notes.find((n) => n.id === it.id);
		expect(listed).toEqual(note);
		const take = `/suggestions/${note.suggestions[1]?.id}/take`;
		expect((await it.send("POST", take, { version: 9 })).status).toBe(409);
		const taken = await it.send("POST", take, { version: note.version });
		expect(await taken.json()).toMatchObject({
			version: note.version + 1,
			body: "# A\r\nsame\n\n  better\n\ttail  \n",
			suggestions: [{ at: 0, before: "# A\r" }],
		});
		const repeated = await it.send("POST", take, { version: note.version + 1 });
		expect(repeated.status).toBe(409);
		expect(await repeated.json()).toEqual({ current: await it.get() });
		// Its own proposal, once taken, does not come back after an undo.
		await it.edit({ body: note.body });
		await it.look();
		expect(await model.quiet()).toBe(true);
		await it.edit({ body: `${note.body}more` });
		await it.look();
		(await model.next()).answer(says(fix(3, "  better"), fix(3, "  best")));
		expect(
			(await it.sees((n) => n.suggestions.length === 2)).suggestions[1]?.after,
		).toBe("  best");
		await it.close();
	});

	test("a take and an edit at the same moment have one winner", async () => {
		const it = await proposed("one\ntwo", fix(1, "TWO"));
		const { version } = it.note;
		const [taken, edited] = await Promise.all([
			it.send("POST", `/suggestions/${ids(it.note)[0]}/take`, { version }),
			it.send("PATCH", "", { version, body: "one\n2" }),
		]);
		expect([taken.status, edited.status].sort()).toEqual([200, 409]);
		const now = await it.get();
		expect(now).toMatchObject({
			version: version + 1,
			body: taken.ok ? "one\nTWO" : "one\n2",
			suggestions: [],
		});
		expect(await (taken.ok ? edited : taken).json()).toEqual({ current: now });
		await it.close();
	});

	test("an edited paragraph loses its suggestion; the others move with their paragraph", async () => {
		const it = await proposed(
			"x\nsame\nsame\ny\nsame",
			fix(1, "first"),
			fix(2, "second"),
			fix(4, "last"),
		);
		// Two places change in one save, and a line comes in above.
		let note = await it.edit({ body: "new\nx\nsame\nchanged\ny\nsame\nend" });
		expect(places(note)).toEqual([
			[2, "same"],
			[5, "same"],
		]);
		expect(note.suggestions.map((s) => s.after)).toEqual(["first", "last"]);
		note = await it.edit({ title: "only the title" });
		expect(places(note)).toHaveLength(2);
		note = await it.edit({ body: "same\nchanged\ny\nother" });
		expect(places(note)).toEqual([[0, "same"]]);
		const [sid] = ids(note);
		const taken = await it.send("POST", `/suggestions/${sid}/take`, {
			version: note.version,
		});
		expect(((await taken.json()) as PocketNote).body).toBe(
			"first\nchanged\ny\nother",
		);
		await it.close();
	});

	test("an answer that is not exactly a list of single-paragraph changes is dropped", async () => {
		const it = await desk("one\n\nthree");
		await it.invite();
		let line = 0;
		for (const answer of [
			"Here you go: nothing",
			"[]",
			says(fix(0, "One")).slice(0, -1),
			`Sure! ${says(fix(0, "One"))}`,
			JSON.stringify({ suggestions: [fix(0, "One")], note: "x" }),
			says(
				fix(1, "blank"),
				fix(3, "beyond"),
				fix(-1, "before"),
				fix(0.5, "half"),
				fix(0, "two\nlines"),
				fix(0, "one"),
				fix(0, "  "),
				fix(0, "nul\0"),
				fix(0, "\ud800"),
				fix(0, "One", ""),
				fix(0, "One", "r".repeat(400)),
				{ at: 0, after: "One" },
				{ at: "0", after: "One", reason: "text place" },
				{ ...fix(0, "One"), body: "whole note" },
			),
		]) {
			await it.edit({ body: `one\n\nthree ${line++}` });
			await it.look();
			(await model.next()).answer(answer);
			const note = await it.sees((n) => !n.looking);
			expect(note.suggestions).toEqual([]);
		}
		// Three wait at most, one for each paragraph, whatever the model sends.
		await it.edit({ body: "a\nb\nc\nd" });
		await it.look();
		(await model.next()).answer(
			`\`\`\`json\n${says(fix(0, "A"), fix(0, "AA"), fix(1, "B"), fix(2, "C"), fix(3, "D"))}\n\`\`\``,
		);
		const note = await it.sees((n) => n.suggestions.length > 0);
		expect(note.suggestions.map((s) => s.after)).toEqual(["A", "B", "C"]);
		await it.edit({ title: "full" });
		await it.look();
		expect(await model.quiet()).toBe(true);
		await it.close();
	});

	test("newer text replaces the run; what was read once is not read again", async () => {
		const it = await reading("draft");
		await it.edit({ body: "draft, longer" });
		await until(async () => it.call.signal.aborted || undefined);
		it.call.answer(says(fix(0, "stale")));
		await it.look();
		const call = await model.next();
		expect(JSON.parse(call.text).paragraphs).toEqual([
			{ at: 0, text: "draft, longer" },
		]);
		await it.look();
		call.answer(says(fix(0, "final")));
		expect(
			(await it.sees((n) => n.suggestions.length > 0)).suggestions,
		).toMatchObject([{ before: "draft, longer", after: "final" }]);
		await it.look();
		await it.look(false);
		await it.look();
		expect(await model.quiet()).toBe(true);
		// Closed, edited and opened again: the invitation still stands.
		await it.look(false);
		await it.edit({ body: "written while closed" });
		expect(await model.quiet()).toBe(true);
		await it.look();
		(await model.next()).answer(says());
		await it.sees((n) => !n.looking);
		await it.close();
	});

	const REVOKED: Record<string, (it: Desk) => Promise<unknown>> = {
		"closing the note": (it) => it.look(false),
		"losing the connection": (it) => it.close(),
		"archiving the note": (it) => it.send("POST", "/archive"),
		"sending the knight away": (it) => it.send("DELETE", "/knight"),
		"a lost login": async () => {
			app.state.refused = true;
		},
		"a closed gate": async () => app.gate(true),
		"an archived knight": () => app.agents.team.archive(undefined, "scout"),
	};
	for (const [name, revoke] of Object.entries(REVOKED))
		test(`${name} ends the run and drops its answer`, async () => {
			const it = await reading(`secret ${name}`);
			try {
				await revoke(it);
				await until(async () => it.call.signal.aborted || undefined);
			} finally {
				app.state.refused = false;
				app.gate(false);
				if (name === "an archived knight")
					await app.agents.team.restore("scout");
			}
			it.call.answer(says(fix(0, "leaked")));
			expect(await model.quiet()).toBe(true);
			const note = await it.get();
			expect(note).toMatchObject({ looking: false, suggestions: [] });
			expect(note.knight).toBe(
				name === "sending the knight away" ? null : "scout",
			);
			await it.close();
		});

	for (const name of ["a lost login", "a closed gate", "an archived knight"])
		test(`an answer that beats the notice of ${name} is not stored`, async () => {
			const it = await reading(`secret ${name}`);
			const revoked = REVOKED[name]?.(it);
			it.call.answer(says(fix(0, "leaked")));
			await revoked;
			await Bun.sleep(100);
			app.state.refused = false;
			app.gate(false);
			if (name === "an archived knight") await app.agents.team.restore("scout");
			expect((await it.get()).suggestions).toEqual([]);
			await it.close();
		});

	test("a run needs an open page of the same login, and ends with the last one", async () => {
		const it = await desk("mine");
		await it.invite();
		await it.look(true, crypto.randomUUID());
		expect(await model.quiet()).toBe(true);
		const second = await app.ready();
		const { page } = second.frames.find(ofType("ready")) as { page?: string };
		expect(page).not.toBe(it.page);
		await it.look();
		const call = await model.next();
		await it.look(true, page);
		await it.look(false);
		// The note is still open on the other page, which starts its own run.
		const other = await model.next();
		expect(call.signal.aborted).toBe(true);
		expect(other.text).toBe(call.text);
		second.close();
		await until(async () => other.signal.aborted || undefined);
		expect(await model.quiet()).toBe(true);
		await it.close();
	});

	test("one run at a time for a person, a gap between runs of one note, and a time limit", async () => {
		const first = await reading("one");
		const second = await desk("two");
		await second.invite();
		await second.look();
		expect(await model.quiet()).toBe(true);
		first.call.fail(new Error("model down"));
		const call = await model.next();
		expect(JSON.parse(call.text).paragraphs[0].text).toBe("two");
		call.answer(says());
		await second.sees((n) => !n.looking);
		const { runMs } = READING;
		try {
			READING.gapMs = 600;
			await second.edit({ body: "two, more" });
			await second.look();
			expect(await model.quiet(200)).toBe(true);
			const late = await model.next();
			late.answer(says());
			await second.sees((n) => !n.looking);
			Object.assign(READING, { gapMs: 0, runMs: 50 });
			await second.edit({ body: "two, slow" });
			await second.look();
			const slow = await model.next();
			await until(async () => slow.signal.aborted || undefined);
			await second.sees((n) => !n.looking);
		} finally {
			Object.assign(READING, { gapMs: 0, runMs });
		}
		await first.close();
		await second.close();
	});

	test("active knights the owner can talk to may be invited, one at a time", async () => {
		const it = await desk("who may read");
		const directory = app.agents.directory as unknown as {
			createAgent(agent: object): Promise<unknown>;
		};
		await directory.createAgent({
			name: "scout-1",
			displayName: "Helper",
			prompt: "Help.",
			parent: "scout",
		});
		await directory.createAgent({
			name: "gone",
			displayName: "Gone",
			prompt: "Gone.",
		});
		await app.agents.team.archive(undefined, "gone");
		for (const agent of ["scout-1", "gone", "nobody", "", 3, undefined])
			expect((await it.send("PUT", "/knight", { agent })).status).toBe(400);
		expect((await it.get()).knight).toBeNull();
		for (const agent of ["fixed", "guide"]) {
			const invited = await it.invite(agent);
			expect(await invited.json()).toMatchObject({ knight: agent, version: 1 });
			expect((await it.invite(agent)).status).toBe(200);
			const taken = await it.invite("scout");
			expect(taken.status).toBe(409);
			expect(await taken.json()).toEqual({ current: await it.get() });
			const left = await it.send("DELETE", "/knight");
			expect(await left.json()).toMatchObject({ knight: null });
		}
		await it.close();
	});

	test("leaving drops what waits; a new knight under an old name was never invited", async () => {
		const it = await proposed("plain", fix(0, "Plain."));
		const left = await it.send("DELETE", "/knight");
		expect(await left.json()).toMatchObject({ knight: null, suggestions: [] });
		const directory = app.agents.directory as unknown as {
			createAgent(agent: object): Promise<unknown>;
		};
		const again = { name: "reborn", displayName: "Reborn", prompt: "Read." };
		await directory.createAgent(again);
		await it.invite("reborn");
		(await model.next()).answer(says());
		await it.sees((n) => !n.looking);
		await app.agents.team.archive(undefined, "reborn");
		expect((await it.get()).knight).toBeNull();
		await app.agents.team.remove("reborn");
		await directory.createAgent(again);
		expect((await it.get()).knight).toBeNull();
		await it.edit({ body: "still private" });
		await it.look();
		expect(await model.quiet()).toBe(true);
		expect((await it.invite("scout")).status).toBe(200);
		(await model.next()).answer(says());
		await it.sees((n) => !n.looking);
		await it.close();
	});

	test("nobody else can invite, look, take or learn that a suggestion exists", async () => {
		const it = await proposed("private", fix(0, "Private."));
		const [sid] = ids(it.note);
		const absent = await app.request(`/${crypto.randomUUID()}/look`, "POST", {
			version: 1,
			open: true,
		});
		const hidden = [absent.status, await absent.text()];
		expect(hidden[0]).toBe(404);
		for (const who of ["other", "member"])
			for (const [method, path, body] of [
				["PUT", "/knight", { agent: "guide" }],
				["DELETE", "/knight", undefined],
				["POST", "/look", { version: 1, open: true }],
				["POST", `/suggestions/${sid}/take`, { version: 1 }],
				["POST", `/suggestions/${sid}/skip`, undefined],
			] as const) {
				const r = await app.request(`/${it.id}${path}`, method, body, who);
				expect([r.status, await r.text()]).toEqual(hidden);
			}
		expect(await it.get()).toEqual(it.note);
		await it.close();
	});

	test("open pages hear when a run starts and ends", async () => {
		const it = await desk("tell me");
		await it.invite();
		await it.client.take(ofType("pocket"));
		await it.look();
		const call: ModelCall = await model.next();
		const frame = { type: "pocket" as const, ids: [it.id] };
		expect(await it.client.take(ofType("pocket"))).toEqual(frame);
		expect((await it.get()).looking).toBe(true);
		call.answer(says(fix(0, "Tell me.")));
		expect(await it.client.take(ofType("pocket"))).toEqual(frame);
		expect(await it.get()).toMatchObject({
			looking: false,
			suggestions: [{ after: "Tell me." }],
		});
		await it.close();
	});
});
