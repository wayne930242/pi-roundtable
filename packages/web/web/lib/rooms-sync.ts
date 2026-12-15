import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { store, useSelector } from "./app-store.ts";
import { chatsHome } from "./home-mode.ts";

/**
 * Fetches the room list at the start, after every `changed`, after every reconnect and on `version`
 * (the live stream's count). An answer is taken unless the answer of a later request was taken
 * already, so a run of `changed` frames that outpaces the fetch still lands the newest answer that
 * comes back, instead of dropping each one for the next and showing nothing until things go quiet.
 */
export function useRoomsSync(enabled: boolean, version: number): boolean {
	// If the first fetch fails, the entry route must still offer the normal list and navigation.
	const [failed, setFailed] = useState(false);
	const revision = useSelector((state) => state.revision);
	const connects = useSelector((state) => state.connects);
	/** The newest request asked, and the newest whose answer the page took. */
	const asked = useRef(0);
	const taken = useRef(0);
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
		asked.current += 1;
		const request = asked.current;
		const current = () =>
			alive.current && store.getState().connects === connects;
		api.rooms().then(
			(view) => {
				if (!current() || request < taken.current) return;
				taken.current = request;
				store.dispatch({
					type: "rooms_loaded",
					rooms: view.rooms,
					pins: view.pins,
					// Rooms are hidden only on the chat list; the room list shows every room.
					hidden: chatsHome() ? view.hidden : [],
					folders: view.folders,
				});
			},
			() => {
				if (current() && request === asked.current) setFailed(true);
			},
		);
	}, [enabled, revision, connects, version]);
	return failed;
}
