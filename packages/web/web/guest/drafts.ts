import type { Kind } from "../../src/space/types.ts";
import { translate as t } from "../lib/messages.ts";
import {
	keyOf,
	keysOf,
	local,
	loginKey,
	SPACES,
} from "../lib/pocket-device.ts";
import { Device } from "../space/device.ts";
import { unreadPartText } from "../space/kept-parts.ts";
import type { OpenSpace } from "../space/open-space.ts";
import type { Typed } from "../space/typed.ts";
import { unreadDrafts } from "../space/words.ts";

const endingKey = (id: string) => `rt-guest-ended:${encodeURIComponent(id)}`;
export function hasEnded(id: string) {
	return local()?.getItem(endingKey(id)) === "";
}
/** The server tells only one tab. Leave the id alone for the others, never a name or any words. */
export function endOnDevice(id: string) {
	discard(id);
	try {
		local()?.setItem(endingKey(id), "");
	} catch {
		/* A full device can still show this tab's words. */
	}
}
/** Share a login mark across this guest's tabs, never touching another guest's drafts. */
export function openDevice(id: string) {
	const storage = local();
	storage?.removeItem(endingKey(id));
	const mark = loginKey(id);
	if (storage && storage.getItem(mark) === null) {
		try {
			storage.setItem(mark, crypto.randomUUID());
		} catch {
			/* No room. Current words still live in memory. */
		}
	}
	return new Device(id, storage);
}
export function discard(id: string) {
	const storage = local();
	if (!storage) return;
	storage.removeItem(loginKey(id));
	const prefix = keyOf(id, "", SPACES);
	for (const key of keysOf(storage))
		if (key.startsWith(prefix)) storage.removeItem(key);
}
/** Only text typed by the guest. Never carry a definition, a saved record or part code to the ended page. */
export function remaining(
	spaces: Iterable<OpenSpace>,
	device: Device | undefined,
	preview = false,
) {
	const lines = new Set<string>();
	const add = (typed: Typed, kind?: Kind) => {
		const used = new Set<string>();
		const display = kind?.show.replace(/\{([^{}]+)\}/g, (_, field: string) => {
			used.add(field);
			return String(typed[field] ?? "");
		});
		const values = Object.entries(typed).flatMap(([field, value]) =>
			value !== "" && !used.has(field) ? [String(value)] : [],
		);
		if (display && [...used].some((field) => typed[field] !== undefined))
			values.unshift(display);
		if (!values.length) return;
		const text = values.reduce((entry, note) =>
			t("{entry}, {note}", { entry, note }),
		);
		lines.add(kind ? `${kind.name} ${text}` : text);
	};
	for (const space of spaces) {
		for (const key of space.held()) {
			const [, part, el] = key.split("/");
			if (part !== "words" || !el) continue;
			const words = space.words(el);
			for (const { kind, typed } of [
				...words.kinds().map((kind) => ({ kind, typed: words.typed(kind) })),
				...words.beside,
			]) {
				add(typed, preview ? space.kind(kind) : undefined);
			}
		}
		for (const text of space.kept.texts()) lines.add(text);
	}
	if (device)
		for (const name of device.names()) {
			if (name.split("/")[1] === "words")
				for (const typed of unreadDrafts(device, name)) add(typed);
			if (name.split("/")[1] === "kept")
				for (const text of unreadPartText(device, name)) lines.add(text);
		}
	return [...lines].join("\n");
}
