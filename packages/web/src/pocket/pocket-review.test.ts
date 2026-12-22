import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { ConfigError } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type { PocketNote } from "../api-types.ts";
import { ZH_TW } from "../i18n/zh-tw.ts";
import { until } from "../testing/app-fixture.ts";
import { ofType } from "../testing/e-host.ts";
import { FakeModel } from "../testing/fake-completions.ts";
import { fix, openDesk, readingDesk, says } from "../testing/pocket-desk.ts";
import { pocketHost } from "../testing/pocket-host.ts";
import { READING } from "./limits.ts";
import { proposals } from "./reading.ts";

// Each case is one finding of the server's review, by its number.

describeDb("a team that changes its id", () => {
	test("F001: keeps its notes with their tasks, knight and suggestions, boot after boot", async () => {
		const from = crypto.randomUUID();
		const model = new FakeModel();
		const old = await pocketHost(true, false, [model.plugin], { team: from });
		let before: PocketNote;
		try {
			const it = await readingDesk(old, model, "One");
			await old.task(it.id, {
				requestId: crypto.randomUUID(),
				title: "Work",
				assignee: null,
			});
			it.call.answer(says(fix(0, "One.")));
			before = await it.sees((n) => n.suggestions.length > 0 && !n.looking);
			await it.close();
		} finally {
			await old.stop();
		}
		expect(before).toMatchObject({
			knight: "scout",
			tasks: [{ title: "Work" }],
			suggestions: [{ after: "One." }],
		});
		const team = crypto.randomUUID();
		for (let boot = 0; boot < 2; boot++) {
			const app = await pocketHost(true, false, [], {
				team,
				formerIds: [from],
			});
			try {
				expect(await app.put(before.id)).toEqual(before);
			} finally {
				await app.stop();
			}
		}
	}, 30_000);

	test("F001: finds every reference between a team's rows checked only once all have moved", async () => {
		const app = await pocketHost();
		try {
			// The move takes one table after another, so a check before its commit finds half a team.
			const early = await app.sql`
				SELECT conrelid::regclass::text AS "table", conname AS reference FROM pg_constraint c
				WHERE contype = 'f' AND NOT condeferred AND connamespace = current_schema()::regnamespace
				AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.conrelid
					AND a.attnum = ANY (c.conkey) AND a.attname IN ('team_id', 'guild_id'))
				ORDER BY 1, 2`;
			expect([...early]).toEqual([]);
		} finally {
			await app.stop();
		}
	}, 20_000);
});

describeDb("a knight whose model is not on the host", () => {
	test("F003: the note says that it cannot read, and does not go on thinking", async () => {
		const app = await pocketHost(true, false, [], {
			model: "absent-package/one",
		});
		try {
			const it = await openDesk(app, "Anyone there?");
			await it.invite();
			expect(await it.get()).toMatchObject({ unable: false });
			await it.look();
			expect(await it.sees((n) => n.unable)).toMatchObject({
				knight: "scout",
				looking: false,
				suggestions: [],
			});
			// The other knights of a host may have a model, so the word goes with the one it is about.
			await it.send("DELETE", "/knight");
			expect(await it.get()).toMatchObject({ knight: null, unable: false });
			await it.close();
		} finally {
			await app.stop();
		}
	}, 20_000);
});

