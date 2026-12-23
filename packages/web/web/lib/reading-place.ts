/** Where a conversation is read: a message, and how far it stands from the top of the view. */
export interface Place {
	id: string;
	offset: number;
}

/** The first row in view, and how far it stands from the top of the view. */
export function placeIn(box: HTMLElement): Place | undefined {
	const top = box.getBoundingClientRect().top;
	for (const row of box.querySelectorAll<HTMLElement>("[data-mid]")) {
		const rect = row.getBoundingClientRect();
		if (rect.bottom > top && row.dataset.mid)
			return { id: row.dataset.mid, offset: rect.top - top };
	}
}

/** How far the view has to move to have the row back where it was. */
export function driftOf(box: HTMLElement, place: Place): number | undefined {
	const row = [...box.querySelectorAll<HTMLElement>("[data-mid]")].find(
		(one) => one.dataset.mid === place.id,
	);
	return (
		row &&
		row.getBoundingClientRect().top -
			box.getBoundingClientRect().top -
			place.offset
	);
}
