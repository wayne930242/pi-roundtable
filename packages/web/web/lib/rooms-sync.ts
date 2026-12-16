import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { store, useSelector } from "./app-store.ts";
import { chatsHome } from "./home-mode.ts";

// All three sources (sync, deep links and team edits) write the same store. A late answer
// must not undo a newer accepted listing or cross a socket boundary.
let asked = 0;
let taken = 0;
export function beginRoomListing(connects = store.getState().connects) {
	const sequence = ++asked;
	return () => {
		if (store.getState().connects !== connects || sequence < taken)
			return false;
		taken = sequence;
		return true;
	};
}

/**
 * Fetches the room list at the start, after every `changed`, after every reconnect and on `version`
 * (the live stream's count). An answer is taken unless the answer of a later request was taken
 * already, so a run of `changed` frames that outpaces the fetch still lands the newest answer that
 * comes back, instead of dropping each one for the next and showing nothing until things go quiet.
 */
export function useRoomsSync(
	enabled: boolean,
	version: number,
	visit?: object,
) {
	const [accepted, setAccepted] = useState<{
		visit: object | undefined;
		connects: number;
	}>();
	// If the first fetch fails, the entry route must still offer the normal list and navigation.
	const [failed, setFailed] = useState<number>();
	const revision = useSelector((state) => state.revision);
	const connects = useSelector((state) => state.connects);
	const latest = useRef<() => boolean>(undefined);
	const alive = useRef(false);
	useEffect(() => {
		alive.current = enabled;
		return () => {
			alive.current = false;
		};
	}, [enabled]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: revision and version trigger refreshes
	useEffect(() => {
		if (!enabled) return;
		const accept = beginRoomListing(connects);
		latest.current = accept;
		api.rooms().then(
			(view) => {
				if (!alive.current || !accept()) return;
				store.dispatch({
					type: "rooms_loaded",
					rooms: view.rooms,
					pins: view.pins,
					// Rooms are hidden only on the chat list; the room list shows every room.
					hidden: chatsHome() ? view.hidden : [],
					folders: view.folders,
				});
				setAccepted({ visit, connects });
				setFailed(undefined);
			},
			() => {
				if (alive.current && accept === latest.current) setFailed(connects);
			},
		);
	}, [enabled, revision, connects, version, visit]);
	return {
		failed: failed === connects,
		checked: accepted?.visit === visit,
		fresh:
			accepted?.visit === visit &&
			accepted?.connects === connects &&
			failed !== connects,
	};
}
