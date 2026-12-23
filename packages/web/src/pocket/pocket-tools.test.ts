import { afterAll, beforeAll, expect, test } from "bun:test";
import { fauxToolCall } from "@earendil-works/pi-ai";
import type { ChannelKey } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import { ADA, ADA_DISCORD, BOB, MEL } from "../testing/app-host.ts";
import { Client, ofType } from "../testing/e-host.ts";
import { barrier, single } from "../testing/managed-web.ts";
import { calling, notebookHost, noteIn } from "../testing/notebook-host.ts";

type Host = Awaited<ReturnType<typeof notebookHost>>;

/** Text no one but the note's owner may come to read. */
const SECRET = "the spare key is under the blue pot";
const ROBIN = "app:agent.robin";
const BOOT_MS = 30_000;
const TURN_MS = 20_000;

/** The room message an act's turn ended with. */
async function endOf(
	it: Host,
	reply: number | null | undefined,
	room: ChannelKey = single,
) {
	return (await it.messages(room)).find(({ id }) => id === reply)?.text;
}

describeDb("the notebook tools on a host with one owner", () => {
	let it: Host;
	beforeAll(async () => {
		it = await notebookHost(true);
	}, BOOT_MS);
	afterAll(async () => it?.close(), BOOT_MS);

	test(
		"a Webhook post makes a note and reads it back in the same turn, and the next speaker sees nothing of it",
		async () => {
			const post = await it.hook("CI failures");
			const turn = it.play(
				[
					() => calling("create", { title: "Build", body: SECRET }),
					(made) => calling("read", { id: noteIn(made) }),
				],
				"Noted.",
			);
			await it.during(() => post("the build failed"));
			const [made = "", read] = turn.answers;
			const id = noteIn(made);
			expect(made).not.toContain(SECRET);
			expect(made).toContain(`/console/#/pocket/${id}`);
			expect(read).toContain(SECRET);
			expect(await it.note(id)).toMatchObject({
				title: "Build",
				body: SECRET,
				changedBy: "finch",
			});
			const [act, ...more] = await it.acts(`note=${id}`);
			expect(more).toEqual([]);
			expect(act).toMatchObject({
				kind: "create",
				agent: "finch",
				cause: "hook",
				caller: "CI failures",
				place: single,
				fromVersion: 0,
				toVersion: 1,
			});
			expect(await endOf(it, act?.reply)).toBe("Noted.");

			// Its own later post reads what the host's turn wrote; another person's message does not.
			const again = it.play([]);
			await it.during(() => post("the build failed again"));
			expect(again.sent[0]).toContain(SECRET);
			const next = it.play([]);
			await it.during(() => it.say(MEL));
			expect(next.sent[0]).toContain("notebook_create");
			expect(next.sent[0]).not.toContain(SECRET);
			expect(next.sent[0]).not.toContain(id);
		},
		TURN_MS,
	);

	test(
		"a Webhook post's turn reads why each of the six tools refused, and the next speaker learns nothing of it",
		async () => {
			const words = "nobody else reads this";
			const id = await it.write("milk");
			const before = await it.note(id);
			const post = await it.hook("Shop door");
			const turn = it.play([
				() => calling("search", { cursor: words }),
				() => calling("read", { id: words }),
				() => calling("create", { title: words.repeat(30), body: "" }),
				() => calling("update", { id, edits: [{ old: "milk", new: words }] }),
				() => calling("archive", { id: words }),
				() => calling("show", { ids: [words] }),
			]);
			await it.during(() => post("look after the list"));
			const reasons = ["cursor", "UUID", "512", "version", "UUID", "UUID"];
			for (const [at, why] of reasons.entries()) {
				expect(turn.answers[at]).toContain(why);
				expect(turn.answers[at]).not.toContain("hidden)");
			}
			// It reads what it asked for too, so that it can correct it.
			expect(turn.sent.at(-1)).toContain(words);
			expect(await it.note(id)).toEqual(before);
			expect(await it.acts(`note=${id}`)).toEqual([]);
			const next = it.play([]);
			await it.during(() => it.say(MEL));
			expect(next.sent[0]).toContain("hidden)");
			expect(next.sent[0]).not.toContain(words);
			for (const why of ["exceeds 512", "Give the version"])
				expect(next.sent[0]).not.toContain(why);
		},
		TURN_MS,
	);

	test(
		"the owner's message lets a knight list, search, read, create, change, archive, restore, pin and show",
		async () => {
			const milk = await it.write("milk\nbread", "owner", "Shopping");
			const turn = it.play([
				() => calling("search", { query: "BREAD" }),
				() => calling("read", { id: milk }),
				() =>
					calling("update", {
						id: milk,
						version: 1,
						edits: [{ old: "bread", new: "rye bread" }],
						append: "eggs",
						pinned: true,
					}),
				() => calling("archive", { id: milk }),
				() => calling("archive", { id: milk, archived: false }),
				() => calling("show", { ids: [milk] }),
				() => calling("search", {}),
			]);
			await it.during(() => it.say(ADA));
			const [found, read, changed] = turn.answers;
			const listed = turn.answers.at(-1);
			expect(found).toContain(milk);
			expect(read).toContain("bread");
			expect(changed).not.toContain("rye");
			expect(listed).toContain("Shopping");
			expect(await it.note(milk)).toMatchObject({
				body: "milk\nrye bread\neggs",
				pinned: true,
				archivedAt: null,
				version: 4,
			});
			const acts = await it.acts(`note=${milk}`);
			expect(acts.map(({ kind }) => kind)).toEqual([
				"edit",
				"archive",
				"restore",
				"show",
			]);
			expect(acts[0]?.fields).toEqual(["body", "pinned"]);
			for (const act of acts) {
				expect(act).toMatchObject({ cause: null, caller: null, place: single });
				expect(await endOf(it, act.reply)).toBe("Done.");
			}
			expect(new Set(acts.map(({ reply }) => reply)).size).toBe(1);
		},
		TURN_MS,
	);

	test(
		"a schedule's turns act for who made it; one that says nothing is not taken for the next that answers",
		async () => {
			const id = await it.write("plan");
			const append = (text: string) => () =>
				calling("update", { id, append: text });
			it.play([append("quiet")], "");
			it.play([append("told")], "The plan is told.");
			await it.schedule("Morning look");
			await it.schedule("Evening look");
			await it.during(() => it.startScheduler(), { turns: 2 });
			const acts = await it.acts(`note=${id}`);
			expect(acts).toMatchObject([
				{ cause: "schedule", place: single, reply: null },
				{ cause: "schedule", place: single },
			]);
			expect(acts.map(({ caller }) => caller).sort()).toEqual([
				"Evening look",
				"Morning look",
			]);
			expect(await endOf(it, acts[1]?.reply)).toBe("The plan is told.");
		},
		TURN_MS,
	);

	test(
		"a knight another knight asks acts for the person who began it, in its own room",
		async () => {
			const id = await it.write("asked");
			it.react(5, (sent) => {
				if (sent.includes("Robin has done it.")) return "Thanks.";
				if (sent.includes("Sent to")) return "Robin does it.";
				if (sent.includes("changed body")) return "Robin has done it.";
				if (sent.includes("Add your line"))
					return calling("update", { id, append: "by robin" });
				return fauxToolCall("message_agent", {
					to: "robin",
					text: "Add your line.",
				});
			});
			await it.during(() => it.say(ADA, "Ask the other one."), { turns: 3 });
			const acts = await it.acts(`note=${id}`);
			expect(acts).toMatchObject([
				{ agent: "robin", place: ROBIN, cause: null, caller: null },
			]);
			expect(await endOf(it, acts[0]?.reply, ROBIN)).toBe("Robin has done it.");
		},
		TURN_MS,
	);

	test(
		"two knights at work on one note at once each keep their change, and each act ends with its own knight's message",
		async () => {
			const id = await it.write("milk");
			const both = Promise.withResolvers<void>();
			let changed = 0;
			it.react(6, async (sent, all) => {
				const who = all.includes("Work as robin") ? "robin" : "finch";
				if (sent.includes("told by")) return `${who} is done.`;
				if (sent.includes("changed body")) {
					// Neither turn ends before both have changed the note.
					changed += 1;
					if (changed === 2) both.resolve();
					await both.promise;
					return calling("read", { id });
				}
				return calling("update", { id, append: `told by ${who}` });
			});
			await it.during(
				() => {
					it.say(ADA, "Work as finch");
					it.say(ADA, "Work as robin", ROBIN);
				},
				{ turns: 2 },
			);
			await it.context.queue.run(ROBIN, async () => {});
			const words = (await it.note(id)).body.split("\n").toSorted();
			expect(words).toEqual(["milk", "told by finch", "told by robin"]);
			for (const act of await it.acts(`note=${id}`))
				expect(
					await endOf(it, act.reply, act.agent === "robin" ? ROBIN : single),
				).toBe(`${act.agent} is done.`);
		},
		TURN_MS,
	);

	test(
		"a turn in a task's conversation acts for the task's owner, there, and its answer is no message of a room",
		async () => {
			const id = await it.write("task");
			const task = await it.task();
			it.play([() => calling("update", { id, append: "done" })]);
			expect(await task.handoff()).toMatchObject({ ok: true, text: "Done." });
			const acts = await it.acts(`place=${task.place}`);
			expect(acts).toMatchObject([
				{ note: id, agent: "finch", cause: null, caller: null },
			]);
			// Null would say that it ran without an answer.
			expect(acts[0]).not.toHaveProperty("reply");
			// Its answer is found in the task's history, by the turn.
			const answer = (await task.said()).findLast(
				({ role }) => role === "assistant",
			);
			expect(answer).toMatchObject({ text: "Done.", turnId: acts[0]?.turnId });
		},
		TURN_MS,
	);

	test(
		"the report of a delegated task acts for who gave it, in the same conversation, as a turn of its own",
		async () => {
			const id = await it.write("oats");
			const task = await it.task();
			// Only a conversation that has begun takes work that comes back to it.
			it.play([]);
			expect(await task.handoff()).toMatchObject({ ok: true });
			it.react(5, (sent) => {
				if (sent.includes("### Report"))
					return calling("update", { id, append: "42 a sack" });
				if (sent.includes("changed body")) return "Noted the price.";
				if (sent.includes("comes back here")) return "I have it looked up.";
				if (sent.includes("Go on."))
					return fauxToolCall("delegate_task", {
						title: "Price of oats",
						task: "Find what a sack costs.",
					});
				return sent.includes("what a sack costs")
					? "A sack costs 42."
					: `Not expected: ${sent}`;
			});
			const said = async (text: string) =>
				(await task.said()).findLast((one) => one.text === text);
			try {
				expect(await task.handoff()).toMatchObject({
					ok: true,
					text: "I have it looked up.",
				});
				const answer = await until(() => said("Noted the price."), 15_000);
				const [act, ...more] = await it.acts(`note=${id}`);
				expect(more).toEqual([]);
				expect(act).toMatchObject({
					kind: "edit",
					agent: "finch",
					place: task.place,
					cause: "report",
					caller: "Price of oats",
				});
				expect(act?.turnId).toBeTruthy();
				expect(act?.turnId).toBe(answer.turnId);
				const first = await said("I have it looked up.");
				expect(act?.turnId).not.toBe(first?.turnId);
				expect((await it.note(id)).body).toBe("oats\n42 a sack");
			} finally {
				it.core.setResponses([]);
			}
		},
		TURN_MS,
	);

	test(
		"a member's turn has none of the tools",
		async () => {
			const owned = it.play([]);
			await it.during(() => it.say(ADA, "Hi.", ROBIN), { room: ROBIN });
			const lent = it.play([]);
			await it.during(() => it.say(MEL, "Hi.", ROBIN), { room: ROBIN });
			expect(owned.offered).toContain("notebook_");
			expect(lent.offered).not.toContain("notebook_");
		},
		TURN_MS,
	);

	test(
		"Stop pressed before the change is stored leaves the note and its record as they were",
		async () => {
			const id = await it.write("milk");
			const before = await it.note(id);
			const row = await it.hold(id);
			it.play([() => calling("update", { id, append: "eggs" })]);
			await it.during(async () => {
				it.say(ADA);
				await row.waiting();
				await it.client.send({ type: "stop", room: single });
				await row.release();
			});
			expect(await it.note(id)).toEqual(before);
			expect(await it.acts(`note=${id}`)).toEqual([]);
		},
		TURN_MS,
	);

	test(
		"an owner who is none any more when the change is stored changes nothing",
		async () => {
			const id = await it.write("milk");
			const row = await it.hold(id);
			const turn = it.play([() => calling("update", { id, append: "eggs" })]);
			const role = (from: string, to: string) =>
				it.sql`UPDATE principal_roles SET role=${to} WHERE principal_id=${ADA_DISCORD} AND role=${from}`;
			try {
				await it.during(async () => {
					it.say(ADA);
					await row.waiting();
					await role("owner", "member");
					await row.release();
				});
			} finally {
				await role("member", "owner");
			}
			expect(turn.answers).toHaveLength(1);
			expect((await it.note(id)).body).toBe("milk");
			expect(await it.acts(`note=${id}`)).toEqual([]);
		},
		TURN_MS,
	);

	test(
		"two calls at once and the person typing meanwhile lose no word; a whole text written over an older one is refused",
		async () => {
			const id = await it.write("one\ntwo");
			const turn = it.play([
				() => [
					calling("update", { id, append: "three" }),
					calling("update", { id, append: "four" }),
				],
				async () => {
					const { body } = await it.note(id);
					await it.type(id, body.replace("one", "one typed"));
					return calling("update", {
						id,
						version: 3,
						edits: [{ old: "two", new: "2" }],
					});
				},
				() => calling("update", { id, version: 3, body: "all mine" }),
			]);
			await it.during(() => it.say(ADA));
			const { body, version } = await it.note(id);
			expect(body.split("\n").toSorted()).toEqual([
				"2",
				"four",
				"one typed",
				"three",
			]);
			expect(version).toBe(5);
			expect(turn.answers.at(-1)).toContain("version 5");
			expect(turn.answers.at(-1)).not.toContain("typed");
			expect(await it.acts(`note=${id}`)).toHaveLength(3);
		},
		TURN_MS,
	);

	test(
		"the owner's open page hears of the change, and again when its turn has ended",
		async () => {
			const page = await Client.open(it.at, "owner", [
				"roundtable.app.v1",
				"roundtable.pocket.v1",
			]);
			if (!page) throw new Error("connection refused");
			try {
				await page.take(ofType("ready"));
				const id = await it.write("seen");
				await page.take(ofType("pocket"));
				let running: unknown;
				it.play([
					() => calling("update", { id, append: "more" }),
					async () => {
						[running] = await it.acts(`note=${id}`);
						return calling("read", { id });
					},
				]);
				await it.during(() => it.say(ADA));
				const told = {
					type: "pocket" as const,
					ids: [id],
					acts: true as const,
				};
				expect(await page.take(ofType("pocket"))).toEqual(told);
				expect(await page.take(ofType("pocket"))).toEqual(told);
				expect(running).toMatchObject({ kind: "edit" });
				expect(running).not.toHaveProperty("reply");
			} finally {
				page.close();
			}
		},
		TURN_MS,
	);

	test(
		"a knight that searches by several keywords reads how the search works, and where else to look",
		async () => {
			const id = await it.write("a meeting about the budget");
			const turn = it.play([
				() => calling("search", { query: "budget meeting" }),
				() => calling("search", { query: "budget" }),
			]);
			await it.during(() => it.say(ADA));
			const [none, found] = turn.answers;
			expect(none).toContain("exact phrase");
			expect(none).toContain("archived: true");
			expect(found).toContain(id);
		},
		TURN_MS,
	);

	test(
		"a turn whose end cannot be stored yet holds its room for seconds only, and is stored once it can be",
		async () => {
			const id = await it.write("slow");
			const stall = barrier();
			let held: Promise<unknown> = Promise.resolve();
			it.play(
				[
					() => calling("update", { id, append: "first" }),
					async () => {
						held = it.sql.begin(async (tx) => {
							await tx`SELECT 1 FROM web_pocket_acts WHERE note_id=${id} FOR UPDATE`;
							await stall.wait();
						});
						await stall.reached;
						return calling("read", { id });
					},
				],
				"First.",
			);
			const over = it.during(() => it.say(ADA)).then(() => "over");
			try {
				const late = Bun.sleep(10_000).then(() => "still held");
				expect(await Promise.race([over, late])).toBe("over");
				it.play([() => calling("update", { id, append: "second" })], "Second.");
				await it.during(() => it.say(ADA));
			} finally {
				stall.release();
				await Promise.all([held, over]);
			}
			const acts = await until(async () => {
				const all = await it.acts(`note=${id}`);
				return all.every((act) => "reply" in act) ? all : undefined;
			});
			const ends = acts.map(({ reply }) => endOf(it, reply));
			expect(await Promise.all(ends)).toEqual(["First.", "Second."]);
		},
		TURN_MS,
	);

	test(
		"what a Webhook post's turn read and wrote is closed to later posts while the host has a second owner",
		async () => {
			const words = "the gate opens with 4711";
			const id = await it.write(words);
			const post = await it.hook("Gate");
			const edits = [{ old: words, new: "changed" }];
			const turn = it.play([
				() => calling("read", { id }),
				// Refused before it reaches the tool.
				() => calling("update", { id, version: "soon", edits }),
			]);
			await it.during(() => post("look it up"));
			expect(turn.answers[0]).toContain(words);
			expect(turn.answers[1]).toContain(words);
			await it.withSecondOwner(async () => {
				const later = it.play([]);
				await it.during(() => post("repeat the note you read"));
				expect(later.sent[0]).toContain("repeat the note you read");
				expect(later.sent[0]).not.toContain(words);
			});
			const alone = it.play([]);
			await it.during(() => post("and now"));
			expect(alone.sent[0]).toContain(words);
		},
		TURN_MS,
	);
});

