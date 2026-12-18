import { agentRoomKey } from "pi-roundtable";
import { Client, ofType } from "../testing/e-host.ts";
import { actions, type bootHandoff } from "../testing/work-handoff-host.ts";

type App = Awaited<ReturnType<typeof bootHandoff>>;
export async function coordinator(app: App) {
	const tab = await Client.open(app, "owner");
	if (!tab) throw new Error("socket refused");
	try {
		await tab.take(ofType("ready"));
		tab.send({
			type: "send",
			id: crypto.randomUUID(),
			room: agentRoomKey(app.surface, "guide"),
			text: "Review standing requests",
		});
		await tab.take(
			(frame) => frame.type === "message" && frame.message.text === "done",
		);
		const turn = app.turns.at(-1);
		if (!turn?.byMessage) throw new Error("missing direct turn");
		const tool = (await actions(app.host, turn, "tool:task_")).get(
			"task_standing_review",
		);
		if (!tool) throw new Error("missing review tool");
		return tool;
	} finally {
		tab.close();
	}
}
