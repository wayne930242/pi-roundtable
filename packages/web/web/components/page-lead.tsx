import { type ReactNode, type Ref, useLayoutEffect, useRef } from "react";
import { translate as t } from "../lib/messages.ts";
import type { TaskAgent } from "../lib/task-workspace.ts";
import { Icon } from "./icons.tsx";
import { TaskPortrait } from "./task-index.tsx";

/** The portrait of the head has the size it has in the column, so opening a row changes no face. */
const PORTRAIT = 38;

/**
 * The head of a page opened from the task column, the same for a task and for a knight's own
 * conversation: the way back, who, what it is called with one line on how it stands, the one step
 * that fits now, and the menu of everything else.
 */
export function PageLead(props: {
	/** On a phone the page lies over the place it was opened from. */
	back: { name: string; go(): void } | undefined;
	agent: TaskAgent | null;
	title: string;
	/** Whose it is, before how it stands. Where both do not fit, the name gives way. */
	who?: string | undefined;
	note: string;
	/** The step that fits now. */
	children?: ReactNode;
	menu?: {
		ref?: Ref<HTMLButtonElement>;
		hold?(button: HTMLElement): void;
		open(): void;
	};
}) {
	const { back, menu } = props;
	const way = useRef<HTMLButtonElement>(null);
	const phone = !!back;
	useLayoutEffect(() => {
		if (phone) way.current?.focus({ preventScroll: true });
	}, [phone]);
	return (
		<header className="page-lead">
			{back && (
				<button
					ref={way}
					type="button"
					className="icon-button page-back"
					aria-label={t("Back to {name}", { name: back.name })}
					onClick={back.go}
				>
					<Icon name="back" />
				</button>
			)}
			<TaskPortrait agent={props.agent} size={PORTRAIT} />
			<div className="lead-text">
				<h2 title={props.title}>{props.title}</h2>
				<small>
					{props.who && <span className="lead-who">{props.who}</span>}
					<span>{props.who ? ` · ${props.note}` : props.note}</span>
				</small>
			</div>
			{props.children}
			{menu && (
				<button
					ref={menu.ref}
					type="button"
					className="icon-button"
					aria-label={t("Task actions")}
					aria-haspopup="dialog"
					// A tap here drops the selection, so what was selected is taken as the finger lands.
					onPointerDown={(event) => menu.hold?.(event.currentTarget)}
					onClick={(event) => {
						// A key pressed on it was no finger.
						if (event.detail === 0) menu.hold?.(event.currentTarget);
						menu.open();
					}}
				>
					<Icon name="more" />
				</button>
			)}
		</header>
	);
}
