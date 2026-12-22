import type { ReactNode } from "react";
import { translate as t } from "../lib/messages.ts";
import { Icon, type IconName } from "./icons.tsx";
import { Sheet } from "./sheet.tsx";

/** Everything a page can do beside its one step, in groups. */
export function PageMenu(props: { close(): void; children: ReactNode }) {
	return (
		<Sheet title={t("Task actions")} open onClose={props.close}>
			<div className="page-menu">{props.children}</div>
		</Sheet>
	);
}

/** One group of the menu; a group without an item takes no place. */
export function MenuGroup(props: { name: string; children: ReactNode }) {
	return (
		<section aria-label={props.name}>
			<h3>{props.name}</h3>
			{props.children}
		</section>
	);
}

export function MenuRow(props: {
	icon: IconName;
	pressed?: boolean;
	disabled?: boolean;
	run(): void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			aria-pressed={props.pressed}
			disabled={props.disabled}
			onClick={props.run}
		>
			<Icon name={props.icon} size={20} />
			{props.children}
		</button>
	);
}

export function MenuLink(props: {
	icon: IconName;
	href: string;
	children: ReactNode;
}) {
	return (
		<a href={props.href}>
			<Icon name={props.icon} size={20} />
			{props.children}
		</a>
	);
}
