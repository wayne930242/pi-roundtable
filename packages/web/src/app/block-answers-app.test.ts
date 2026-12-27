import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import type {
	BlockFields,
	MessagesView,
	RoomMessage,
	ServerFrame,
} from "../api-types.ts";
import { until } from "../testing/app-fixture.ts";
import {
	ADA_DISCORD,
	activity,
	type Booted,
	boot,
	Client,
	ofType,
	rest,
	SCOUT,
} from "../testing/app-host.ts";

const OPTIONS = (first: string, second: string) =>
	["```options", `- title: ${first}`, `- title: ${second}`, "```"].join("\n");

/** The first frame the tab has received from its `from`th on that `match` accepts, whatever order the others came in; waits a few seconds. */
async function waitFor<T extends ServerFrame>(
	tab: Client,
	match: (frame: ServerFrame) => frame is T,
	from?: number,
): Promise<T>;
async function waitFor(
	tab: Client,
	match: (frame: ServerFrame) => boolean,
	from?: number,
): Promise<ServerFrame>;
async function waitFor(
	tab: Client,
	match: (frame: ServerFrame) => boolean,
	from = 0,
): Promise<ServerFrame> {
	const deadline = Date.now() + 4000;
	for (;;) {
		const found = tab.frames.slice(from).find(match);
		if (found) return found;
		if (Date.now() > deadline)
			throw new Error(
				`no frame arrived; got ${tab.frames.map((f) => f.type).join(", ")}`,
			);
		await Bun.sleep(10);
	}
}

