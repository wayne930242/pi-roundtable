import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useSelector } from "../lib/app-store.ts";
import type { ColumnRow, Section } from "../lib/column-rows.ts";
import { type OpenList, useColumn } from "../lib/column-state.ts";
import { useConfig } from "../lib/config.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { useMedia } from "../lib/media.ts";
import type { MenuHost } from "../lib/menu-acts.ts";
import { type ColumnAsk, columnMenu } from "../lib/menu-column.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { useInView } from "../lib/pane.ts";
import { navigate } from "../lib/router.ts";
import { taskDirectory } from "../lib/task-board-model.ts";
import type { useTaskBook } from "../lib/task-board-reads.ts";
import { keyForTask, matchesTarget } from "../lib/task-view.ts";
import { useUnreadCounts } from "../lib/unread-map.ts";
import { useVault } from "../lib/vault-live.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { segmentKey } from "../lib/work-segment.ts";
import css from "../styles/task-column.css" with { type: "text" };
import { ColumnDialogs } from "./column-dialogs.tsx";
import { ColumnItem } from "./column-row.tsx";
import { Icon } from "./icons.tsx";
import { SearchField } from "./search-field.tsx";
import { VaultWait } from "./vault-wait.tsx";
import { WaitingButton } from "./waiting-button.tsx";

/** How many rows more the past and a search show at a time. */
const PAGE = 30;
/** How near its end a list is when it reads on by itself. */
const NEAR_END = 600;

interface Props {
	data: ReturnType<typeof useTaskBook>;
	/** The conversations whose first message is on its way. */
	running: ReadonlySet<string>;
	/** Names what the address shows, so the column knows when the person went elsewhere. */
	place: string;
	/** The key of the open row, and the room open beside the column. */
	selected: string | undefined;
	room: string | undefined;
	open(key: string): void;
	create(): void;
	retry(): void;
}

/** The place an open task or record has; the list itself has the same without a key. */
export const boardPlace = (key = "") => `tasks/${key}`;

const heading = (section: Section) =>
	({
		waiting: t("Needs you"),
		active: t("In progress"),
		deferred: t("Set aside"),
		standing: t("Standing tasks"),
		recent: t("Recent conversations"),
	})[section];

/** What stands in for the sections before the first answer. */
const FIRST = [{ head: false, rows: 6 }];

/** The places of rows that may not be read now, or are not here yet. */
const places = (count: number) =>
	Array.from({ length: count }, (_, at) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: they are all alike
		<div key={at} className="row-hold" />
	));

