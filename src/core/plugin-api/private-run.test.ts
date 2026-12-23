import { describe, expect, test } from "bun:test";
import type {
	ExtensionAPI,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { isPrivateTool } from "../domain/private-tools.ts";
import type { SessionContext } from "../domain/sessions.ts";
import type { Speaker } from "../identity/speakers.ts";
import { PluginError } from "../kernel/errors.ts";
import {
	defineTool,
	type PrivateToolTurn,
	ToolRefusal,
	type ToolSpec,
} from "./define.ts";

const ANN: Speaker = {
	id: "ann-1",
	name: "Ann",
	tier: "member",
	principalId: "ann",
};

/** What a session gets back from one call of a tool that runs `run`. */
async function called(
	run: (turn: PrivateToolTurn) => string | Promise<string>,
	options: { name?: string; private?: true; speaker?: Speaker | null } = {},
) {
	const spec = {
		name: options.name ?? "diary_read",
		description: "Read the diary.",
		parameters: Type.Object({}),
		minTier: "member",
	} as const;
	const tool = defineTool(
		options.private
			? { ...spec, private: true, run: (_args, turn) => run(turn) }
			: // A plugin in JavaScript reaches keepPrivate where the type has none.
				({
					...spec,
					run: (_args: object, turn: PrivateToolTurn) => run(turn),
				} as ToolSpec<typeof spec.parameters>),
	);
	const context = {
		speaker: () =>
			options.speaker === null ? undefined : (options.speaker ?? ANN),
		turnChannel: "fake:room",
	} as unknown as SessionContext;
	const registered: ToolDefinition[] = [];
	await tool.session.snapshot().factory(context)?.({
		registerTool: (definition: ToolDefinition) => registered.push(definition),
	} as unknown as ExtensionAPI);
	const [one] = registered;
	if (!one) throw new Error("nothing was registered");
	return one.execute("call", {}, undefined, undefined, {} as never);
}

describe("what a private tool's call records of whose data it holds", () => {
	const text = (value: string) => [{ type: "text" as const, text: value }];

	test("is the speaker, for a result, a refusal and a thrown error alike", async () => {
		const details = { privateTo: "ann", sealed: true };
		expect(await called(() => "Dear diary", { private: true })).toEqual({
			content: text("Dear diary"),
			details,
		});
		for (const error of [new ToolRefusal("No such day"), new Error("Down")])
			expect(
				await called(
					() => {
						throw error;
					},
					{ private: true },
				),
			).toMatchObject({ content: text(error.message), details, isError: true });
	});

	test("is whom run names, also when it fails later, and the host only when run says so", async () => {
		const failed = await called(
			async (turn) => {
				turn.keepPrivate("bo");
				await Promise.resolve();
				throw new Error("Down");
			},
			{ private: true },
		);
		expect(failed.details).toEqual({ privateTo: "bo", sealed: true });
		const hosted = await called(
			(turn) => {
				turn.keepPrivate("bo", { host: true });
				return "Dear diary";
			},
			{ private: true },
		);
		expect(hosted.details).toEqual({
			privateTo: "bo",
			host: true,
			sealed: true,
		});
		const lent = await called(
			(turn) => {
				turn.keepPrivate("bo", { host: "sole-owner" });
				return "Dear diary";
			},
			{ private: true },
		);
		expect(lent.details).toEqual({
			privateTo: "bo",
			host: true,
			soleOwner: "bo",
			sealed: true,
		});
	});

	test("is no one in a turn without a speaker", async () => {
		const result = await called(() => "x", { private: true, speaker: null });
		expect(result.details).toEqual({ sealed: true });
	});

	test("stays the first principal's when run names a second, or none at all", async () => {
		for (const [second, problem] of [
			["cy", "already named another principal"],
			["", "needs the principal id"],
		] as const) {
			const result = await called(
				(turn) => {
					turn.keepPrivate("bo");
					turn.keepPrivate(second);
					return "Dear diary";
				},
				{ private: true },
			);
			expect(result).toMatchObject({
				isError: true,
				details: { privateTo: "bo", sealed: true },
			});
			expect(JSON.stringify(result.content)).toContain(problem);
		}
	});
});

test("only a private tool's turn has keepPrivate, so forgetting private: true does not compile", () => {
	const tool = defineTool({
		name: "diary_open",
		description: "Open the diary.",
		parameters: Type.Object({}),
		minTier: "member",
		run: (_args, turn) => {
			// @ts-expect-error — the tool is not private
			turn.keepPrivate("ann");
			return "Monday";
		},
	});
	expect(isPrivateTool(tool.name)).toBe(false);
});

test("a tool that is not private answers as before, and cannot keep a call private", async () => {
	const name = "diary_list";
	expect((await called(() => "Monday", { name })).details).toEqual({});
	const error = new Error("Down");
	await expect(
		called(
			() => {
				throw error;
			},
			{ name },
		),
	).rejects.toBe(error);
	await expect(
		called(
			(turn) => {
				turn.keepPrivate("ann");
				return "Monday";
			},
			{ name },
		),
	).rejects.toBeInstanceOf(PluginError);
	expect(isPrivateTool(name)).toBe(false);
	await called(() => "x", { name: "diary_private", private: true });
	expect(isPrivateTool("diary_private")).toBe(true);
	expect(isPrivateTool("task_todo")).toBe(true);
	expect(isPrivateTool("memory_search")).toBe(false);
});