describeDb("an interactive block answered over a real host", () => {
	let app: Booted;
	beforeAll(async () => {
		app = await boot({ auth: "verifier" });
	}, 30_000);
	afterAll(async () => {
		await app.stop();
	});

	const open = async (who = "owner") => {
		const tab = await Client.open(app, { "x-actor": who });
		if (!tab) throw new Error(`${who} was refused`);
		await waitFor(tab, ofType("ready"));
		return tab;
	};
	const history = async (): Promise<RoomMessage[]> =>
		(
			(await (
				await rest(app, `rooms/${encodeURIComponent(SCOUT)}/messages`)
			).json()) as MessagesView
		).messages;

	/** The agent replies to `marker` with a block; resolves to the stored reply. */
	async function asked(tab: Client, marker: string, block: string) {
		app.scripts.set(marker, async () => ({
			ok: true,
			text: `Choose.\n\n${block}`,
		}));
		tab.send({ type: "send", id: `ask-${marker}`, room: SCOUT, text: marker });
		const frame = await waitFor(
			tab,
			(one) =>
				one.type === "message" &&
				one.message.agent === "scout" &&
				one.message.text.includes(block),
		);
		if (frame.type !== "message") throw new Error("expected a message");
		return frame.message;
	}
	const answerOf = (
		reply: RoomMessage,
		title: string,
		id = `a-${title}`,
		block = 0,
	) => ({
		type: "block_answer",
		id,
		room: SCOUT,
		message: reply.id,
		block,
		answer: { kind: "pick", fields: [["picked", title]] },
	});
	/** A turn that runs until released, so an answer sent meanwhile is steered or queued. */
	function holdTurn(marker: string) {
		const gate = Promise.withResolvers<void>();
		app.scripts.set(marker, async () => {
			await gate.promise;
			return { ok: true, text: `held ${marker}` };
		});
		return gate.resolve;
	}
	const lockedWith =
		(reply: RoomMessage, fields: BlockFields | undefined) =>
		(frame: ServerFrame) =>
			frame.type === "edited" &&
			frame.message.id === reply.id &&
			JSON.stringify(frame.message.answers?.[0]?.fields) ===
				JSON.stringify(fields);

	test("an answer to an idle room starts a turn that reads it as the owner's message, and the block locks on every socket and in history", async () => {
		const tab = await open();
		const other = await open();
		const reply = await asked(tab, "ask-idle", OPTIONS("SQLite", "Postgres"));
		tab.send(answerOf(reply, "SQLite"));
		const accepted = await waitFor(
			tab,
			(frame) => frame.type === "accepted" && frame.id === "a-SQLite",
		);
		expect(accepted).toMatchObject({
			room: SCOUT,
			message: { kind: "owner", author: "Ada", text: 'User picked "SQLite".' },
		});
		// The turn the answer started read exactly that text, as the owner's; it starts after the message is accepted.
		const turn = await until(async () =>
			app.seen.find((request) =>
				request.text.includes('User picked "SQLite".'),
			),
		);
		expect(turn?.channel).toBe(SCOUT);
		expect(turn?.handle?.generated).toBeUndefined();
		expect(turn?.speaker).toMatchObject({ tier: "owner" });
		// The other tab sees the answer as a message and the block locked.
		await waitFor(
			other,
			(frame) =>
				frame.type === "message" &&
				frame.message.text === 'User picked "SQLite".',
		);
		await waitFor(other, lockedWith(reply, [["picked", "SQLite"]]));
		await waitFor(tab, lockedWith(reply, [["picked", "SQLite"]]));
		const stored = (await history()).find((one) => one.id === reply.id);
		expect(stored?.answers).toEqual([
			{ block: 0, fields: [["picked", "SQLite"]] },
		]);
		tab.close();
		other.close();
	});

	test("a second answer, from any tab, is refused with what answered the block, and starts no turn", async () => {
		const tab = await open();
		const other = await open();
		const reply = await asked(tab, "ask-twice", OPTIONS("Red", "Blue"));
		tab.send(answerOf(reply, "Red", "first"));
		await waitFor(
			tab,
			(frame) => frame.type === "accepted" && frame.id === "first",
		);
		const before = app.seen.length;
		other.send(answerOf(reply, "Blue", "second"));
		const refused = await waitFor(other, ofType("block_refused"));
		expect(refused).toMatchObject({
			id: "second",
			room: SCOUT,
			message: reply.id,
			block: 0,
			code: "answered",
			fields: [["picked", "Red"]],
		});
		await Bun.sleep(150);
		expect(
			app.seen.slice(before).some((request) => request.text.includes("Blue")),
		).toBe(false);
		tab.close();
		other.close();
	});

	for (const origin of ["own", "schedule", "unknown"] as const)
		test(`steering with a block answer keeps the ${origin} question's origin`, async () => {
			const tab = await open();
			const block = OPTIONS("steer-me", "other");
			const question = async () => {
				if (origin === "own") return asked(tab, "ask-steer", block);
				if (origin === "schedule") {
					app.scripts.set("scheduled-question", async () => ({
						ok: true,
						text: block,
					}));
					await app.host.conversations.background({
						channel: SCOUT,
						target: "owner",
						tier: "owner",
						turnId: crypto.randomUUID(),
						author: { principalId: ADA_DISCORD, id: ADA_DISCORD, name: "Ada" },
						text: "scheduled-question",
						report: true,
						cause: { kind: "schedule", name: "Morning" },
					});
				} else {
					const sql = app.host.context.database();
					await sql`INSERT INTO web_room_messages (room,kind,agent,author_name,text) VALUES (${SCOUT},'agent','scout','Scout',${block})`;
				}
				const message = (await history()).at(-1);
				if (!message || message.text !== block)
					throw new Error("missing question");
				return message;
			};
			const reply = await question();
			const release = holdTurn("hold-steer-answer");
			const mark = tab.frames.length;
			tab.send({
				type: "send",
				id: "h1",
				room: SCOUT,
				text: "hold-steer-answer",
			});
			try {
				await waitFor(tab, activity(SCOUT, { typing: true }), mark);
				const current = app.seen.at(-1);
				expect(current?.handle?.generated).toBeUndefined();
				tab.send({
					...answerOf(reply, "steer-me"),
					byMessage: true,
					questionOwner: ADA_DISCORD,
				});
				const accepted = await waitFor(
					tab,
					(frame) => frame.type === "accepted" && frame.id === "a-steer-me",
				);
				if (accepted.type !== "accepted") throw new Error("expected accepted");
				await waitFor(
					tab,
					(frame) =>
						frame.type === "edited" &&
						frame.message.id === accepted.message.id &&
						frame.message.delivery === "steered",
				);
				expect(current?.handle?.generated === true).toBe(origin !== "own");
			} finally {
				release();
				await waitFor(tab, activity(SCOUT, { typing: false }), mark);
				tab.close();
			}
		});

	test("an answer that waits for its turn can be cancelled, and the block opens again", async () => {
		const tab = await open();
		const reply = await asked(tab, "ask-queued", OPTIONS("first", "second"));
		const release = holdTurn("hold-queue-answer");
		const mark = tab.frames.length;
		tab.send({
			type: "send",
			id: "h2",
			room: SCOUT,
			text: "hold-queue-answer",
		});
		await waitFor(tab, activity(SCOUT, { typing: true }), mark);
		tab.send(answerOf(reply, "second"));
		const accepted = await waitFor(
			tab,
			(frame) => frame.type === "accepted" && frame.id === "a-second",
		);
		if (accepted.type !== "accepted") throw new Error("expected accepted");
		await waitFor(
			tab,
			(frame) =>
				frame.type === "edited" &&
				frame.message.id === accepted.message.id &&
				frame.message.delivery === "queued",
		);
		await waitFor(tab, lockedWith(reply, [["picked", "second"]]));
		tab.send({
			type: "cancel_queued",
			room: SCOUT,
			message: accepted.message.id,
		});
		const reopened = await waitFor(
			tab,
			(frame) =>
				frame.type === "edited" &&
				frame.message.id === reply.id &&
				frame.message.answers === undefined,
		);
		expect(reopened.type).toBe("edited");
		expect(
			(await history()).find((one) => one.id === reply.id)?.answers,
		).toBeUndefined();
		// Answered again, the block takes it.
		tab.send(answerOf(reply, "first", "again"));
		await waitFor(
			tab,
			(frame) => frame.type === "accepted" && frame.id === "again",
		);
		release();
		tab.close();
	});

	test("a queued answer cannot be edited, since its block would keep the old pick; cancelling it still reopens the block", async () => {
		const tab = await open();
		const reply = await asked(tab, "ask-edit", OPTIONS("first", "second"));
		const release = holdTurn("hold-edit-answer");
		const mark = tab.frames.length;
		tab.send({
			type: "send",
			id: "h3",
			room: SCOUT,
			text: "hold-edit-answer",
		});
		await waitFor(tab, activity(SCOUT, { typing: true }), mark);
		tab.send(answerOf(reply, "second", "a-edit"));
		const accepted = await waitFor(
			tab,
			(frame) => frame.type === "accepted" && frame.id === "a-edit",
		);
		if (accepted.type !== "accepted") throw new Error("expected accepted");
		const queued = await waitFor(
			tab,
			(frame) =>
				frame.type === "edited" &&
				frame.message.id === accepted.message.id &&
				frame.message.delivery === "queued",
		);
		if (queued.type !== "edited") throw new Error("expected edited");
		// The page hides Edit by this mark.
		expect(queued.message.answer).toBe(true);
		const before = tab.frames.length;
		tab.send({
			type: "edit_queued",
			room: SCOUT,
			message: accepted.message.id,
			text: "something else entirely",
		});
		const refused = await waitFor(tab, ofType("refused"), before);
		expect(refused).toMatchObject({ code: "answer_locked" });
		const stored = (await history()).find(
			(one) => one.id === accepted.message.id,
		);
		expect(stored?.text).toBe(accepted.message.text);
		expect(stored?.answer).toBe(true);
		expect(
			(await history()).find((one) => one.id === reply.id)?.answers,
		).toEqual([{ block: 0, fields: [["picked", "second"]] }]);
		tab.send({
			type: "cancel_queued",
			room: SCOUT,
			message: accepted.message.id,
		});
		await waitFor(
			tab,
			(frame) =>
				frame.type === "edited" &&
				frame.message.id === reply.id &&
				frame.message.answers === undefined,
		);
		release();
		tab.close();
	});

	test("a block of an earlier conversation and a room that is not the app's are refused", async () => {
		const tab = await open();
		const reply = await asked(tab, "ask-old", OPTIONS("a", "b"));
		tab.send({ ...answerOf(reply, "a", "r1"), room: "app:agent.nobody" });
		expect(await waitFor(tab, ofType("block_refused"))).toMatchObject({
			id: "r1",
			code: "unknown_room",
		});
		expect(
			(
				await rest(app, `rooms/${encodeURIComponent(SCOUT)}/start-over`, {
					method: "POST",
				})
			).status,
		).toBe(200);
		tab.send(answerOf(reply, "a", "old"));
		expect(
			await waitFor(
				tab,
				(frame) => frame.type === "block_refused" && frame.id === "old",
			),
		).toMatchObject({
			id: "old",
			code: "unanswerable",
		});
		tab.close();
	});
});