/** The task column of the steady shell: what is on, in sections, and over them the past as a layer. */
export function TaskColumn(props: Props) {
	installStyle("task-column", css);
	const { data, place } = props;
	const { timeZone, panes } = useConfig();
	const board = useWorkVisit()?.memory.board;
	const [typed, setTyped] = useState(board?.query ?? "");
	useLayoutEffect(() => {
		if (board) board.query = typed;
	}, [board, typed]);
	const query = typed.trim();

	// ── The past stays open over the record it opened, and closes with any other place ──
	const [past, setPast] = useState<{
		place: string;
		record?: string;
		/** The next place is one the column itself went to, so the past stays open. */
		follow?: boolean;
	}>();
	if (past && past.place !== place)
		setPast(
			past.follow || place === boardPlace() || place === past.record
				? { ...past, place, follow: false }
				: undefined,
		);
	const column = useColumn(data, query, !!past, props.running);
	const { sections, cards, list, book } = column;

	const nav = useRef<HTMLElement>(null);
	const focus = (selector: string) =>
		nav.current?.querySelector<HTMLElement>(selector)?.focus({
			preventScroll: true,
		});
	const returning = useRef(false);
	useLayoutEffect(() => {
		if (past || !returning.current) return;
		returning.current = false;
		focus(".column-past-row");
	});
	// The search key can be pressed while the past lies over the box, or another page over the column.
	const asked = useSyncExternalStore(
		board?.changed.subscribe ?? noop,
		() => !!board?.search,
	);
	const search = () => {
		if (!board?.search) return;
		board.search = false;
		setPast(undefined);
		requestAnimationFrame(() => focus("input"));
	};
	const again = () => {
		column.refresh();
		props.retry();
	};
	useInView(() => {
		if (column.failed) again();
		search();
		return undefined;
	}, `column ${asked}`);

	// ── The rows ──
	const order = useSelector((state) => state.order);
	const counts = useUnreadCounts();
	const unread = (row: ColumnRow) => {
		if (row.kind === "task" || row.kind === "archive") return 0;
		const { room } = row.entry;
		if (row.kind === "room" && !row.entry.current) return 0;
		// The page counts the rooms of its list; of another one only the host's answer is known.
		const own = counts?.[room];
		return (
			own ??
			(row.kind === "receiver" || (counts && order.includes(room))
				? 0
				: row.entry.unread)
		);
	};
	const byName = new Map(
		(book ? taskDirectory(book) : []).map((rule) => [rule.name, rule]),
	);
	const agent = (name: string) => ({
		name,
		spec: byName.get(name)?.character,
	});
	function pick(row: ColumnRow) {
		if (row.kind === "receiver" || (row.kind === "room" && row.ask))
			return navigate("room", row.entry.room);
		if (board) board.focus = row.key;
		let key = row.key;
		if (row.kind === "task") {
			const { task, current, previous } = row.view;
			const prior = board?.choices.get(task.id);
			const chat =
				row.card === undefined
					? (prior?.assignmentVersion === task.assignmentVersion &&
							[...current, ...previous].find((one) =>
								matchesTarget(one, prior.target),
							)) ||
						current[0]
					: [...current, ...previous].find(
							(one) => one.conversationId === row.card,
						);
			if (row.section !== "standing" && row.ask !== "decision" && chat) {
				board?.bindings.set(chat.conversationId, task.id);
				key = keyForTask(chat);
			}
		} else {
			board?.titles.set(row.key, row.entry.displayName);
			key = segmentKey(
				{ ...row.entry, kind: row.kind },
				list?.query ? row.entry.message : undefined,
			);
		}
		if (past) setPast({ ...past, record: boardPlace(key) });
		props.open(key);
	}
	// ── What can be done with a row ──
	const [ask, setAsk] = useState<ColumnAsk>();
	const phone = useMedia("(max-width: 1023px)");
	const host: MenuHost = {
		grant: data.grant,
		save: data.save,
		refresh: again,
	};
	const menu = (row: ColumnRow) =>
		columnMenu(row, {
			purge: !!column.book?.purge,
			standing: !!column.book?.standing,
			schedules: panes.includes("schedules"),
			unread: unread(row),
			host,
			ask: setAsk,
		});
	/** Beside the list the open page gives way to the coordinator; a phone's goes back to the list. */
	function closed(key: string) {
		if (key !== props.selected) return;
		if (past) setPast({ ...past, follow: true });
		navigate(phone ? "tasks" : "");
	}
	const item = (row: ColumnRow, more?: { query: string; past: boolean }) => (
		<ColumnItem
			key={row.key}
			row={row}
			agent={agent}
			zone={timeZone}
			unread={unread(row)}
			current={
				props.room
					? row.kind === "room" &&
						row.entry.current &&
						row.entry.room === props.room
					: row.key === props.selected
			}
			pick={pick}
			menu={menu}
			{...more}
		/>
	);
	const paged = (view: "found" | "past", children?: ReactNode) => (
		<PagedList key={view} view={view} list={list} query={query}>
			{children}
			{list?.rows.map((row) =>
				item(row, {
					query: list.query,
					past: view === "found" && list.past(row),
				}),
			)}
		</PagedList>
	);

	// While access is checked again nothing of the last answer is drawn, only the places of its rows.
	const shape = useRef<{ head: boolean; rows: number }[]>(undefined);
	if (sections)
		shape.current = sections.map(({ id, rows }) => ({
			head: true,
			rows: rows.length + (id === "waiting" && cards.length ? 1 : 0),
		}));
	const failure = column.failed && (
		<p role="alert">
			{t("Could not load tasks.")}{" "}
			<button type="button" className="link-button" onClick={again}>
				{t("Refresh tasks")}
			</button>
		</p>
	);
	const waitCount = cards.length + (useVault()?.waiting.length ?? 0);
	const waiting = waitCount > 0 && (
		<>
			<VaultWait />
			{!!cards.length && <WaitingButton rows={cards} work="index" />}
		</>
	);
	const dialogs = (
		<ColumnDialogs
			ask={ask}
			data={data}
			host={host}
			onClose={() => setAsk(undefined)}
			closed={closed}
		/>
	);
	return (
		<>
			<nav
				ref={nav}
				className="task-index work-index task-column"
				aria-label={t("Tasks")}
			>
				<div className="column-top" inert={!!past}>
					<div className="task-index-head">
						<h1>{t("Tasks")}</h1>
						<button className="task-blank" type="button" onClick={props.create}>
							<Icon name="plus" size={18} />
							{t("New task")}
						</button>
					</div>
					<SearchField
						value={typed}
						onChange={setTyped}
						label={t("Search tasks and conversations")}
					/>
					{!past && failure}
					<div className="column-views">
						<div
							className="work-scroll"
							data-view="sections"
							inert={!!query}
							aria-busy={!sections}
						>
							{waiting && !sections?.some(({ id }) => id === "waiting") && (
								<section>
									<h2>
										{heading("waiting")}{" "}
										<span className="task-count">{waitCount}</span>
									</h2>
									{waiting}
								</section>
							)}
							{sections?.map(({ id, rows }) => (
								<section key={id} data-section={id}>
									<h2>
										{heading(id)}{" "}
										{id !== "recent" && (
											<span className="task-count">
												{rows.length + (id === "waiting" ? waitCount : 0)}
											</span>
										)}
									</h2>
									{id === "waiting" && waiting}
									{rows.map((row) => item(row))}
								</section>
							))}
							{sections && !sections.length && !waiting && (
								<div className="column-empty">
									<p>{t("Nothing on the list yet.")}</p>
									<button type="button" onClick={props.create}>
										{t("New task")}
									</button>
								</div>
							)}
							{!sections &&
								(shape.current ?? FIRST).map(({ head, rows }, at) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: the places of the sections that were there
									<div key={at}>
										{head && <div className="head-hold" />}
										{places(rows)}
									</div>
								))}
							{shape.current && (
								<button
									type="button"
									className="column-past-row"
									onClick={() => {
										setPast({ place });
										requestAnimationFrame(() =>
											focus(".column-past .task-return"),
										);
									}}
								>
									<span className="row-face">
										<Icon name="archive" size={20} />
									</span>
									<span>{t("Past and archived")}</span>
									<Icon name="chevron" size={18} />
								</button>
							)}
						</div>
						{query && paged("found")}
					</div>
				</div>
				{past && (
					<div className="column-past">
						<div className="task-index-head">
							<button
								className="icon-button task-return"
								type="button"
								aria-label={t("Back to tasks")}
								onClick={() => {
									returning.current = true;
									setPast(undefined);
								}}
							>
								<Icon name="back" size={20} />
							</button>
							<h1>{t("Past and archived")}</h1>
						</div>
						{paged("past", failure)}
					</div>
				)}
			</nav>
			{dialogs}
		</>
	);
}

