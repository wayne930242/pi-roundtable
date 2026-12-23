import { expect, test } from "bun:test";
import { NO_ATTACHMENTS } from "../domain/attachment.ts";
import type { TurnRequest } from "../domain/ports.ts";
import { describeDb } from "../testing/database.ts";
import { OWNER_SPEAKER } from "../testing/owner.ts";
import { fx, identity, settle, useTeamFixture } from "./agent-team-fixture.ts";
import { agentRoomKey } from "./team-keys.ts";

const room = (name: string) => agentRoomKey("app", name);

/** Has the rooms' surface say the ids of what it posts, and every turn note its end as `agent reply`. */
function endings(): string[] {
	const heard: string[] = [];
	const send = fx.surfaces.sendReply.bind(fx.surfaces);
	fx.surfaces.sendReply = async (channel, reply) => {
		await send(channel, reply);
		const { replies } = fx.surfaces;
		const id = replies.findLastIndex((r) => r.channel === channel) + 1;
		// Each answer becomes two messages.
		reply.posted?.(`${id}a`);
		reply.posted?.(`${id}b`);
	};
	fx.runtime.during = (request) => listen(request, heard);
	return heard;
}

const listen = (request: TurnRequest, heard: string[]) =>
	request.handle?.onEnd(
		({ reply }) => void heard.push(`${request.agent?.name} ${reply}`),
	);

const ask = (name: string) =>
	fx.team.answerOwner(room(name), OWNER_SPEAKER, "go", "go", NO_ATTACHMENTS);

// Runs against a real PostgreSQL, only when ROUNDTABLE_TEST_DATABASE_URL is set.
describeDb("how an agent's turn ended", () => {
	useTeamFixture({ local: true });

	test("a quiet scheduled run ends with no message, and the unattended run after it with its own", async () => {
		const heard = endings();
		fx.runtime.reply = () => "";
		await fx.team.answerBackground(room("infra"), OWNER_SPEAKER, "check");
		expect(heard).toEqual(["infra null"]);
		fx.runtime.reply = () => "all well";
		await fx.team.answerBackground(room("infra"), OWNER_SPEAKER, "check");
		expect(heard).toEqual(["infra null", "infra 1b"]);
	});

	test("a stopped turn ends with its notice", async () => {
		const heard = endings();
		fx.runtime.stopNext = true;
		await ask("infra");
		expect(heard).toEqual(["infra 1b"]);
	});

	test("an answered task run says nothing of a message, and a quiet one that there is none", async () => {
		const heard = endings();
		identity.current = { speakerFor: async () => OWNER_SPEAKER };
		const conversationId = crypto.randomUUID() as string;
		const session = { conversationId, taskId: "work-1", agent: "infra" };
		const task = await fx.team.taskConversation(
			OWNER_SPEAKER,
			{ resolveSession: async () => session },
			conversationId,
		);
		// The task's own page shows this answer, so null would deny it.
		expect(await task.run("go")).toMatchObject({ ok: true, text: "infra ok" });
		expect(heard).toEqual(["infra undefined"]);
		fx.runtime.reply = () => "";
		expect(await task.run("go")).toMatchObject({ ok: true, text: "" });
		expect(heard).toEqual(["infra undefined", "infra null"]);
		expect(fx.surfaces.replies).toEqual([]);
	});

	test("each turn of a task's conversation has an id of its own, known while it runs, and no other turn has one", async () => {
		const seen: (string | undefined)[] = [];
		fx.runtime.during = (request) => void seen.push(request.handle?.turnId);
		identity.current = { speakerFor: async () => OWNER_SPEAKER };
		const conversationId = crypto.randomUUID() as string;
		const session = { conversationId, taskId: "work-1", agent: "infra" };
		const task = await fx.team.taskConversation(
			OWNER_SPEAKER,
			{ resolveSession: async () => session },
			conversationId,
		);
		await task.run("one");
		await task.run("two");
		await ask("infra");
		expect(seen).toEqual([expect.any(String), expect.any(String), undefined]);
		expect(seen[0]).not.toBe(seen[1]);
	});

	test("a turn whose place was archived while it ran ends with no message", async () => {
		const heard = endings();
		fx.runtime.during = async (request) => {
			listen(request, heard);
			await fx.store.archiveAgent("infra");
		};
		expect(await ask("infra")).toMatchObject({ ok: true });
		expect(fx.surfaces.replies).toEqual([]);
		expect(heard).toEqual(["infra null"]);
	});

	test("two agents at work at once each end with their own message", async () => {
		const heard = endings();
		const both = Promise.withResolvers<void>();
		let running = 0;
		fx.runtime.during = async (request) => {
			listen(request, heard);
			running += 1;
			if (running === 2) both.resolve();
			await both.promise;
		};
		await Promise.all([ask("infra"), ask("doctor")]);
		const said = (name: string) => {
			const at = fx.surfaces.replies.findIndex((r) => r.channel === room(name));
			return `${name} ${at + 1}b`;
		};
		expect(heard.sort()).toEqual([said("doctor"), said("infra")]);
	});

	test("an agent woken by another, and one made by it, act because of what started the first", async () => {
		const cause = { kind: "schedule", name: "Morning check" } as const;
		const coordinator = {
			name: "coordinator",
			session: room("coordinator"),
			home: room("coordinator"),
		};
		fx.runtime.during = async (request) => {
			if (request.agent?.name !== "coordinator") return;
			fx.runtime.during = undefined;
			fx.team.message(coordinator, "infra", "check the disk");
			await fx.team.create(coordinator, {
				name: "notes",
				displayName: "Notes",
				prompt: "Keep notes.",
				avatarPrompt: "A scribe.",
				task: "Say hi.",
			});
		};
		await fx.team.answerBackground(
			room("coordinator"),
			OWNER_SPEAKER,
			"check",
			false,
			undefined,
			undefined,
			undefined,
			cause,
		);
		await settle();
		const causes = new Map(
			fx.runtime.turns.map((turn) => [turn.agent?.name, turn.handle?.cause]),
		);
		expect(causes).toEqual(
			new Map([
				["coordinator", cause],
				["infra", cause],
				["notes", cause],
			]),
		);
		await ask("infra");
		expect(fx.runtime.turns.at(-1)?.handle?.cause).toBeUndefined();
	});
});
