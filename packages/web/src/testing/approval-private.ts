import { AGENTS, CONVERSATIONS, type RoundtablePlugin } from "pi-roundtable";
import { DISCORD, type InteractionModule } from "pi-roundtable/discord";
import { ADA_DISCORD as owner } from "./app-host.ts";
import { need, toolName } from "./managed-web.ts";

export const dm = "discord:100000000000000002";
interface Edit {
	components: { components: { custom_id?: string }[] }[];
}

/** Leave the registered Discord source, scheduler, reply editor and native
 * handlers intact. No gateway connection or external message transport. */
export function privateSchedule() {
	const state = { linked: true, posts: 0 };
	const edits: Edit[] = [];
	let modules: readonly InteractionModule[] = [];
	const discord = (plugin: RoundtablePlugin): RoundtablePlugin => ({
		...plugin,
		async setup(input) {
			const parts = await plugin.setup(input);
			const surface = need(parts.surfaces?.[0]);
			Object.assign(surface, {
				start: async () => {},
				stop: async () => {},
				setCommands(composed: { modules: InteractionModule[] }) {
					modules = composed.modules;
				},
				ownerChannel: async () => dm,
				directChannel: async () => dm,
				channelInfo: async (id: string) =>
					`discord:${id}` === dm ? { kind: "dm", name: "" } : undefined,
			});
			const transport = surface as unknown as {
				client(): { channels: object };
			};
			Object.assign(transport.client().channels, {
				fetch: async () => ({
					isSendable: () => true,
					send: async () => {
						state.posts++;
						return {
							id: "1",
							edit: async (edit: Edit) => {
								edits.push(JSON.parse(JSON.stringify(edit)));
							},
						};
					},
				}),
			});
			return parts;
		},
	});
	const claim: RoundtablePlugin = {
		name: "private-schedule-fixture",
		requires: [DISCORD, AGENTS, CONVERSATIONS],
		setup({ services, surfaces }) {
			const port = services.get(DISCORD);
			const schedules = need(port.ownerSchedules)({
				principalId: owner,
				webSurface: "app",
				tools: [toolName],
				active: (channel) => channel === dm && state.linked,
			});
			const registry = services.get(CONVERSATIONS);
			const { runtime } = services.get(AGENTS);
			return {
				services: [
					{
						name: schedules.name,
						async start() {
							await registry.register({
								key: dm,
								kind: "owner",
								visibility: "private",
								principalId: owner,
							});
							await schedules.start();
						},
						stop: () => schedules.stop(),
					},
				],
				channels: [
					{
						name: "private-schedule",
						priority: 100,
						owns: (key) => key === dm,
						admit: () => undefined,
						startFresh: async () => "",
						backgroundRefusal: (turn) =>
							schedules.accepts(turn) ? undefined : "not a verified firing",
						background: async () => ({
							status: "skipped",
							reason: "no binding",
						}),
						async backgroundWithApproval(turn) {
							const origin = await schedules.begin(turn);
							const result = await runtime.runTurn({
								channel: dm,
								speaker: turn.speaker,
								conversation: { visibility: "private", principalId: owner },
								text: turn.text,
								selection: { id: "deliver", tools: [toolName], groups: [] },
								approvalOrigin: origin,
							});
							if (!result.ok) throw new Error("private fixture turn failed");
							await origin.commit();
							await need(surfaces.of(dm)).sendReply(dm, {
								chunks: ["Waiting."],
								scheduledApprovals: schedules.reply(origin),
							});
							return { status: "ran" };
						},
					},
				],
			};
		},
	};
	const press = async () => {
		const customId = need(
			edits
				.at(-1)
				?.components.flatMap((r) => r.components)
				.find((b) => b.custom_id?.endsWith(":approve"))?.custom_id,
		);
		const interaction = {
			isButton: () => true,
			customId,
			channelId: dm.slice(8),
			guildId: null,
			message: { id: "1" },
			user: { id: owner },
			deferUpdate: async () => {},
		} as unknown as Parameters<InteractionModule["handle"]>[0];
		for (const mod of modules) if (await mod.handle(interaction)) return;
		throw new Error("missing registered Discord handler");
	};
	return { state, press, extras: { discord, plugins: [claim] } };
}
