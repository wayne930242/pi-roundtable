import { Component, type ReactNode, type RefObject } from "react";
import type { TaskStatusCardView } from "../../src/api-types.ts";

import type { ApprovalIndex } from "../lib/approval-index.ts";
import type { Shown } from "../lib/note-desk.ts";
import { glide } from "../lib/note-glide.ts";

interface PositionProps {
	approvals?: ApprovalIndex | undefined;
	notes?: Shown | undefined;
	scroller: RefObject<HTMLDivElement | null>;
	cards?: readonly TaskStatusCardView[] | undefined;
	first?: number | undefined;
	away: boolean;
	adjust(delta: number): void;
	children: ReactNode;
}

interface Anchor {
	row: HTMLElement;
	y: number;
}
interface Before {
	anchor: Anchor | undefined;
	/** Lets the rows glide from where they stood. */
	glide: (() => void) | undefined;
}

/** A card can move from above to below the viewport without changing scrollHeight. Measure
 * a message before React moves the DOM, then compensate for just the shift the browser left. */
export class ReadingPosition extends Component<
	PositionProps,
	unknown,
	Before | null
> {
	override getSnapshotBeforeUpdate(previous: PositionProps): Before | null {
		const { notes, scroller } = this.props;
		const box = scroller.current;
		if (!box) return null;
		const pressed =
			previous.notes && notes && previous.notes.moves !== notes.moves;
		return {
			anchor: this.#anchor(previous, box),
			glide: pressed ? glide(box) : undefined,
		};
	}

	#anchor(previous: PositionProps, box: HTMLElement): Anchor | undefined {
		const { cards, approvals, notes, away, first } = this.props;
		if (
			(!cards && !approvals && !previous.approvals && !notes) ||
			!away ||
			(cards === previous.cards &&
				approvals === previous.approvals &&
				notes === previous.notes &&
				first === previous.first)
		)
			return undefined;
		const top = box.getBoundingClientRect().top;
		for (const row of box.querySelectorAll<HTMLElement>(
			".messages > :is([data-mid], [data-card], [data-notes], .line)",
		)) {
			if (row.hasAttribute("data-approval-slot")) continue;
			const rect = row.getBoundingClientRect();
			if (rect.bottom <= top) continue;
			// A card that is cut off above opens and folds there, over what stands below it.
			if (row.dataset.notes && rect.top < top) continue;
			// A moved card or prepend can toggle the author line above the same text.
			const content = row.querySelector<HTMLElement>(".bubble") ?? row;
			return { row: content, y: content.getBoundingClientRect().top };
		}
		return undefined;
	}

	override componentDidUpdate(
		previous: PositionProps,
		_state: unknown,
		before?: Before | null,
	) {
		const anchor = before?.anchor;
		if (anchor?.row.isConnected)
			this.props.adjust(anchor.row.getBoundingClientRect().top - anchor.y);
		else if (
			(this.props.cards !== previous.cards ||
				this.props.approvals !== previous.approvals ||
				this.props.notes !== previous.notes) &&
			!this.props.away
		)
			this.props.adjust(0);
		before?.glide?.();
	}

	override render() {
		return this.props.children;
	}
}
