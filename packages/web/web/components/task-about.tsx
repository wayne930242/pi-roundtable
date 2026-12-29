import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { useBoard } from "../lib/board-state.ts";
import { translate as t } from "../lib/messages.ts";
import { type PageState, unsent } from "../lib/page-state.ts";
import { tabKey } from "../lib/page-tab.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { HandoffEditor } from "./handoff-editor.tsx";
import { StandingOverview } from "./standing-overview.tsx";
import { StandingProposal } from "./standing-proposal.tsx";
import { ConversationList } from "./task-chats.tsx";
import { TaskNotes } from "./task-notes.tsx";
import { StandingBoard } from "./todo-board.tsx";
import { WorkOrigin } from "./work-origin.tsx";

function Part({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="about-part">
			<h3>{title}</h3>
			<p>{children}</p>
		</section>
	);
}

/** What a task is about and where it came from: everything its page tells beside the conversation. */
export function TaskAbout({
	board,
	state,
	handoff,
	setHandoff,
}: {
	board: ReturnType<typeof useBoard>;
	state: PageState;
	/** The handoff that was never sent is open, over everything else the overview tells. */
	handoff: boolean;
	setHandoff(open: boolean): void;
}) {
	const { data, standing, memory, action } = board;
	const { summary, view, chat } = state;
	const { task } = view;
	const todos = useHandoff()?.todos;
	const box = useRef<HTMLDivElement>(null);
	const place = tabKey("about", summary.id);
	const positions = memory?.board.position;
	useLayoutEffect(() => {
		const at = box.current;
		if (!positions || !at) return;
		at.scrollTop = positions.get(place) ?? 0;
		return () => {
			positions.set(place, at.scrollTop);
		};
	}, [positions, place]);
	const shared = data.task && {
		task: data.task,
		grant: data.grant,
		cause: data.cause,
		action,
		supportsStanding: !!data.book?.standing,
	};
	const chats = (["current", "previous"] as const).map((kind) => (
		<ConversationList
			key={kind}
			chats={view[kind]}
			selected={chat}
			previous={kind === "previous"}
			onAction={action}
		/>
	));
	const notes = <TaskNotes task={summary.id} made={summary.createdAt} />;
	const events = !!task.events?.length && (
		<section className="about-part">
			<h3>{t("Task history")}</h3>
			<ol className="about-events">
				{task.events.map((event) => (
					<li key={event.version}>
						<small>
							{event.at} · {event.by}
						</small>
						<div>{event.text}</div>
					</li>
				))}
			</ol>
		</section>
	);
	if (handoff && shared && task.status === "open" && unsent(summary))
		return (
			<HandoffEditor original={shared.task} onClose={() => setHandoff(false)} />
		);
	if (shared && data.standingOverview)
		return (
			<StandingOverview
				{...shared}
				campaigns={!!data.book?.campaigns}
				failed={data.failed}
				retry={data.refresh}
				onMenu={() => undefined}
			>
				{notes}
				{chats}
				{events}
			</StandingOverview>
		);
	const told = task.description || task.handoff || task.progress;
	return (
		<div ref={box} className="task-content">
			{notes}
			{task.source && <WorkOrigin source={task.source} />}
			{standing && !state.checked && (
				<StandingProposal model={standing} closed />
			)}
			{task.description && (
				<Part title={t("Description")}>{task.description}</Part>
			)}
			{task.handoff && <Part title={t("Handoff summary")}>{task.handoff}</Part>}
			{task.progress && <Part title={t("Progress")}>{task.progress}</Part>}
			{!told && (
				<p className="about-none">{t("Nothing more is written down yet.")}</p>
			)}
			{shared && todos && !data.failed && <StandingBoard {...shared} />}
			{chats}
			{events}
		</div>
	);
}
