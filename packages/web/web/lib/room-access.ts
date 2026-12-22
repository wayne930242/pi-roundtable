import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { store, useSelector } from "./app-store.ts";
import { keepDraft } from "./drafts.ts";
import { chatsHome } from "./home-mode.ts";
import { beginRoomListing } from "./rooms-sync.ts";
import { useWorkVisit } from "./work-return.ts";

/** Whether the person can still open this room: listed, or answered by its own address once the list had no word of it. */
export function useRoomAccess(roomKey: string) {
	const work = !!useWorkVisit();
	const listed = useSelector((state) => state.listed);
	const view = useSelector((state) => state.rooms[roomKey]?.view, roomKey);
	// A thread's link can arrive before the room list does; ask for the list once before giving up.
	const connects = useSelector((state) => state.connects);
	const [checked, setChecked] = useState<number>();
	const rechecked = checked === connects;
	const inList = useSelector((state) => state.order.includes(roomKey), roomKey);
	const [direct, setDirect] = useState<number>();
	const unknown = listed && (!view || (work && !inList && direct !== connects));
	useEffect(() => {
		if (!unknown || rechecked) return;
		let current = true;
		const accept = beginRoomListing(connects);
		const recheck = async () => {
			try {
				const listing = await api.rooms();
				if (!current || store.getState().connects !== connects) return;
				if (accept())
					store.dispatch({
						type: "rooms_loaded",
						rooms: listing.rooms,
						pins: listing.pins,
						hidden: chatsHome() ? listing.hidden : [],
						folders: listing.folders,
					});
				// A thread dismissed from the list is not in it and still opens by its address.
				if (
					work
						? !store.getState().order.includes(roomKey)
						: !store.getState().rooms[roomKey]?.view
				) {
					const { room: view } = await api.room(roomKey);
					const state = store.getState();
					if (
						current &&
						state.connects === connects &&
						view.key === roomKey &&
						(work
							? !state.order.includes(roomKey)
							: !state.rooms[roomKey]?.view)
					) {
						store.dispatch({ type: "room_viewed", view });
						setDirect(connects);
					}
				}
			} catch {
				if (work && current && store.getState().connects === connects)
					keepDraft(roomKey, "");
			}
			if (current) setChecked(connects);
		};
		recheck();
		return () => {
			current = false;
		};
	}, [unknown, rechecked, roomKey, connects, work]);
	return { connects, unknown, rechecked, listed };
}
