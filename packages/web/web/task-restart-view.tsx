import { renderToStaticMarkup } from "react-dom/server";
import type {
	TaskHistoryView,
	TaskStatusView,
	TasksView,
} from "../src/api-types.ts";
import { taskMessage, workspaceTasks } from "./lib/task-board-model.ts";
import { selectTask } from "./lib/task-view.ts";
import { TaskWorkspace } from "./pages/task-workspace.tsx";

/** The original link after a reload: history loaded and no local send in flight. */
export function renderTask(
	book: TasksView,
	{ cards }: TaskStatusView,
	{ session, messages }: TaskHistoryView,
) {
	const selection = selectTask(book.tasks, session.conversationId);
	const history = {
		...session,
		messages: messages.map((message) => taskMessage(session, message)),
	};
	return renderToStaticMarkup(
		<TaskWorkspace
			viewer="manager"
			mainLabel="Tasks"
			tasks={workspaceTasks(book, cards, undefined, "UTC", new Set(), history)}
			selection={selection}
			history={history}
			onFirst={async () => false}
			onSend={() => false}
			onAction={() => undefined}
		/>,
	);
}
