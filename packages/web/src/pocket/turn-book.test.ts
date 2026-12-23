import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
	type PrivateToolTurn,
	SYSTEM_PRINCIPAL,
	type TurnCause,
	type TurnEnding,
} from "pi-roundtable";
import { describeDb, silentLogger } from "pi-roundtable/testing";
import type { PocketActsPage, PocketPage } from "../api-types.ts";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { pocketHost } from "../testing/pocket-host.ts";
import { Notebook } from "./notebook.ts";
import { notebookCalls } from "./tools.ts";
import { TurnBook } from "./turn-book.ts";

type App = Awaited<ReturnType<typeof pocketHost>>;

const OWNER = "pocket-owner";
const ROOM = "web:agent.scout";

/** A turn of scout's, and its end when the test says so. */
function turnOf(more: Partial<PrivateToolTurn> = {}, cause?: TurnCause) {
	const listeners: ((ending: TurnEnding) => unknown)[] = [];
	const kept: unknown[][] = [];
	const turn: PrivateToolTurn = {
		speaker: { id: "ada", principalId: OWNER, name: "Ada", tier: "owner" },
		channel: ROOM,
		agent: { name: "scout", session: ROOM, home: ROOM },
		signal: undefined,
		handle: {
			...(cause && { cause }),
			onEnd: (listener) => void listeners.push(listener),
		},
		attachFile: () => undefined,
		attachment: () => Promise.reject(new Error("no attachments")),
		keepPrivate: (...args) => void kept.push(args),
		...more,
	};
	return {
		turn,
		kept,
		async end(ending: TurnEnding) {
			for (const listener of listeners.splice(0)) await listener(ending);
		},
	};
}
const host: Partial<PrivateToolTurn> = {
	speaker: {
		id: "webhook",
		principalId: SYSTEM_PRINCIPAL,
		name: "CI failures",
		tier: "owner",
	},
};

