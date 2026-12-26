import { Children, useCallback, useRef, useState } from "react";
import { Icon } from "../../../components/icons.tsx";
import { Notices } from "../../../components/notices.tsx";
import { Sheet } from "../../../components/sheet.tsx";
import { panelId, Tabs, tabId } from "../../../components/tabs.tsx";
import { translate as t } from "../../../lib/messages.ts";
import { useSpace } from "../../space-context.ts";
import type { PartView } from "../registry.tsx";
import { elOf } from "./lookup.ts";

/**
 * The parts that show what they hold only when asked. What a tab or a fold hides stays as he left it,
 * and which one is open is the Space's to keep, so it outlasts another page; nothing that arrives
 * from the server opens or closes one.
 */

export function TabsPart({ el, names, children }: PartView<"Tabs">) {
	const space = useSpace();
	const ids = elOf(space.view?.def, el)?.children ?? [];
	const tabs = names.map((label, at) => ({ value: ids[at] ?? `${at}`, label }));
	// The one he sees at first stays, also when a new version puts another one before it.
	const [first] = useState(tabs[0]?.value);
	const chosen = space.choice(el) ?? first;
	const { value } = tabs.find((tab) => tab.value === chosen) ??
		tabs[0] ?? { value: "" };
	const prefix = `${space.id}-${el}`;
	return (
		<>
			<Tabs
				className="space-names"
				label={t("Which ones")}
				prefix={prefix}
				value={value}
				tabs={tabs}
				onChange={(id) => space.choose(el, id)}
			/>
			{Children.map(children, (child, at) => {
				const own = tabs[at]?.value ?? "";
				return (
					<div
						role="tabpanel"
						id={panelId(prefix, own)}
						aria-labelledby={tabId(prefix, own)}
						hidden={own !== value}
					>
						{child}
					</div>
				);
			})}
		</>
	);
}

export function FoldPart({
	el,
	title,
	open = false,
	children,
}: PartView<"Fold">) {
	const space = useSpace();
	const [first] = useState(open ? "open" : "shut");
	const shown = (space.choice(el) ?? first) === "open";
	const id = `${space.id}-${el}-body`;
	return (
		<>
			<h2 className="space-fold">
				<button
					type="button"
					aria-expanded={shown}
					aria-controls={id}
					onClick={() => space.choose(el, shown ? "shut" : "open")}
				>
					<span>{title}</span>
					<Icon name="chevron" />
				</button>
			</h2>
			<div id={id} className="space-held" data-dir="down" hidden={!shown}>
				{children}
			</div>
		</>
	);
}

export function DialogPart({ label, title, children }: PartView<"Dialog">) {
	const [open, setOpen] = useState(false);
	const button = useRef<HTMLButtonElement>(null);
	const close = useCallback(() => setOpen(false), []);
	const back = useCallback(() => button.current, []);
	return (
		<>
			<button
				ref={button}
				type="button"
				className="secondary"
				aria-haspopup="dialog"
				onClick={() => setOpen(true)}
			>
				{label}
			</button>
			<Sheet
				open={open}
				title={title}
				holdsWords
				onClose={close}
				restoreFocus={back}
			>
				<div className="space-held" data-dir="down">
					{children}
				</div>
				{/* The page behind it cannot be pressed: a notice of what he does here, and its way back, stand here. */}
				<Notices />
			</Sheet>
		</>
	);
}
