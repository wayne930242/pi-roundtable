import type { RoomView } from "../../src/api-types.ts";
import { store } from "../lib/app-store.ts";
import { translate as t } from "../lib/messages.ts";
import { onScreen } from "../lib/pane.ts";
import { fixedRoom } from "../lib/primary-chat.ts";
import { navigate } from "../lib/router.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { Icon } from "./icons.tsx";
import { Sheet } from "./sheet.tsx";
import { TaskPortrait } from "./task-index.tsx";
import type { LeaveIndex } from "./work-menu.tsx";
import { useWorkSheet } from "./work-sheet.tsx";

const label = (entry: RoomView) => entry.displayName || entry.name;

/** Prefer a distinctive word, then a fragment, over clipping every handle to the same prefix. */
function compactName(name: string, peers: string[]) {
	if (name.length <= 5) return `@${name}`;
	const starts = Array.from(name, (_, i) => i);
	const words = starts.filter((i) => !i || name[i - 1] === "-");
	for (const start of [...words, ...starts]) {
		const piece = name.slice(start, start + 4);
		if (peers.some((other) => !other.startsWith(name) && other.includes(piece)))
			continue;
		return `${start ? "…" : "@"}${piece}${start + 4 < name.length ? "…" : ""}`;
	}
	// If every fragment occurs elsewhere, use the same number in both views.
	return `#${peers.toSorted().indexOf(name) + 1}`;
}

export function WorkEntries({
	entries,
	current,
	leave,
	home,
	heading = false,
}: {
	entries: RoomView[];
	current?: string;
	leave: LeaveIndex;
	home(): void;
	/** The switch is the header of the conversation: the open entry is its title. */
	heading?: boolean;
}) {
	const owner = useWorkVisit()?.memory.owner;
	const overflow = entries.length > 3 ? entries.slice(2) : [];
	const active = overflow.find((entry) => entry.key === current);
	const sheet = useWorkSheet("entries", !!overflow.length);
	// Keep the sheet hook mounted to retire its history entry even if the last room disappears.
	if (!entries.length) return null;
	const groups = new Map<string, string[]>();
	for (const entry of entries) {
		const text = label(entry);
		const peers = groups.get(text);
		if (peers) peers.push(entry.name);
		else groups.set(text, [entry.name]);
	}
	function identity(entry: RoomView) {
		const text = label(entry);
		const peers = groups.get(text);
		if (!peers || peers.length < 2) return { title: text };
		const tag = compactName(entry.name, peers);
		const full = tag.startsWith("#")
			? `${tag} · @${entry.name}`
			: `@${entry.name}`;
		return { title: `${text} · ${full}`, tag, full };
	}
	function pick(entry: RoomView) {
		sheet.selected();
		if (entry.coordinator) return home();
		leave(() => {
			const state = store.getState();
			if (state.principal?.id !== owner || !fixedRoom(state, entry.key)) return;
			if (current !== entry.key) navigate("room", entry.key);
			else
				onScreen("[data-primary] .composer textarea")?.focus({
					preventScroll: true,
				});
		});
	}
	function button(entry: RoomView, inList = false) {
		const { title, tag, full } = identity(entry);
		const Name = heading && !inList && current === entry.key ? "h1" : "span";
		return (
			<button
				key={entry.key}
				type="button"
				aria-current={current === entry.key || undefined}
				onClick={() => pick(entry)}
				title={title}
				aria-label={tag ? title : undefined}
			>
				<TaskPortrait
					agent={{ name: entry.name, spec: entry.character }}
					size={heading && !inList ? 32 : 24}
				/>
				<Name className="task-clip">
					{label(entry)}
					{tag && <small className="entry-name">{inList ? full : tag}</small>}
				</Name>
			</button>
		);
	}
	const selected = active && identity(active);
	return (
		<div className={heading ? "entry-switch" : "entry-section"}>
			{!heading && <span>{t("Fixed entries")}</span>}
			<fieldset className="work-entries" aria-label={t("Fixed entries")}>
				{(overflow.length ? entries.slice(0, 2) : entries).map((entry) =>
					button(entry),
				)}
				{!!overflow.length && (
					<button
						type="button"
						className="work-overflow"
						aria-haspopup="dialog"
						aria-current={!!active || undefined}
						title={selected?.title}
						aria-label={selected && `${t("More entries")} · ${selected.title}`}
						ref={sheet.trigger}
						onClick={sheet.show}
					>
						<span className="task-clip">
							{t("More entries")}
							{selected && (
								<small className={selected.tag && "entry-name"}>
									{selected.tag ?? selected.title}
								</small>
							)}
						</span>
						<Icon name="chevron" size={14} />
					</button>
				)}
			</fieldset>
			{sheet.open && !!overflow.length && (
				<Sheet
					open
					immediate={sheet.nested}
					title={t("More entries")}
					onClose={sheet.dismiss}
				>
					<div className="entry-list">
						{overflow.map((entry) => button(entry, true))}
					</div>
				</Sheet>
			)}
		</div>
	);
}
