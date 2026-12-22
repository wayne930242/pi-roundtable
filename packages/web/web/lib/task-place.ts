import { useCallback, useLayoutEffect, useState } from "react";

/** A page of the board: its address, and the task and conversation it shows where they are known. */
export interface Place {
	key: string | undefined;
	task?: string | undefined;
	conversation?: string | undefined;
}

interface Trouble {
	text: string;
	/** The lock of the write that went wrong. */
	at: string;
	/** It says that the task was made before, which the box it was sent from says too. */
	made: boolean;
	/** The page the write belongs to. */
	place: Place;
	/** Where the person has seen it. */
	seen?: Place | undefined;
	/** Whether it may still be told on its page; without it, it always may. */
	holds?: ((place: Place) => boolean) | undefined;
}

/** The tabs of a task are one page, whatever its address; another conversation of it is another one. */
function stands({ place, seen }: Trouble, here: Place | undefined): boolean {
	if (!here) return false;
	if (here.key === place.key) return true;
	const { task, conversation } = seen ?? place;
	return (
		task !== undefined &&
		task === here.task &&
		(conversation === undefined ||
			here.conversation === undefined ||
			conversation === here.conversation)
	);
}

/** It says anew what the same write said on the same page. Another one there is told beside it. */
const replaces = (next: Trouble, one: Trouble) =>
	one.at === next.at && stands(one, next.place);

/** What it says is seen at `here` now. The same one where that is known already. */
function shownAt(trouble: Trouble, here: Place): Trouble {
	const { place, seen } = trouble;
	// A page can be in view before its task is read.
	const next: Place = {
		key: place.key,
		task: seen?.task ?? place.task ?? here.task,
		conversation: seen?.conversation ?? place.conversation ?? here.conversation,
	};
	return seen &&
		seen.task === next.task &&
		seen.conversation === next.conversation
		? trouble
		: { ...trouble, seen: next };
}

/**
 * What the writes that went wrong say, each on the page it belongs to. It waits there until the
 * person has seen it, and is gone for good once they go elsewhere.
 * `here` is the page in view, if it is one of the board's; `heard` is false while that page has
 * something else to say first, as during a reconnect.
 */
export function useTrouble(here: Place | undefined, heard: boolean) {
	const [troubles, setTroubles] = useState<readonly Trouble[]>([]);
	const key = here?.key;
	const task = here?.task;
	const conversation = here?.conversation;
	const away = !here;
	useLayoutEffect(() => {
		if (!heard) return;
		const now = away ? undefined : { key, task, conversation };
		const next = troubles.flatMap((one) =>
			now && stands(one, now) ? shownAt(one, now) : one.seen ? [] : one,
		);
		if (
			next.length !== troubles.length ||
			next.some((one, at) => one !== troubles[at])
		)
			setTroubles(next);
	}, [troubles, heard, away, key, task, conversation]);
	const say = useCallback(
		(what: Omit<Trouble, "seen">) =>
			setTroubles((held) => [
				...held.filter((one) => !replaces(what, one)),
				what,
			]),
		[],
	);
	/** A new write ends what the person has seen; what nobody has seen yet waits on its page. */
	const begin = useCallback(
		() => setTroubles((held) => held.filter((one) => !one.seen)),
		[],
	);
	/** What went wrong under one lock came right after all. */
	const settle = useCallback(
		(at: string) => setTroubles((held) => held.filter((one) => one.at !== at)),
		[],
	);
	/** The write itself opens another page, which takes along what it has to say. */
	const move = useCallback(
		(from: Place, place: Place) =>
			setTroubles((held) => {
				const own = held
					.filter((one) => one.place === from)
					.map((one) => ({ ...one, place, seen: undefined }));
				if (!own.length) return held;
				return [
					...held.filter(
						(one) =>
							one.place !== from && !own.some((next) => replaces(next, one)),
					),
					...own,
				];
			}),
		[],
	);
	return {
		/** Those of the page in view, the newest last. */
		troubles: troubles.filter(
			(one) => stands(one, here) && one.holds?.(one.place) !== false,
		),
		say,
		begin,
		settle,
		move,
	};
}
