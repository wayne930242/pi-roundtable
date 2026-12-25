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

/** Share a login mark across this guest's tabs, never touching another guest's drafts. */
export function openDevice(id: string) {
	const storage = local();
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
	const add = (typed: Typed, name?: string) => {
		const text = Object.values(typed)
			.filter((value) => value !== "")
			.join(" / ");
		if (text) lines.add(name ? `${name} ${text}` : text);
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
				add(typed, preview ? space.kind(kind)?.name : undefined);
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
