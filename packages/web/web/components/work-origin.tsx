import type { TaskWorkSource } from "../../src/api-types.ts";
import { translate as t } from "../lib/messages.ts";
import { hrefFor } from "../lib/router.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { segmentKey } from "../lib/work-segment.ts";
import { Icon } from "./icons.tsx";

export function WorkOrigin({ source }: { source: TaskWorkSource }) {
	const board = useWorkVisit()?.memory.board;
	if (!board) return null;
	return (
		<a
			className="work-origin"
			href={hrefFor(
				"tasks",
				source.kind === "task" ? source.conversationId : segmentKey(source),
			)}
			onClick={() => {
				if (source.kind === "task")
					board.bindings.set(source.conversationId, source.taskId);
			}}
		>
			<Icon name="back" size={16} />
			{t("Open the original conversation")}
		</a>
	);
}
