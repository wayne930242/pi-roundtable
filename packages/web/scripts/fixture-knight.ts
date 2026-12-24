import {
	APP_PROTOCOL,
	POCKET_PROTOCOL,
	type PocketNote,
} from "../src/api-types.ts";
import { builderAnswer, forBuilder } from "./fixture-builder.ts";

// The knight beside a note, in the fixture: a model that answers at once with changes of its own,
// so an invitation can be walked through with no login. It reads what a real one is given.

/** How long it seems to think. */
const THINKS_MS = 1500;

interface Question {
	paragraphs: { at: number; text: string }[];
	declined: { before: string; after: string }[];
}

export const HAN = /\p{Script=Han}/u;
/** "First settle the time and whom to ask", and "Without a time and a person it is easily forgotten". */
const SETTLE = "\u5148\u78ba\u8a8d\u6642\u9593\u548c\u8981\u627e\u7684\u4eba";
const FORGOTTEN =
	"\u5c11\u4e86\u6642\u9593\u548c\u5c0d\u8c61\uff0c\u4e4b\u5f8c\u5bb9\u6613\u5fd8\u8a18\u3002";
/** A paragraph as it might be better, and why; none for one that says enough already. */
function idea(text: string): { after: string; reason: string } | undefined {
	if (text.length < 8 || /^\s*(?:```|>|\d+\.|- \w+:)/.test(text)) return;
	if (HAN.test(text))
		return text.includes(SETTLE)
			? undefined
			: {
					after: `${text.replace(/\u3002?$/, "")}\u3002${SETTLE}\u3002`,
					reason: FORGOTTEN,
				};
	return /by Friday/.test(text)
		? undefined
		: {
				after: `${text.replace(/[.!]?$/, "")}, by Friday.`,
				reason: "Without a day it is easily put off.",
			};
}

/** Takes the place of the host's model logins: here only the notebook and the Builder of the Spaces ask. */
export async function knightPlugin() {
	const { COMPLETIONS, definePlugin } = await import("pi-roundtable");
	return definePlugin({
		name: "fixture-knight",
		provides: [COMPLETIONS],
		replaces: [COMPLETIONS],
		setup: ({ services }) => {
			services.provide(COMPLETIONS, {
				async complete({ text, signal }) {
					await Bun.sleep(THINKS_MS);
					signal.throwIfAborted();
					const asked: Question | object = JSON.parse(text);
					if (forBuilder(asked)) return builderAnswer(asked);
					const { paragraphs, declined } = asked as Question;
					const suggestions = paragraphs
						.toReversed()
						.flatMap(({ at, text }) => {
							const found = idea(text);
							return found && !declined.some((one) => one.before === text)
								? [{ at, ...found }]
								: [];
						})
						.slice(0, 1);
					return JSON.stringify({ suggestions });
				},
			});
			return {};
		},
	});
}

/** Opens a note as a page does until the knight beside it has suggested something. */
export async function askKnight(
	origin: string,
	send: (path: string, method: string, body?: object) => Promise<Response>,
	id: string,
	agent: string,
): Promise<void> {
	await send(`${id}/knight`, "PUT", { agent });
	const socket = new WebSocket(
		`${origin.replace("http", "ws")}/console/api/socket`,
		{
			protocols: [APP_PROTOCOL, POCKET_PROTOCOL],
			headers: { origin },
		} as never,
	);
	const page = await new Promise<string>((resolve, reject) => {
		socket.onerror = () => reject(new Error("the socket did not open"));
		socket.onmessage = ({ data }) => {
			const frame = JSON.parse(String(data));
			if (frame.type === "ready") resolve(frame.page);
		};
	});
	const look = async (open: boolean) => {
		const answer = await send(`${id}/look`, "POST", { version: 1, open, page });
		return (await answer.json()) as PocketNote;
	};
	let note = await look(true);
	for (let tries = 0; !note.suggestions.length && tries < 40; tries += 1) {
		await Bun.sleep(250);
		note = await look(true);
	}
	await look(false);
	socket.close();
	if (!note.suggestions.length) throw new Error("the knight had no idea");
}
