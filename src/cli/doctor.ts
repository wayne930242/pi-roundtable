import { checkAgentTools } from "./checks/agent-tools.ts";
import { type BunFacts, checkBun } from "./checks/bun.ts";
import { checkCharacters } from "./checks/characters.ts";
import { checkConfiguration, checkPlugins } from "./checks/configuration.ts";
import { checkDatabase, type DatabasePort } from "./checks/database.ts";
import {
	checkChannel,
	checkGuild,
	checkIntents,
	checkToken,
	Discord,
} from "./checks/discord.ts";
import { checkEnvironment } from "./checks/environment.ts";
import { checkAccess, checkPrincipals } from "./checks/identity.ts";
import { checkImageProvider } from "./checks/images.ts";
import { checkModelLogin } from "./checks/model.ts";
import { checkPreset } from "./checks/preset.ts";
import { checkPublicUrl } from "./checks/public-url.ts";
import { checkRunner, type RunnerProbe } from "./checks/runner.ts";
import type { Http } from "./http.ts";
import { type Ports, Project } from "./project.ts";
import {
	type Check,
	failed,
	type Outcome,
	type Result,
	runChecks,
	skipped,
} from "./report.ts";

export interface DoctorInputs {
	cwd: string;
	env: Record<string, string | undefined>;
	bun: BunFacts;
	ports: Ports;
	database: DatabasePort;
	http: Http;
	/** Also ask the public address to answer, which is only true while the bot runs. */
	reachable: boolean;
	/** Looks for the configured runner; default the docker CLI or the socket. */
	runner?: RunnerProbe;
}

export interface DoctorReport {
	ok: boolean;
	outcomes: Outcome[];
}

/** Every check, in the order they are shown; `offline` ones need no network and are the ones `start` runs. */
export function buildChecks(
	inputs: DoctorInputs,
	project = new Project(inputs.cwd, inputs.ports),
): Check[] {
	const { cwd, env, bun, ports, database, http, reachable, runner } = inputs;
	const discord = new Discord(project, http);
	// A project without Discord asks Discord nothing.
	const ifDiscord = (run: () => Promise<Result>) => async (): Promise<Result> =>
		(await project.leavesOut("discord"))
			? skipped("no Discord is configured")
			: run();
	return [
		{ name: "Bun", offline: true, run: async () => checkBun(bun) },
		{
			name: "environment",
			offline: true,
			run: async () => checkEnvironment(cwd, env),
		},
		{
			name: "configuration",
			offline: true,
			run: () => checkConfiguration(project),
		},
		{ name: "plugins", offline: true, run: () => checkPlugins(project) },
		{ name: "access", offline: true, run: () => checkAccess(project) },
		{ name: "preset", offline: true, run: () => checkPreset(project) },
		{
			name: "agent tools",
			offline: true,
			run: () => checkAgentTools(project),
		},
		{
			name: "image provider",
			offline: true,
			run: () => checkImageProvider(project),
		},
		{ name: "characters", offline: true, run: () => checkCharacters() },
		{ name: "runner", offline: false, run: () => checkRunner(project, runner) },
		{
			name: "PostgreSQL",
			offline: false,
			run: () => checkDatabase(project, database),
		},
		{
			name: "principals",
			offline: false,
			run: () => checkPrincipals(project, database),
		},
		{
			name: "Discord token",
			offline: false,
			run: ifDiscord(() => checkToken(discord)),
		},
		{
			name: "Discord guild",
			offline: false,
			run: ifDiscord(() => checkGuild(project, discord)),
		},
		{
			name: "Discord intents",
			offline: false,
			run: ifDiscord(() => checkIntents(discord)),
		},
		{
			name: "Discord channel",
			offline: false,
			run: ifDiscord(() => checkChannel(project, discord)),
		},
		{
			name: "model login",
			offline: true,
			run: () => checkModelLogin(project, ports),
		},
		{
			name: "public URL",
			offline: true,
			run: () => checkPublicUrl(project, http, reachable),
		},
	];
}

/** Runs every check and reports each; it changes nothing it looked at. */
export async function doctor(inputs: DoctorInputs): Promise<DoctorReport> {
	const outcomes = await runChecks(buildChecks(inputs));
	return { ok: failed(outcomes).length === 0, outcomes };
}
