import { type RefObject, useLayoutEffect } from "react";
import { store } from "./app-store.ts";
import { type RoomPosition, useWorkVisit } from "./work-return.ts";

function position(box: HTMLElement, room: string): RoomPosition {
	const value: RoomPosition = {
		top: box.scrollTop,
		first: store.getState().rooms[room]?.messages[0]?.id,
	};
	const top = box.getBoundingClientRect().top;
	for (const row of box.querySelectorAll<HTMLElement>("[data-mid]")) {
		const rect = row.getBoundingClientRect();
		if (rect.bottom <= top || !row.dataset.mid) continue;
		value.anchor = { id: row.dataset.mid, offset: rect.top - top };
		break;
	}
	return value;
}

/** Losing focus trims a room to one page. Fetch back to the saved boundary, not just
 * the newest page's pixel offset. Each fetch must make progress. */
export function useWorkReading(
	room: string,
	loaded: boolean,
	scroller: RefObject<HTMLDivElement | null>,
	restore: (position: number) => void,
	loadOlder: (room: string) => Promise<boolean>,
) {
	const positions = useWorkVisit()?.memory.positions;
	useLayoutEffect(() => {
		const box = scroller.current;
		if (!loaded || !box || !positions) return;
		const saved = positions.get(room);
		let cancelled = false;
		let frame: number | undefined;
		function apply(element: HTMLElement, at: RoomPosition) {
			const anchor = at.anchor;
			const row =
				anchor &&
				[...element.querySelectorAll<HTMLElement>("[data-mid]")].find(
					(node) => node.dataset.mid === anchor.id,
				);
			restore(
				row && anchor
					? element.scrollTop +
							row.getBoundingClientRect().top -
							element.getBoundingClientRect().top -
							anchor.offset
					: at.top,
			);
		}
		if (saved) {
			apply(box, saved);
			const read = async () => {
				let previous = Infinity;
				while (!cancelled && saved.first !== undefined) {
					const current = store.getState().rooms[room];
					const first = current?.messages[0]?.id;
					if (
						!current?.more ||
						first === undefined ||
						first <= saved.first ||
						first >= previous
					)
						break;
					previous = first;
					if (!(await loadOlder(room).catch(() => false))) break;
				}
				if (!cancelled && previous < Infinity)
					frame = requestAnimationFrame(() => apply(box, saved));
			};
			void read();
		}
		return () => {
			cancelled = true;
			if (frame !== undefined) cancelAnimationFrame(frame);
			positions.set(room, position(box, room));
		};
	}, [room, loaded, scroller, positions, restore, loadOlder]);
}