describeDb("a note that is open for its knight", () => {
	const model = new FakeModel();
	/** How long a page is out of view before its notes count as closed. */
	const AWAY_MS = 250;
	const usual = { ...READING };
	let app: Awaited<ReturnType<typeof pocketHost>>;
	beforeAll(async () => {
		Object.assign(READING, {
			gapMs: 0,
			settleMs: 0,
			watchMs: 25,
			awayMs: AWAY_MS,
		});
		app = await pocketHost(true, false, [model.plugin]);
	});
	afterAll(async () => {
		Object.assign(READING, usual);
		await app?.stop();
	});
	/** A person has one reading at a time, so a case that fails must not leave the next one waiting for its own. */
	afterEach(async () => {
		app.state.expires = undefined;
		do for (const call of model.calls) call.answer(says());
		while (!(await model.quiet(50)) && (await model.next()));
	});
	const reading = (body: string) => readingDesk(app, model, body);
	type Reading = Awaited<ReturnType<typeof reading>>;
	const view = ({ client }: Pick<Reading, "client">, visible: boolean) =>
		client.send({ type: "visibility", visible });
	const textOf = ({ text }: { text: string }): string =>
		JSON.parse(text).paragraphs[0].text;

	test("F002: is closed while its page is out of view for more than a glance, and read again when it is back", async () => {
		const it = await reading("written before");
		view(it, false);
		await Bun.sleep(AWAY_MS / 3);
		view(it, true);
		await Bun.sleep(AWAY_MS * 1.5);
		expect(it.call.signal.aborted).toBe(false);

		view(it, false);
		await until(async () => it.call.signal.aborted || undefined);
		it.call.answer(says(fix(0, "too late")));
		await it.edit({ body: "written on another page" });
		expect(await model.quiet(AWAY_MS)).toBe(true);
		expect(await it.get()).toMatchObject({ looking: false, suggestions: [] });

		view(it, true);
		const call = await model.next();
		expect(textOf(call)).toBe("written on another page");
		call.answer(says());
		await it.sees((n) => !n.looking);
		await it.close();
	});

	test("F002: is not read when its time comes and nobody has it in view", async () => {
		const it = await reading("first");
		it.call.answer(says());
		await it.sees((n) => !n.looking);
		try {
			READING.gapMs = 3 * AWAY_MS;
			await it.edit({ body: "second" });
			await it.look();
			view(it, false);
			expect(await model.quiet(5 * AWAY_MS)).toBe(true);
			view(it, true);
			const call = await model.next();
			expect(textOf(call)).toBe("second");
			call.answer(says());
			await it.sees((n) => !n.looking);
		} finally {
			READING.gapMs = 0;
		}
		await it.close();
	});

	test("F003: the word that its knight cannot read goes once the model answers", async () => {
		const it = await reading("hello");
		it.call.fail(new ConfigError("model gone/one is not available"));
		await it.sees((n) => n.unable && !n.looking);
		await it.look();
		(await model.next()).answer(says());
		expect(await it.sees((n) => !n.looking)).toMatchObject({ unable: false });
		// A model that fails for once is there all the same.
		await it.edit({ body: "hello again" });
		await it.look();
		(await model.next()).fail(new Error("overloaded"));
		expect(await it.sees((n) => !n.looking)).toMatchObject({ unable: false });
		await it.close();
	});

	test("F005: stays open when a check of the login ends after its run", async () => {
		const it = await reading("private");
		await it.sees((n) => n.looking);
		// The next to ask is the watch of the run, which nothing else overtakes here.
		const asked = Promise.withResolvers<void>();
		const answered = Promise.withResolvers<void>();
		app.state.hold = () => {
			app.state.hold = undefined;
			asked.resolve();
			return answered.promise;
		};
		await asked.promise;
		await it.send("DELETE", "/knight");
		await until(async () => it.call.signal.aborted || undefined);
		await it.sees((n) => !n.looking);
		answered.resolve();
		await Bun.sleep(100);
		// Nobody looked anew: the page has had the note open all along.
		await it.invite();
		(await model.next()).answer(says());
		await it.sees((n) => !n.looking);
		await it.close();
	});

	test("F005: is read for the other page that has it open when the login of the first one ends", async () => {
		const it = await openDesk(app, "shared");
		await it.invite();
		const second = await app.ready();
		const { page } = second.frames.find(ofType("ready")) as { page?: string };
		app.state.expires = new Date(Date.now() + 800);
		await it.look();
		app.state.expires = undefined;
		const first = await model.next();
		await it.look(true, page);
		const other = await model.next();
		expect(first.signal.aborted).toBe(true);
		expect(textOf(other)).toBe("shared");
		other.answer(says(fix(0, "Shared.")));
		await it.sees((n) => n.suggestions.length > 0);
		second.close();
		await it.close();
	});

	test("F010: a request that fails is logged by the kind of its error, never by its text", async () => {
		const it = await openDesk(app, "plain");
		await it.invite();
		const warn = spyOn(app.logger, "warn");
		const sources = spyOn(app.agents, "workSources").mockImplementationOnce(
			// The database names what it did not find, as it would quote a note.
			() => app.sql`SELECT * FROM a_secret_of_the_note` as never,
		);
		try {
			const response = await it.send("PUT", "", {});
			expect(response.status).toBe(500);
			const { error } = (await response.json()) as { error: string };
			expect(error).toBe("The notebook is unavailable.");
			expect(ZH_TW[error]).toBeString();
			expect(warn.mock.calls as unknown[][]).toContainEqual([
				{ error: "PostgresError", code: "42P01" },
				"pocket request failed",
			]);
			expect(JSON.stringify(warn.mock.calls)).not.toContain("a_secret");
		} finally {
			warn.mockRestore();
			sources.mockRestore();
		}
		await it.close();
	});
});

const CODER = "\u{1f469}\u200d\u{1f4bb}";
/** "I want to go", in Persian, whose first word needs the joiner it holds. */
const PERSIAN = "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645";

test("F008: a proposal brings no unseen character into the note, and keeps those its paragraph had", () => {
	const taken = (before: string, after: string, reason?: string) =>
		proposals(says(fix(0, after, reason)), before).kept.map((one) => one.after);
	for (const unseen of [
		"\u202e", // right-to-left override
		"\u2066", // left-to-right isolate
		"\u200f", // right-to-left mark
		"\u061c", // Arabic letter mark
		"\u200b", // zero width space
		"\u200c",
		"\u200d",
		"\u2060", // word joiner
		"\ufeff",
		"\u00ad", // soft hyphen
		"\u2028", // line separator
		"\u2029",
		"\u0085",
		"\u001b",
		"\u3164", // Hangul filler
		"\u{e0041}", // tag
		"\ufe0f", // variation selector, beside a letter
	]) {
		const name = `U+${unseen.codePointAt(0)?.toString(16)}`;
		expect([name, taken("pay pal", `pay${unseen}pal`)]).toEqual([name, []]);
		expect([name, taken("pay pal", "paypal", `so${unseen}so`)]).toEqual([
			name,
			[],
		]);
	}
	for (const [before, after] of [
		[`Ask the ${CODER}`, `Ask the ${CODER} today`],
		[PERSIAN, `${PERSIAN} \u0628\u0631\u0648\u0645`],
		["one\ttwo", "one\ttwo\tthree"],
		["I like it", "I like it \u2764\ufe0f"],
		["\u200bpasted", "\u200bpasted here"],
	] as const)
		expect(taken(before, after, "clearer")).toEqual([after]);
	expect(taken(`Ask the ${CODER}`, "Ask", `The ${CODER} knows`)).toEqual([
		"Ask",
	]);
});
