import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { resolveCharacter } from "../../characters/index.ts";
import { AgentError } from "../domain/errors.ts";
import {
	describeDb,
	openTestStore,
	TEST_GUILD,
	type TestStore,
	testDatabaseUrl,
} from "../testing/database.ts";
import { PgAgentStore } from "./agent-store.ts";

// Runs against a real PostgreSQL, only when ROUNDTABLE_TEST_DATABASE_URL is set.
describeDb("PostgreSQL", () => {
	let store: TestStore<PgAgentStore>;

	const seed = (name: string, channelId?: string) => ({
		name,
		displayName: name.toUpperCase(),
		prompt: `You are ${name}.`,
		avatarPrompt: `A portrait of ${name}.`,
		...(channelId ? { channelId } : {}),
	});

	beforeEach(async () => {
		await store?.close();
		const admin = new SQL(testDatabaseUrl);
		for (const table of [
			"agents",
			"agent_groups",
			"agent_group_messages",
			"agent_group_cursors",
			"agent_latest_conversation",
			"prompt_history",
		])
			await admin.unsafe(`DROP TABLE IF EXISTS ${table}`);
		await admin.close();
		store = await openTestStore(PgAgentStore, TEST_GUILD);
		await store.seed([
			seed("coordinator", "100"),
			seed("infra"),
			seed("doctor"),
		]);
	});

	afterAll(async () => {
		await store.close();
	});

	describe("temp knights", () => {
		test("a temp knight is an ordinary row with a parent, which starts out working", async () => {
			await store.createAgent({
				name: "infra-1",
				displayName: "Scout",
				prompt: "You scout.",
				parent: "infra",
			});
			const helper = store.agent("infra-1");
			expect(helper?.parent).toBe("infra");
			expect(helper?.finishedAt).toBeUndefined();
			expect(store.agent("infra")?.parent).toBeUndefined();
			expect(store.helpersOf("infra").map((a) => a.name)).toEqual(["infra-1"]);
			expect(store.helpersOf("doctor")).toEqual([]);
		});

		test("the parent must be an active, permanent knight: depth is one", async () => {
			await expect(
				store.createAgent({
					name: "ghost-1",
					displayName: "Ghost",
					prompt: "x",
					parent: "ghost",
				}),
			).rejects.toBeInstanceOf(AgentError);
			await store.createAgent({
				name: "infra-1",
				displayName: "Scout",
				prompt: "x",
				parent: "infra",
			});
			await expect(
				store.createAgent({
					name: "infra-2",
					displayName: "Deeper",
					prompt: "x",
					parent: "infra-1",
				}),
			).rejects.toThrow("cannot make temp knights");
			await store.archiveAgent("doctor");
			await expect(
				store.createAgent({
					name: "doctor-1",
					displayName: "Late",
					prompt: "x",
					parent: "doctor",
				}),
			).rejects.toThrow("archived");
		});

		test("setFinished stamps and clears, says whether it changed anything, and leaves a permanent knight alone", async () => {
			await store.createAgent({
				name: "infra-1",
				displayName: "Scout",
				prompt: "x",
				parent: "infra",
			});
			expect(await store.setFinished("infra-1", true)).toBe(true);
			expect(await store.setFinished("infra-1", true)).toBe(false);
			expect(store.agent("infra-1")?.finishedAt).toBeInstanceOf(Date);
			expect(await store.setFinished("infra-1", false)).toBe(true);
			expect(store.agent("infra-1")?.finishedAt).toBeUndefined();
			expect(await store.setFinished("infra", true)).toBe(false);
			expect(await store.setFinished("nobody", true)).toBe(false);
			expect(store.agent("infra")?.finishedAt).toBeUndefined();
		});

		test("the parent and the stamp survive a restart, and a restore comes back finished", async () => {
			await store.createAgent({
				name: "infra-1",
				displayName: "Scout",
				prompt: "x",
				parent: "infra",
			});
			await store.setFinished("infra-1", true);
			await store.archiveAgent("infra-1");
			const again = await openTestStore(PgAgentStore, TEST_GUILD);
			try {
				expect(again.agent("infra-1")).toMatchObject({
					parent: "infra",
					status: "archived",
				});
				expect(again.agent("infra-1")?.finishedAt).toBeInstanceOf(Date);
				await again.setFinished("infra-1", false);
				await again.restoreAgent("infra-1");
				// A restored temp knight has nothing running.
				expect(again.agent("infra-1")?.finishedAt).toBeInstanceOf(Date);
				expect(again.agent("infra-1")?.status).toBe("active");
			} finally {
				await again.close();
			}
		});

		test("a temp knight is no group member", async () => {
			await store.createAgent({
				name: "infra-1",
				displayName: "Scout",
				prompt: "x",
				parent: "infra",
			});
			await expect(
				store.createGroup({
					name: "desk",
					displayName: "Desk",
					members: ["infra", "infra-1"],
					host: "infra",
				}),
			).rejects.toThrow("temp knight");
		});
	});

	describe("conversations", () => {
		test("the conversation an agent last ran a turn in survives a restart, per agent and per guild", async () => {
			await store.conversations.note("infra", "app:agent.infra");
			await store.conversations.note("doctor", "discord:300");
			await store.conversations.note("infra", "discord:200");
			await store.conversations.note("infra", "app:agent.infra");
			const restarted = await openTestStore(PgAgentStore, TEST_GUILD);
			try {
				expect(restarted.conversations.latest("infra")).toBe("app:agent.infra");
				expect(restarted.conversations.latest("doctor")).toBe("discord:300");
				expect(restarted.conversations.latest("coordinator")).toBeUndefined();
			} finally {
				await restarted.close();
			}
			const other = await openTestStore(PgAgentStore, "another-guild");
			try {
				expect(other.conversations.latest("infra")).toBeUndefined();
			} finally {
				await other.close();
			}
		});
	});

	describe("agents", () => {
		test("a changed prompt is kept in the agent's prompt history with who changed it and the text it replaced", async () => {
			await store.updateAgent("infra", { prompt: "First." }, "Riley");
			// Nothing to keep when the prompt is the same or is not part of the change.
			await store.updateAgent("infra", { prompt: "First." }, "Riley");
			await store.updateAgent("infra", { displayName: "Infra 2" }, "Riley");
			await store.updateAgent("infra", { prompt: "Second." }, "doctor");
			const versions = await store.promptHistory("infra");
			expect(
				versions.map(({ action, text, previous, by }) => ({
					action,
					text,
					previous,
					by,
				})),
			).toEqual([
				{
					action: "set",
					text: "Second.",
					previous: "First.",
					by: "doctor",
				},
				{
					action: "set",
					text: "First.",
					previous: "You are infra.",
					by: "Riley",
				},
			]);
			expect(versions[0]?.at).toBeInstanceOf(Date);
			expect(await store.promptHistory("doctor")).toEqual([]);
		});

		test("deleting an agent drops its prompt history, so a new agent of that name starts with none", async () => {
			await store.updateAgent("infra", { prompt: "First." }, "Riley");
			await store.updateAgent("doctor", { prompt: "Other." }, "Riley");
			expect(await store.promptHistory("infra")).toHaveLength(1);
			await store.archiveAgent("infra");
			await store.deleteAgent("infra");
			await store.seed([seed("infra")]);
			expect(await store.promptHistory("infra")).toEqual([]);
			expect(await store.promptHistory("doctor")).toHaveLength(1);
		});

		test("seeding never overwrites an existing agent", async () => {
			await store.updateAgent("infra", { prompt: "Edited." });
			const added = await store.seed([seed("infra"), seed("new-one")]);
			expect(added).toEqual(["new-one"]);
			expect(store.agent("infra")?.prompt).toBe("Edited.");
			const reopened = await openTestStore(PgAgentStore, TEST_GUILD);
			expect(reopened.agent("infra")?.prompt).toBe("Edited.");
			await reopened.close();
		});

		test("finds an active agent by its channel", async () => {
			expect(store.agentByChannel("100")?.name).toBe("coordinator");
			await store.archiveAgent("coordinator");
			expect(store.agentByChannel("100")).toBeUndefined();
		});

		test("display names change; names are checked and never reused", async () => {
			const agent = await store.updateAgent("infra", {
				displayName: "  Ops  ",
			});
			expect(agent.displayName).toBe("Ops");
			expect(agent.name).toBe("infra");
			await expect(
				store.updateAgent("infra", { displayName: "discord bot" }),
			).rejects.toBeInstanceOf(AgentError);
			expect(() => store.checkNewName("Bad Name")).toThrow(AgentError);
			await store.archiveAgent("doctor");
			expect(() => store.checkNewName("doctor")).toThrow(/taken/);
			expect(() => store.activeAgent("doctor")).toThrow(/archived/);
		});

		test("prompts are limited to 4,000 characters", async () => {
			await expect(
				store.updateAgent("infra", { prompt: "x".repeat(4001) }),
			).rejects.toThrow(/4000/);
		});
	});

	describe("model settings", () => {
		test("model and thinking are kept, survive a reopen, and reset with null", async () => {
			await store.updateAgent("infra", {
				model: "openai-codex/gpt-6-sol",
				thinking: "high",
			});
			const reopened = await openTestStore(PgAgentStore, TEST_GUILD);
			expect(reopened.agent("infra")).toMatchObject({
				model: "openai-codex/gpt-6-sol",
				thinking: "high",
			});
			await reopened.close();
			await store.updateAgent("infra", { prompt: "Other." });
			expect(store.agent("infra")?.model).toBe("openai-codex/gpt-6-sol");
			const reset = await store.updateAgent("infra", {
				model: null,
				thinking: null,
			});
			expect(reset.model).toBeUndefined();
			expect(reset.thinking).toBeUndefined();
		});

		test("a malformed model or unknown thinking level is refused", async () => {
			await expect(
				store.updateAgent("infra", { model: "gpt-6-sol" }),
			).rejects.toThrow(AgentError);
			await expect(
				// @ts-expect-error: an unknown level from outside the type system
				store.updateAgent("infra", { thinking: "extreme" }),
			).rejects.toThrow(/thinking level/);
		});
	});

	describe("characters", () => {
		test("an agent created with a character reads it back equal, after a reload too", async () => {
			const character = resolveCharacter({ class: "knight", palette: "vert" });
			const hash = "c".repeat(64);
			const created = await store.createAgent({
				name: "rev",
				displayName: "Rev",
				prompt: "You review.",
				character,
				avatarHash: hash,
			});
			expect(created.character).toEqual(character);
			expect(created.avatarHash).toBe(hash);
			const reopened = await openTestStore(PgAgentStore, TEST_GUILD);
			expect(reopened.agent("rev")?.character).toEqual(character);
			expect(reopened.agent("infra")?.character).toBeUndefined();
			await reopened.close();
		});

		test("a stored row with a partial character reads through the lenient path", async () => {
			const admin = new SQL(testDatabaseUrl);
			await admin.unsafe(
				`UPDATE agents SET character = '{"v":1,"class":"knight","hat":"crown"}'::jsonb WHERE name = 'infra'`,
			);
			await admin.close();
			const reopened = await openTestStore(PgAgentStore, TEST_GUILD);
			const read = reopened.agent("infra")?.character;
			expect(read?.class).toBe("knight");
			// "crown" is not a hat of this version, so the class preset's hat stands.
			expect(read?.hat).toBe(resolveCharacter({ class: "knight" }).hat);
			await reopened.close();
		});

		test("updateAgent without a character leaves an unreadable stored one as it is", async () => {
			const raw = '{"v":2,"class":"future-class","hat":"crown"}';
			const admin = new SQL(testDatabaseUrl);
			await admin.unsafe(
				`UPDATE agents SET character = '${raw}'::jsonb WHERE name = 'infra'`,
			);
			await admin.close();
			const reopened = await openTestStore(PgAgentStore, TEST_GUILD);
			expect(reopened.hasStoredCharacter("infra")).toBe(true);
			await reopened.updateAgent("infra", { prompt: "Edited." });
			const check = new SQL(testDatabaseUrl);
			const rows = await check.unsafe(
				"SELECT character FROM agents WHERE name = 'infra'",
			);
			await check.close();
			expect(rows[0].character).toEqual(JSON.parse(raw));
			await reopened.close();
		});

		test("dressIfUndressed writes only while the column is null", async () => {
			const first = resolveCharacter({ class: "knight" });
			const second = resolveCharacter({ class: "healer" });
			await store.createAgent({
				name: "bare",
				displayName: "Bare",
				prompt: "p",
			});
			expect(await store.dressIfUndressed("bare", first, "a".repeat(64))).toBe(
				true,
			);
			expect(await store.dressIfUndressed("bare", second, "b".repeat(64))).toBe(
				false,
			);
			expect(store.agent("bare")?.character).toEqual(first);
			expect(store.agent("bare")?.avatarHash).toBe("a".repeat(64));
		});

		test("setAvatarIfLook writes only while the agent wears that look", async () => {
			const worn = resolveCharacter({ class: "knight" });
			const other = resolveCharacter({ class: "healer" });
			await store.createAgent({
				name: "refreshed",
				displayName: "Refreshed",
				prompt: "p",
			});
			await store.updateAgent("refreshed", {
				character: worn,
				avatarHash: "a".repeat(64),
			});
			expect(
				await store.setAvatarIfLook("refreshed", other, "b".repeat(64)),
			).toBe(false);
			expect(store.agent("refreshed")?.avatarHash).toBe("a".repeat(64));
			expect(
				await store.setAvatarIfLook("refreshed", worn, "c".repeat(64)),
			).toBe(true);
			expect(store.agent("refreshed")?.avatarHash).toBe("c".repeat(64));
			await store.archiveAgent("refreshed");
			expect(
				await store.setAvatarIfLook("refreshed", worn, "d".repeat(64)),
			).toBe(false);
		});

		test("updateAgent writes the character and the picture in one update", async () => {
			const character = resolveCharacter({ class: "healer" });
			const hash = "d".repeat(64);
			const updated = await store.updateAgent("doctor", {
				character,
				avatarHash: hash,
			});
			expect(updated.character).toEqual(character);
			expect(updated.avatarHash).toBe(hash);
			const reopened = await openTestStore(PgAgentStore, TEST_GUILD);
			expect(reopened.agent("doctor")?.character).toEqual(character);
			expect(reopened.agent("doctor")?.avatarHash).toBe(hash);
			// A later change that gives neither leaves both.
			await reopened.updateAgent("doctor", { prompt: "Edited." });
			expect(reopened.agent("doctor")?.character).toEqual(character);
			await reopened.close();
		});
	});

	describe("groups", () => {
		const makeGroup = () =>
			store.createGroup({
				name: "ops",
				displayName: "Ops",
				channelId: "200",
				members: ["coordinator", "infra", "doctor"],
				host: "coordinator",
			});

		test("a group of a team without Discord has no channel, and archives and reloads without one", async () => {
			const group = await store.createGroup({
				name: "ops",
				displayName: "Ops",
				members: ["coordinator", "infra"],
				host: "coordinator",
			});
			expect(group.channelId).toBeUndefined();
			expect(store.group("ops")?.channelId).toBeUndefined();
			// A second group without a channel does not clash with the first on the channel's unique index.
			await store.createGroup({
				name: "ops2",
				displayName: "Ops 2",
				members: ["infra", "doctor"],
				host: "infra",
			});
			expect(store.groupByChannel("")).toBeUndefined();
			const reloaded = await openTestStore(PgAgentStore, TEST_GUILD);
			try {
				expect(reloaded.group("ops")).toMatchObject({
					name: "ops",
					members: ["coordinator", "infra"],
					status: "active",
				});
				expect(reloaded.group("ops")?.channelId).toBeUndefined();
				await reloaded.archiveGroup("ops");
				expect(reloaded.group("ops")?.status).toBe("archived");
			} finally {
				await reloaded.close();
			}
		});

		test("a group needs 2 to 8 distinct active members and a member host", async () => {
			expect(() => store.checkNewGroup("g", ["infra"], "infra")).toThrow(
				AgentError,
			);
			expect(() =>
				store.checkNewGroup("g", ["infra", "doctor"], "coordinator"),
			).toThrow(/host/);
			expect(() =>
				store.checkNewGroup("infra", ["infra", "doctor"], "infra"),
			).toThrow(/taken/);
			const group = await makeGroup();
			expect(store.groupByChannel("200")?.members).toEqual(group.members);
		});

		test("an archived agent leaves its groups, which hand over hosting or archive", async () => {
			await makeGroup();
			await store.archiveAgent("coordinator");
			const group = store.group("ops");
			expect(group?.members).toEqual(["infra", "doctor"]);
			expect(group?.host).toBe("infra");
			await store.archiveAgent("doctor");
			// The group left with one is archived whole, so it can be restored with its members.
			expect(store.group("ops")?.status).toBe("archived");
			expect(store.group("ops")?.members).toEqual(["infra", "doctor"]);
			expect(store.group("ops")?.host).toBe("infra");
		});

		test("a deleted agent is taken out of the archived groups that still list it", async () => {
			await makeGroup();
			await store.archiveGroup("ops");
			await store.archiveAgent("coordinator");
			await store.archiveAgent("doctor");
			// The group is archived with all its members, the host among them.
			expect(store.group("ops")?.members).toEqual([
				"coordinator",
				"infra",
				"doctor",
			]);
			await store.deleteAgent("coordinator");
			expect(store.group("ops")).toMatchObject({
				members: ["infra", "doctor"],
				host: "infra",
				status: "archived",
			});
			const reopened = await openTestStore(PgAgentStore, TEST_GUILD);
			expect(reopened.group("ops")?.members).toEqual(["infra", "doctor"]);
			await reopened.close();
		});

		test("each message reaches each member once, its own excluded", async () => {
			await makeGroup();
			const owner = await store.appendGroupMessage("ops", {
				author: "owner",
				authorName: "Riley",
				text: "hi",
			});
			await store.appendGroupMessage("ops", {
				author: "infra",
				authorName: "INFRA",
				text: "disk ok",
			});
			const first = await store.backlog("ops", "doctor", 40);
			expect(first.messages.map((m) => m.text)).toEqual(["hi", "disk ok"]);
			await store.advanceCursor("ops", "doctor", first.lastId ?? 0);
			expect((await store.backlog("ops", "doctor", 40)).messages).toEqual([]);

			const infra = await store.backlog("ops", "infra", 40);
			expect(infra.messages.map((m) => m.id)).toEqual([owner]);
			await store.advanceCursor("ops", "infra", infra.lastId ?? 0);

			// A cursor never moves back, so a message is never delivered twice.
			await store.advanceCursor("ops", "infra", owner - 1);
			expect((await store.backlog("ops", "infra", 40)).messages).toEqual([]);
		});

		test("a long backlog carries the newest messages and counts the rest", async () => {
			await makeGroup();
			for (let i = 0; i < 5; i++)
				await store.appendGroupMessage("ops", {
					author: "owner",
					authorName: "Riley",
					text: `m${i}`,
				});
			const backlog = await store.backlog("ops", "doctor", 2);
			expect(backlog.messages.map((m) => m.text)).toEqual(["m3", "m4"]);
			expect(backlog.skipped).toBe(3);
		});

		test("catching up marks everything as received", async () => {
			const group = await makeGroup();
			await store.appendGroupMessage("ops", {
				author: "owner",
				authorName: "Riley",
				text: "old",
			});
			await store.catchUp(group);
			for (const member of group.members)
				expect((await store.backlog("ops", member, 40)).messages).toEqual([]);
		});
	});

	describe("writes running together", () => {
		test("an agent created while seeding stays, and a fresh store agrees", async () => {
			const [added, created] = await Promise.all([
				store.seed([seed("new-seed")]),
				store.createAgent({
					...seed("made"),
					channelId: "300",
				}),
			]);
			expect(added).toEqual(["new-seed"]);
			expect(created.name).toBe("made");
			expect(store.agent("made")).toBeDefined();
			expect(store.agent("new-seed")).toBeDefined();
			const reopened = await openTestStore(PgAgentStore, TEST_GUILD);
			const names = (s: PgAgentStore) =>
				s
					.agents()
					.map((a) => a.name)
					.sort();
			expect(names(reopened)).toEqual(names(store));
			await reopened.close();
		});

		test("a reopened store lists agents and groups in the order they were made, also after an edit", async () => {
			for (const name of ["zulu", "ops"])
				await store.createGroup({
					name,
					displayName: name,
					members: ["infra", "doctor"],
					host: "infra",
				});
			// A new channel is an indexed value, so PostgreSQL moves the row behind the others.
			await store.updateAgent("coordinator", { channelId: "101" });
			const admin = new SQL(testDatabaseUrl);
			await admin`UPDATE agent_groups SET channel_id = '201' WHERE name = 'zulu'`;
			await admin.close();
			const reopened = await openTestStore(PgAgentStore, TEST_GUILD);
			const names = (rows: { name: string }[]) => rows.map(({ name }) => name);
			expect(names(reopened.agents())).toEqual([
				"coordinator",
				"infra",
				"doctor",
			]);
			expect(names(reopened.groups())).toEqual(["zulu", "ops"]);
			await reopened.close();
		});

		test("an archived agent does not return to a group updated meanwhile", async () => {
			await store.seed([seed("fourth")]);
			await store.createGroup({
				name: "ops",
				displayName: "Ops",
				channelId: "200",
				members: ["coordinator", "infra", "doctor"],
				host: "coordinator",
			});
			const updated = store.updateGroup("ops", { displayName: "Ops 2" });
			const archived = store.archiveAgent("doctor");
			await Promise.all([updated, archived]);
			expect(store.group("ops")?.members).toEqual(["coordinator", "infra"]);
			expect(store.group("ops")?.displayName).toBe("Ops 2");
			const reopened = await openTestStore(PgAgentStore, TEST_GUILD);
			expect(reopened.group("ops")).toEqual(store.group("ops"));
			await reopened.close();
		});
	});
});
