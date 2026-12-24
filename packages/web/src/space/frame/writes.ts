import type { SpaceRecord } from "../api-types.ts";
import type { FrameData, FromFrame } from "../frame-protocol.ts";
import type { Id, Vals } from "../types.ts";

/** What a person entered in the part, on its way to the server. */
export type FrameWrite =
	| { do: "add"; kind: Id; vals: Vals }
	| { do: "change"; record: string; version: number; vals: Vals };
/** The server's answer. What it saved is what the page tells the person, whatever the part shows. */
export type WriteAnswer =
	| { ok: true; saved: SpaceRecord }
	/** `say` is one sentence for the person, as the part shows it. */
	| { ok: false; say?: string };
/** A change the part asks for: `before` from the page's own rows, and only what would differ. */
export interface FrameChange {
	kind: Id;
	record: string;
	/** The row as the page has it. */
	at: string;
	when: string;
	text: string;
	before: Vals;
	after: Vals;
}

export interface WriteOptions {
	/** The kinds the definition lets this part add to, and change records of. */
	adds: readonly Id[];
	changes: readonly Id[];
	/**
	 * Asks the person, in a sheet the page draws, whether this is to be changed. Anything but `true`
	 * changes nothing. Never called for an add.
	 */
	confirm(change: FrameChange): Promise<boolean>;
	/** Sends one write; the server checks it like any other entry. Never two at a time. */
	write(write: FrameWrite): Promise<WriteAnswer>;
	/** An add was saved, and this is what: the page says so, with a way to undo it. */
	onAdded(record: SpaceRecord): void;
}

/** Said to the part when a write is not sent on. Code sees it; a person does only if it shows it. */
export const REFUSED = {
	press: "This is recorded only when a person presses something in this part.",
	moved: "This part had just moved on the page. Press again.",
	busy: "The entry before this one is still on its way.",
	kind: "This part may not record that.",
	stale: "This record has changed.",
	same: "This changes nothing.",
	no: "It was left as it is.",
} as const;

export type Asked = Extract<FromFrame, { t: "add" | "change" }>;
export interface WriteDesk {
	can: { add: boolean; change: boolean };
	/** The rows the part was given last. */
	given: FrameData;
	/** Uses up the press of the person, and answers why there is none. */
	spend(): "none" | "moved" | undefined;
	/** The page's own question is open, or no more. */
	asking(open: boolean): void;
	/** Whether the part is still there. */
	live(): boolean;
}

/** The one way from a part to the server: a press for each write, and his word for each change. */
export function writeDesk(options: WriteOptions, desk: WriteDesk) {
	let writing = false;

	/** The change as the page knows it, or why there is none. */
	function changeOf(message: Extract<Asked, { t: "change" }>) {
		const row = Object.values(desk.given)
			.flatMap((answer) => answer.rows)
			.find((row) => row.id === message.record);
		if (!desk.can.change || !row?.kind || !options.changes.includes(row.kind))
			return REFUSED.kind;
		// Else he would be shown other values than those that are lost.
		if (row.version !== message.version) return REFUSED.stale;
		const names = Object.keys(message.vals).filter(
			(name) => message.vals[name] !== row.vals[name],
		);
		if (names.length === 0) return REFUSED.same;
		const pick = (vals: Vals): Vals =>
			Object.fromEntries(
				names.flatMap((name) => {
					const value = Object.hasOwn(vals, name) ? vals[name] : undefined;
					return value === undefined ? [] : [[name, value]];
				}),
			);
		const { id: record, kind, at, when, text } = row;
		const [before, after] = [pick(row.vals), pick(message.vals)];
		return { kind, record, at, when, text, before, after };
	}

	async function run(message: Asked): Promise<WriteAnswer> {
		// Used up before anything else is looked at: a refused write takes the press with it.
		const without = desk.spend();
		if (writing) return refused("busy");
		if (message.t === "add") {
			if (!desk.can.add || !options.adds.includes(message.kind))
				return refused("kind");
			if (without) return refused(without === "moved" ? "moved" : "press");
			const { kind, vals } = message;
			const answer = await alone(() =>
				options.write({ do: "add", kind, vals }),
			);
			if (answer.ok) options.onAdded(answer.saved);
			return answer;
		}
		const change = changeOf(message);
		if (typeof change === "string") return { ok: false, say: change };
		if (without) return refused(without === "moved" ? "moved" : "press");
		return alone(async () => {
			if (!(await ask(change)) || !desk.live()) return refused("no");
			return options.write({
				do: "change",
				record: change.record,
				version: message.version,
				vals: change.after,
			});
		});
	}
	async function ask(change: FrameChange): Promise<boolean> {
		desk.asking(true);
		try {
			return (await options.confirm(change)) === true;
		} finally {
			desk.asking(false);
		}
	}
	async function alone(work: () => Promise<WriteAnswer>): Promise<WriteAnswer> {
		writing = true;
		try {
			return await work();
		} catch {
			// The page tells the person what went wrong; the part only learns that it did.
			return { ok: false };
		} finally {
			writing = false;
		}
	}
	return run;
}

const refused = (why: keyof typeof REFUSED): WriteAnswer => ({
	ok: false,
	say: REFUSED[why],
});