/** Rows that go on for as long as the person asks: near the end of them, or with the button there. */
function PagedList({
	view,
	list,
	query,
	children,
}: {
	view: "found" | "past";
	list: OpenList | undefined;
	query: string;
	children: ReactNode;
}) {
	const box = useRef<HTMLDivElement>(null);
	const [wanted, want] = useState(PAGE);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another search starts at its top
	useLayoutEffect(() => {
		want(PAGE);
		box.current?.scrollTo(0, 0);
	}, [query]);
	const shown = list?.rows.length ?? 0;
	const reading = !!list?.more && shown < wanted;
	// One page of the host can hold nothing for this list, so it reads on until there are rows to show.
	useEffect(() => {
		if (reading && list?.still) list.advance();
	});
	const last = useRef(6);
	if (list) last.current = shown;
	const more = () => {
		if (list?.more && !reading) want(shown + PAGE);
	};
	return (
		<div
			ref={box}
			className="work-scroll"
			data-view={view}
			aria-busy={!list || reading}
			onScroll={({ currentTarget: at }) => {
				if (at.scrollHeight - at.scrollTop - at.clientHeight < NEAR_END) more();
			}}
		>
			{list && query && (
				<p role="status">
					{list.more
						? t("{count} or more results", { count: shown })
						: shown
							? plural(shown, "{count} result", "{count} results")
							: t("No matching tasks.")}
				</p>
			)}
			{children}
			{list && !query && !shown && !list.more && (
				<p role="status">{t("Nothing here yet.")}</p>
			)}
			{!list && places(last.current)}
			{list?.more && (
				<button
					type="button"
					className="secondary column-more"
					disabled={reading}
					onClick={more}
				>
					{t("Show more")}
				</button>
			)}
		</div>
	);
}
const noop = () => () => {};
