import { expect } from "bun:test";
import type { PrivateToolTurn, TurnEnding } from "pi-roundtable";
import { until } from "./app-fixture.ts";
import type { VaultHost } from "./vault-host.ts";

interface Registered {
	execute(
		id: string,
		args: object,
		signal: AbortSignal,
	): Promise<{ content: { text: string }[]; isError?: boolean }>;
}

/** Run the registered private tool through core's turn adapter, not its implementation. */
export function vaultTurn(
	app: VaultHost,
	extra: Partial<PrivateToolTurn> = {},
) {
	const listeners: ((ending: TurnEnding) => unknown)[] = [];
	const controller = new AbortController();
	let generated = false;
	let waits = 0;
	const direct = "app:agent.guide";
	const handle = {
		get generated() {
			return generated ? (true as const) : undefined;
		},
		onEnd: (listener: (ending: TurnEnding) => unknown) =>
			void listeners.push(listener),
	};
	const turn = {
		agent: { name: "guide", home: direct, session: direct },
		channel: direct,
		speaker: {
			id: "pocket:owner",
			principalId: "pocket-owner",
			name: "Owner",
			tier: "owner",
		},
		byMessage: true,
		handle,
		...extra,
	};
	const contribution = app.tools.find((t) => t.name === "notebook_use");
	return {
		contribution,
		controller,
		waits: () => waits,
		steerButton() {
			generated = true;
		},
		async end() {
			for (const listener of listeners.splice(0)) await listener({});
		},
		async run(id: string, more: object = {}) {
			expect(contribution).toBeDefined();
			let registered: Registered | undefined;
			const context = {
				turnChannel: turn.channel,
				agent: turn.agent,
				speaker: () => turn.speaker,
				handle: () => turn.handle,
				byMessage: () => turn.byMessage,
				provenance: () => turn.provenance,
				helperHandoff: () => turn.helperHandoff,
				waitForOwner: (ask: () => Promise<unknown>) => {
					waits++;
					return ask();
				},
			};
			await contribution?.session.snapshot().factory(context as never)?.({
				registerTool: (tool: Registered) => {
					registered = tool;
				},
			} as never);
			if (!registered) throw new Error("not registered");
			const result = await registered.execute(
				crypto.randomUUID(),
				{
					id,
					path: "/service?query=made-up",
					purpose: "check service",
					...more,
				},
				controller.signal,
			);
			return result.content.map(({ text }) => text).join("\n");
		},
	};
}

export async function taskTurn(app: VaultHost) {
	const task = await app.book.change(
		await app.book.create({ title: "Orders", assignee: "scout" }),
		{ kind: "newSession" },
	);
	const conversationId = task.sessions[0]?.conversationId;
	if (!conversationId) throw new Error("missing task session");
	const channel = `agenttask:${conversationId}` as const;
	const extra = {
		channel,
		byMessage: false,
		provenance: "handoff" as const,
		agent: {
			name: "scout",
			session: channel,
			home: channel,
			task: { taskId: task.id, conversationId },
		},
	};
	return { task, extra, ...vaultTurn(app, extra) };
}

export interface Card {
	id: string;
	note: string;
	state: string;
	why: string | null;
	method: string;
	ask: { digest: string; path: string; purpose: string };
	consent?: {
		requests: { id: string; method: string; path?: string; state: string }[];
	};
}
export interface Uses {
	uses: Card[];
	next: string | null;
}
export async function waiting(app: VaultHost, note: string) {
	return until(async () =>
		((await app.call("uses")) as Uses).uses.find(
			(u) => u.note === note && u.state === "waiting",
		),
	);
}
export const press = (
	app: VaultHost,
	card: Card,
	decision = "once",
	status = 200,
) =>
	app.call(
		`uses/${card.id}`,
		"POST",
		{ decision, digest: card.ask.digest },
		status,
	);