describeDb("whose notebook a turn reaches, and what it leaves there", () => {
	let app: App;
	let owners: { id: string; displayName: string; disabled: boolean }[];
	/** Runs in the transaction of a change, before it is kept. */
	let inTransaction: () => unknown;
	/** Runs once a change is kept, before the tool answers. */
	let afterCommit: () => void;
	let calls: ReturnType<typeof notebookCalls>;
	beforeAll(async () => {
		app = await pocketHost();
	});
	beforeEach(() => {
		owners = [{ id: OWNER, displayName: "Ada", disabled: false }];
		inTransaction = () => undefined;
		afterCommit = () => undefined;
		const notebook = new Notebook(
			app.sql,
			{ shut: () => undefined, reworded: () => undefined },
			{ changed: (_scope, _ids, _acts) => afterCommit() },
		);
		// SAFETY: a turn's notebook reads only these of the host.
		const options = {
			surface: "web",
			agents: { team: { teamId: app.team } },
			identity: {
				owners: async () => owners,
				tierOf: async () => {
					await inTransaction();
					return "owner";
				},
			},
			logger: silentLogger(),
		} as unknown as OwnerAppOptions;
		calls = notebookCalls({
			notebook,
			turns: new TurnBook(options, notebook),
			linkOf: (id) => `https://example.test/${id}`,
			logger: silentLogger(),
		});
	});
	afterAll(async () => app?.stop());

	async function read<T>(path: string) {
		const response = await app.request(path);
		expect(response.status).toBe(200);
		return (await response.json()) as T;
	}
	const acts = async (note: string) =>
		(await read<PocketActsPage>(`/acts?note=${note}`)).acts;
	const saying = async (words: string) =>
		(await read<PocketPage>(`?q=${words}`)).notes;
	async function note(body: string) {
		const id = crypto.randomUUID() as string;
		await app.put(id, { body });
		return id;
	}
	/** The next change is kept, and its answer is lost. */
	const loseAnswer = () => {
		afterCommit = () => {
			afterCommit = () => undefined;
			throw new Error("the connection was lost with the secret words");
		};
	};

	test("a call made again after its answer was lost makes no second note and adds no second line", async () => {
		const { turn } = turnOf();
		const body = `once-${crypto.randomUUID()}`;
		loseAnswer();
		const lost = await calls
			.create({ body }, turn)
			.catch((error: Error) => error.message);
		expect(lost).toContain("could not be reached");
		expect(lost).not.toContain("secret");
		const made = await calls.create({ body }, turn);
		const [first, ...more] = await saying(body);
		expect(more).toEqual([]);
		expect(made).toContain(first?.id as string);
		expect(await acts(first?.id ?? "")).toHaveLength(1);
		// The same words again after an answer are a second note that is wanted.
		await calls.create({ body }, turn);
		expect(await saying(body)).toHaveLength(2);

		const id = await note("milk");
		loseAnswer();
		await expect(calls.update({ id, append: "eggs" }, turn)).rejects.toThrow(
			"could not be reached",
		);
		await calls.update({ id, append: "eggs" }, turn);
		expect(await app.put(id)).toMatchObject({ body: "milk\neggs", version: 2 });
		await calls.update({ id, append: "eggs" }, turn);
		expect(await app.put(id)).toMatchObject({ body: "milk\neggs\neggs" });
	});

	test("a call refused, and one of another turn, is a call of its own when it comes again", async () => {
		const body = `twice-${crypto.randomUUID()}`;
		loseAnswer();
		await expect(calls.create({ body }, turnOf().turn)).rejects.toThrow();
		await calls.create({ body }, turnOf().turn);
		expect(await saying(body)).toHaveLength(2);
	});

	test("each act is given the message its own turn ended with, also one kept after the turn's end", async () => {
		const id = await note("list");
		const [one, two, silent] = [turnOf(), turnOf(), turnOf()];
		await calls.update({ id, append: "one" }, one.turn);
		await calls.update({ id, append: "two" }, two.turn);
		await one.end({ reply: "app-41" });
		const replies = async () =>
			(await acts(id)).map((act) => ("reply" in act ? act.reply : "unknown"));
		expect(await replies()).toEqual(["unknown", 41]);
		await two.end({ reply: null });
		expect(await replies()).toEqual([null, 41]);
		// Stopped while its change was being kept: the turn is over before the change is.
		inTransaction = async () => {
			inTransaction = () => undefined;
			await silent.end({ reply: "app-43" });
		};
		await calls.update({ id, append: "late" }, silent.turn);
		expect(await replies()).toEqual([43, null, 41]);
	});

	test("a message no room of the web has leaves the end unknown", async () => {
		const id = await note("elsewhere");
		const away = { channel: "discord:1000" } as const;
		for (const ending of [{}, { reply: "998877" }, { reply: null }]) {
			const { turn, end } = turnOf(away);
			await calls.update({ id, append: "x" }, turn);
			await end(ending);
		}
		const [quiet, ...others] = await acts(id);
		expect(quiet).toMatchObject({ place: null, reply: null });
		expect(others).toHaveLength(2);
		for (const act of others) expect(act).not.toHaveProperty("reply");
	});

	test("an act says on which surface a turn ran that the web shows nowhere, and which turn of a task's conversation it was", async () => {
		const id = await note("where");
		const conversation = `agenttask:${crypto.randomUUID()}` as const;
		const handle = { turnId: "turn-1", onEnd: () => undefined };
		for (const where of [
			{ channel: "discord:1000" },
			{ channel: conversation, handle },
			{},
		] as const)
			await calls.update({ id, append: "x" }, turnOf(where).turn);
		const [room, task, away] = await acts(id);
		expect(away).toMatchObject({ place: null, surface: "discord" });
		expect(away).not.toHaveProperty("turnId");
		expect(task).toMatchObject({ place: conversation, turnId: "turn-1" });
		expect(task).not.toHaveProperty("surface");
		expect(room).toMatchObject({ place: ROOM });
		for (const name of ["surface", "turnId"])
			expect(room).not.toHaveProperty(name);
	});

	test("the host's own turn reaches its one owner's notebook, and marks what it reads for the host's turns while that is so", async () => {
		const cause = { kind: "hook", name: "CI failures" } as const;
		owners.push({ id: "gone", displayName: "Gone", disabled: true });
		const { turn, kept } = turnOf(host, cause);
		const id = await note("shared");
		expect(await calls.read({ id }, turn)).toContain("shared");
		await calls.archive({ id }, turn);
		expect(new Set(kept.map((args) => JSON.stringify(args)))).toEqual(
			new Set([JSON.stringify([OWNER, { host: "sole-owner" }])]),
		);
		expect(await acts(id)).toMatchObject([
			{ kind: "archive", cause: "hook", caller: "CI failures" },
		]);
		const own = turnOf();
		await calls.read({ id }, own.turn);
		expect(own.kept).toEqual([]);
	});

	test("a turn that names no owner, is below one, or is no knight's is refused in words the model reads", async () => {
		const id = await note("kept");
		owners.push({ id: "pocket-other", displayName: "Bob", disabled: false });
		const two = turnOf(host);
		await expect(calls.read({ id }, two.turn)).rejects.toThrow("owner");
		// Its own turn reads why, and nothing of anyone's is in it.
		expect(two.kept).toEqual([[SYSTEM_PRINCIPAL, { host: true }]]);
		owners.length = 0;
		await expect(calls.read({ id }, turnOf(host).turn)).rejects.toThrow(
			"owner",
		);
		const { speaker } = turnOf().turn;
		const low = speaker && { ...speaker, tier: "admin" as const };
		for (const who of [undefined, low])
			await expect(
				calls.read({ id }, turnOf({ speaker: who }).turn),
			).rejects.toThrow("owner");
		await expect(
			calls.update({ id, append: "x" }, turnOf({ agent: undefined }).turn),
		).rejects.toThrow("knight");
		expect(await acts(id)).toEqual([]);
	});

	test("the host's own turn may read each refusal it gets, whatever it lacks", async () => {
		const id = await note("kept");
		const low = host.speaker && { ...host.speaker, tier: "admin" as const };
		for (const [lacking, why] of [
			[{ agent: undefined }, "knight"],
			[{ speaker: low }, "owner"],
		] as const) {
			const { turn, kept } = turnOf({ ...host, ...lacking });
			const refused = calls.update({ id, append: "x" }, turn);
			await expect(refused).rejects.toThrow(why);
			// Without it the model reads that the refusal is another person's.
			expect(kept).toEqual([[expect.any(String), { host: expect.anything() }]]);
		}
	});

	test("a cause without a name names no one", async () => {
		const id = await note("untitled");
		const { turn } = turnOf({}, { kind: "schedule", name: "" });
		await calls.show({ ids: [id, id.toUpperCase()] }, turn);
		expect(await acts(id)).toMatchObject([
			{ kind: "show", cause: "schedule", caller: null },
		]);
	});
});
