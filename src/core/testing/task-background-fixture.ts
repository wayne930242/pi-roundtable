import { setSystemTime, spyOn } from "bun:test";
import type { AgentTurnScope, ChannelKey } from "../domain/sessions.ts";
import { taskChannel } from "../domain/task-channel.ts";
import type { Schedule } from "../modules/schedules/schedule-store.ts";
import { Scheduler } from "../modules/schedules/scheduler.ts";
import { SCHEDULES } from "../plugin-api/services.ts";
import { sessionExtensions } from "../runtime/runtime-types.ts";
import { PERSONAL_TARGET } from "../shared/personal-target.ts";
import { draftHost } from "./fixtures/draft-host.ts";
import { callRegisteredTool, registeredTools, toolNamed } from "./run-tool.ts";

export function must<T>(value: T | undefined | null): T {
	if (value === undefined || value === null) throw new Error("missing value");
	return value;
}

const noop = () => undefined;
const CORE = {
	readAttachment: noop,
	confirmationGate: noop,
	askUser: noop,
	selfCompactGuard: noop,
	privateMemory: noop,
	surfaceFormatting: noop,
	activeTools: noop,
};

type Options = NonNullable<Parameters<typeof draftHost>[1]>;

/** A real host with the ledger, whose scheduler fires only when a test ticks it. */
export async function taskHost(
	team: string = crypto.randomUUID(),
	options: Options = { campaigns: true },
) {
	let clock: Scheduler | undefined;
	const start = spyOn(Scheduler.prototype, "start").mockImplementation(
		function (this: Scheduler) {
			clock = this;
		},
	);
	let h: Awaited<ReturnType<typeof draftHost>>;
	try {
		h = await draftHost(team, options);
	} finally {
		start.mockRestore();
	}
	const { host, book, runtime } = h;
	const schedules = host.context.services.get(SCHEDULES);

	/** A task of `agent` whose conversation has had its first turn. */
	async function begin(agent = "scout", title = "Numbers") {
		const made = await book.create({ title, assignee: agent });
		const task = await book.change(made, { kind: "newSession" });
		const id = must(task.sessions.at(-1)).conversationId;
		const answer = await (await h.open(id)).run("start here");
		if (!answer.ok) throw answer.error;
		const channel = taskChannel(id);
		const scope: AgentTurnScope = {
			name: agent,
			session: channel,
			home: channel,
			task: { taskId: task.id, conversationId: id },
		};
		return { task, id, channel, scope };
	}

	type Request = Omit<Parameters<typeof runtime.runTurn>[0], "selection">;

	/** The tools a session of the running turn registers now, to call later. */
	async function session(request: Request) {
		const { agent, speaker, provenance, byMessage } = request;
		const context = {
			...host.sessionContext(agent),
			speaker: () => speaker,
			provenance: () => provenance,
			byMessage: () => byMessage === true,
		};
		const tools: Awaited<ReturnType<typeof registeredTools>> = [];
		for (const extension of sessionExtensions(
			host.context.sessions().plan,
			context,
			CORE,
		))
			tools.push(...(await registeredTools(extension.factory)));
		return async (name: string, args: Record<string, unknown> = {}) =>
			(await callRegisteredTool(toolNamed(tools, name), args, false)).text;
	}

	/** What a tool call of the running turn answers, as its session registered the tool. */
	const call = async (
		request: Request,
		name: string,
		args: Record<string, unknown>,
	) => (await session(request))(name, args);

	/** Calls a tool in one turn that the owner's message starts in the conversation. */
	async function during(
		id: string,
		name: string,
		args: Record<string, unknown> = {},
	): Promise<string> {
		let text: string | undefined;
		let failure: unknown;
		runtime.during = async (request) => {
			runtime.during = undefined;
			try {
				text = await call(request, name, args);
			} catch (error) {
				failure = error;
			}
		};
		const answer = await (await h.open(id)).run("use the tool");
		if (failure) throw failure;
		if (!answer.ok) throw answer.error;
		return must(text);
	}

	/** A schedule stored directly, as one made earlier. */
	function store(channel: ChannelKey, change: Partial<Schedule> = {}) {
		return schedules.create({
			channel,
			target: PERSONAL_TARGET.name,
			title: "Morning numbers",
			prompt: "Read the numbers again.",
			recurrence: {
				kind: "every",
				startDate: "2026-01-01",
				time: "08:00",
				everyDays: 1,
			},
			nextRun: new Date(Date.now() - 1000),
			createdById: h.speaker.principalId,
			createdByName: "Ada",
			createdTier: "owner",
			...change,
		});
	}

	/** Fires what is due `minutes` from now and waits until every run has ended. */
	async function tick(minutes = 0) {
		await fire(minutes);
		await must(clock).idle();
	}

	/** Fires what is due without waiting for the runs. */
	async function fire(minutes = 0) {
		setSystemTime(new Date(Date.now() + minutes * 60_000));
		try {
			await must(clock).tick();
		} finally {
			setSystemTime();
		}
	}

	/** Keeps a turn the owner starts there running until `release`. */
	async function occupy(id: string) {
		const started = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		runtime.during = async () => {
			runtime.during = undefined;
			started.resolve();
			await gate.promise;
		};
		const answer = (await h.open(id)).run("take your time");
		await started.promise;
		return {
			async release() {
				gate.resolve();
				return answer;
			},
		};
	}

	const status = async (id: number) => (await schedules.get(id))?.lastStatus;
	const history = async (id: string) =>
		must(await book.history(id)).messages.map(({ role, text }) => ({
			role,
			text,
		}));
	return {
		...h,
		clock: must(clock),
		schedules,
		begin,
		session,
		call,
		during,
		occupy,
		store,
		tick,
		fire,
		status,
		history,
	};
}

export type TaskHost = Awaited<ReturnType<typeof taskHost>>;
