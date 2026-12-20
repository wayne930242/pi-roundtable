import { Component, type ReactNode, type RefObject } from "react";
import type { TaskStatusCardView } from "../../src/api-types.ts";

import type { ApprovalIndex } from "../lib/approval-index.ts";

interface PositionProps {
	approvals?: ApprovalIndex | undefined;
	scroller: RefObject<HTMLDivElement | null>;
	cards: readonly TaskStatusCardView[] | undefined;
	first: number | undefined;
	away: boolean;
	adjust(delta: number): void;
	children: ReactNode;
}

interface Anchor {
	row: HTMLElement;
	y: number;
}

/** A card can move from above to below the viewport without changing scrollHeight. Measure
 * a message before React moves the DOM, then compensate for just the shift the browser left. */
export class ReadingPosition extends Component<
	PositionProps,
	unknown,
	Anchor | null
> {
	override getSnapshotBeforeUpdate(previous: PositionProps): Anchor | null {
		const { cards, approvals, scroller, away, first } = this.props;
		const box = scroller.current;
		if (
			!box ||
			(!cards && !approvals && !previous.approvals) ||
			!away ||
			(cards === previous.cards &&
				approvals === previous.approvals &&
				first === previous.first)
		)
			return null;
		const top = box.getBoundingClientRect().top;
		for (const row of box.querySelectorAll<HTMLElement>(
			".messages > :is([data-mid], [data-card], .line)",
		)) {
			if (row.hasAttribute("data-approval-slot")) continue;
			const rect = row.getBoundingClientRect();
			if (rect.bottom <= top) continue;
			// A moved card or prepend can toggle the author line above the same text.
			const content = row.querySelector<HTMLElement>(".bubble") ?? row;
			return { row: content, y: content.getBoundingClientRect().top };
		}
		return null;
	}

	override componentDidUpdate(
		previous: PositionProps,
		_state: unknown,
		anchor?: Anchor | null,
	) {
		if (anchor?.row.isConnected)
			this.props.adjust(anchor.row.getBoundingClientRect().top - anchor.y);
		else if (
			(this.props.cards !== previous.cards ||
				this.props.approvals !== previous.approvals) &&
			!this.props.away
		)
			this.props.adjust(0);
	}

	override render() {
		return this.props.children;
	}
}