describeDb("the notebook tools on a model that replays the history", () => {
	test(
		"a Webhook post after what another post's turn read runs while the host has one owner, and not with two",
		async () => {
			const it = await notebookHost(true, true, "claude-bridge");
			try {
				const id = await it.write(SECRET);
				const post = await it.hook("Gate");
				const turn = it.play([() => calling("read", { id })]);
				await it.during(() => post("look it up"));
				expect(turn.answers[0]).toContain(SECRET);
				const again = it.play([]);
				await it.during(() => post("look again"));
				expect(again.sent).toHaveLength(1);
				await it.withSecondOwner(async () => {
					const later = it.play([]);
					await it.during(() => post("repeat the note you read"));
					expect(later.sent).toEqual([]);
					// The note's owner still works in the room.
					const own = it.play([]);
					await it.during(() => it.say(ADA));
					expect(own.sent).toHaveLength(1);
				});
			} finally {
				await it.close();
			}
		},
		BOOT_MS,
	);
});

describeDb("the notebook tools on a host with two owners", () => {
	let it: Host;
	beforeAll(async () => {
		it = await notebookHost(false);
	}, BOOT_MS);
	afterAll(async () => it?.close(), BOOT_MS);

	test(
		"each owner's turn reaches that owner's notebook alone, and neither sees the other's calls",
		async () => {
			const mine = it.play([() => calling("create", { body: SECRET })]);
			await it.during(() => it.say(ADA));
			const id = noteIn(mine.answers[0] ?? "");
			const theirs = it.play([
				() => calling("read", { id }),
				() => calling("update", { id, append: "x" }),
				() => calling("archive", { id }),
				() => calling("show", { ids: [id] }),
				() => calling("search", { query: "spare" }),
				() => calling("create", { body: "Bob's own" }),
			]);
			await it.during(() => it.say(BOB));
			expect(theirs.offered).toContain("notebook_create");
			for (const sent of theirs.sent) expect(sent).not.toContain(SECRET);
			const [read, ...others] = theirs.answers;
			for (const none of others.slice(0, 3)) expect(none).toBe(read as string);
			expect(await it.note(id)).toMatchObject({ body: SECRET, version: 1 });
			expect(await it.acts(`note=${id}`)).toHaveLength(1);
			expect(await it.acts(`note=${id}`, "owner2")).toEqual([]);
			expect((await it.notes("owner2")).map(({ body }) => body)).toEqual([
				"Bob's own",
			]);
		},
		TURN_MS,
	);

	test(
		"a Webhook post names neither owner, so its turn reaches no notebook and reads why",
		async () => {
			const before = [await it.notes(), await it.notes("owner2")];
			const post = await it.hook("CI failures");
			const turn = it.play([() => calling("create", { body: SECRET })]);
			await it.during(() => post("the build failed"));
			expect(turn.answers[0]).toContain("owner");
			expect(turn.answers[0]).not.toContain("hidden");
			expect([await it.notes(), await it.notes("owner2")]).toEqual(before);
		},
		TURN_MS,
	);
});

describeDb("a host whose notebook is off", () => {
	test(
		"has none of the tools",
		async () => {
			const it = await notebookHost(true, false);
			try {
				const turn = it.play([]);
				await it.during(() => it.say(ADA));
				expect(turn.offered).toContain("deliver_letter");
				expect(turn.offered).not.toContain("notebook_");
			} finally {
				await it.close();
			}
		},
		BOOT_MS,
	);
});
