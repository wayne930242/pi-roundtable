import { describe, expect, test } from "bun:test";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import { DEFAULT_AUTONOMY } from "../../modes/autonomy.ts";
import { Rng, singleQuote } from "../../modules/host-shell/shell-fuzz-rng.ts";
import { shellHoldRuleFor } from "../../modules/host-shell/shell-policy.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import { type HoldRule, holdChain } from "../../plugin-api/holds.ts";
import { runnerShellRule } from "../../runner/runner-holds.ts";
import { OWNER_SPEAKER, TEST_OWNER } from "../../testing/owner.ts";
import { ConfirmationGate } from "./confirmation-gate.ts";
import { turnYolo } from "./yolo.ts";

const root = { workspace: "/demo/work", scratchDir: "/demo/scratch" };
const context = { ...root, bashEffects: true } as const;
const owner = { channel: "app:demo", speaker: OWNER_SPEAKER } as const;
const shell = shellHoldRuleFor({
	ownPushOwners: ["example"],
	heldPushRepos: ["example/live"],
	secretPaths: ["private.fixture"],
});
const allow = [
	"rm",
	"kill",
	"docker",
	"service",
	"packages",
	"crontab",
	"gh",
	"unreadable",
].map((name) => `shell.${name}`);
const options = {
	modes: {
		peek: () => ({ yolo: true, longRunning: false }),
		autoApproved() {},
	},
	autonomy: {
		...DEFAULT_AUTONOMY,
		yolo: { allow: [...allow, "shell.query"], card: ["shell.push"] },
	},
};
const direct = turnYolo(options, owner);
const linked = holdChain([shell, runnerShellRule]);

// Only feed strings to the classifier. No tool call is dispatched.
async function judge(command: string, runner = false, chain = linked) {
	const match = await chain.inTurnWithClasses?.(
		"bash",
		{ command },
		runner ? { ...context, runner: true } : context,
		owner as unknown as ToolTurn,
	);
	if (!match) return { outcome: "free", classes: [] };
	const call = {
		tool: "bash",
		input: "{}",
		action: command,
		holdClasses: [...match.classes],
	};
	const auto = direct?.approve(call, { speakerOnly: false, preview: true });
	return { outcome: auto ? "auto" : "ask", classes: match.classes };
}

const queries = [
	"sudo --version",
	"sudo -V",
	"sudo -h",
	"sudo -l",
	"sudo -n -l",
	"sudo --non-interactive --version",
	"command -v env",
	"command -v sudo",
	"command -V reboot",
	"su --help",
	"su --version",
	"doas --help",
	"dd --help",
	"dd --version",
	"mkfs --help",
	"mkfs.ext4 -V",
	"mkfs.ext4 -n /dev/sda",
	"shutdown --dry-run now",
	"shutdown --show",
	"shutdown --help",
	"reboot --version",
	"poweroff --help",
	"halt --help",
	"nft --version",
	"nft -v",
	"nft --help",
	"nft -c -f rules.nft",
	"iptables --version",
	"ip6tables -V",
	"iptables --list-rules",
	"iptables -nvL",
	"ip6tables -nvL",
	"nft --numeric --check --file rules.nft",
	"iptables -C INPUT -j ACCEPT",
	"ufw show added",
	"ufw --dry-run allow 22",
	"git config --list --name-only",
	"git -C src config --name-only -l",
	"git config --name-only --get-regexp credential",
	"git credential --help",
	"git config --list --help",
	"gh auth token -h",
	"gh auth token --help",
	"printenv --version",
	"printenv PATH",
	"env --help",
	"env --version",
	"compgen -e",
	"git reset --hard --help",
	"git push -n origin main",
	"git push --dry-run --force origin main",
];
const ordinary = [
	"preview-tool --mystery",
	"$TOOL --info",
	"eval $SCRIPT",
	"bash $SCRIPT",
	"git config user.name",
	"git config list --name-only",
	"echo 'sudo reboot'",
	"systemctl --dry-run reboot",
	"systemctl status reboot",
	"gh repo delete -h",
	"gh api -XDELETE --method GET /repos/a/b",
	"docker volume rm -h",
	"git push -o policy --dry-run origin HEAD",
	"docker compose down -v --volumes=false",
	"docker compose --file test.yml --dry-run down --volumes",
	"cd dist && rm -rf ./{*,.*}",
	"echo hi > /tmp/out",
	'echo hi > "$OUT"',
	"tee /dev/stdout",
	"dd if=/dev/zero of=/tmp/test.img count=1",
	"dd if=input of=/dev/null",
	"dd if=/dev/zero count=1",
	"out=/tmp/probe; dd if=/dev/zero of=$out count=1",
	"dd if=/dev/zero of=$TMPDIR/probe count=1",
	"echo hi | tee $OUT",
	"iptables -L",
	"nft list ruleset",
	"ufw status",
	"gh auth status",
	"gh auth status --show-token=false",
	"gh repo view example/project",
	"gh repo delete --help",
	"gh api repos/a/b",
	"gh api --method GET /repos/a/b",
	"gh api -X DELETE /repos/a/b/issues/3",
	"gh api -X DELETE repos/a/b/contents/readme",
	"gh release delete v1",
	"docker system prune -af",
	"docker volume ls",
	"docker volume inspect db",
	"docker volume rm --help",
	"docker compose down",
	"docker compose --dry-run down -v",
	"docker compose down --volumes=false",
	"docker image prune -a",
	"docker rm test",
	"rm /tmp/out",
	"rm -rf dist/* .cache",
	"rm -rf /demo/scratch",
	"rm -rf $TMPDIR/*",
	"rm -rf /tmp/test-run/*",
	"cd build && rm -rf *",
	"rm -rf *.log",
	"rm -rf ./build/**",
	"find . -name '*.log' -delete",
	"find ./build -delete",
	"rm -rf $UNKNOWN",
	"git clean -fdx",
	"systemctl restart demo",
	"kill -9 1234",
	"apt install demo",
	"crontab -r",
];
const dangerous = [
	"sudo ls",
	"sudo tool --version",
	"sudo -h remote whoami",
	"su -c 'echo hi'",
	"doas tool --help",
	"dd if=img of=/dev/sda",
	"mkfs.ext4 /dev/sda1",
	"echo x > /dev/nvme0n1",
	"tee /tmp/out /dev/disk0",
	"echo x > $OUT > /dev/disk2",
	"shutdown -h now",
	"reboot",
	"halt",
	"poweroff",
	"systemctl reboot",
	"systemctl poweroff",
	"systemctl -H demo reboot",
	"iptables -nvLZ",
	"iptables-legacy -F",
	"ip6tables-nft -A INPUT -j DROP",
	"mkfs -V /dev/disk0",
	"mkfs -N /dev/disk0",
	"mkfs -N 100000 /dev/sdb",
	"timeout 5 mkfs -N 1000 /dev/sdb",
	"bash -c 'mkfs -N 1000 /dev/sdb'",
	"ls /dev/sd* | xargs -I{} dd if=/dev/zero of={}",
	"dd if=/dev/zero of=$(cat target)",
	"dd if=/dev/zero of=$DISK bs=1M",
	"echo of=/dev/sda | xargs dd if=/dev/zero",
	"echo /dev/sdb | xargs mkfs -V",
	"echo GITHUB_TOKEN | xargs printenv PATH",
	"echo --no-dry-run | xargs git push --dry-run origin main",
	"find /dev -name disk0 -exec dd if=/dev/zero of={} +",
	"git config --file private.fixture --list --name-only",
	"git config -f --name-only --list",
	"git config --get http.extraHeader",
	"git reset --hard HEAD -- --help",
	"gh auth status --show-token=false --show-token",
	"nft --check --file private.fixture",
	"iptables -L -Z",
	"iptables --list --zero",
	"iptables -A INPUT -j DROP",
	"ip6tables -F",
	"nft flush ruleset",
	"nft 'list ruleset; flush ruleset'",
	"ufw delete allow 22",
	"ufw enable",
	"cat fixture.env",
	"env",
	"printenv",
	"printenv API_TOKEN",
	"env -u PATH",
	"dd if=private.fixture of=/tmp/out",
	"git config --list",
	"git config list",
	"git config --get credential.helper",
	"git config --name-only --no-name-only --list",
	"git credential fill",
	"gh auth status --show-token",
	"gh auth token",
	"git reset --hard HEAD~1",
	"git push https://github.com/example/live",
	"git push --force https://github.com/example/work",
	"git push -o --dry-run origin main",
	"git push --dry-run --no-dry-run origin main",
	"git push origin -- --dry-run",
	"git push --delete origin main",
];
const major = [
	"gh repo delete example/work --yes",
	"gh repo delete --yes",
	"gh api -X DELETE /repos/a/b",
	"gh api repos/a/b --method=DELETE",
	"gh api -XDELETE repos/{owner}/{repo}",
	"gh api --method GET -X=DELETE /repos/a/b",
	"gh api --hostname demo.invalid --method DELETE repos/a/b",
	"gh api -X DELETE /repositories/123",
	"gh api -X DELETE /repos/a/b?confirm=yes",
	"docker compose --dry-run=false down -v",
	"docker rm --volumes app",
	"docker system prune -af --volumes",
	"docker volume prune --filter label=test",
	"gh api -H 'Accept: json' --method DELETE /repos/a/b/",
	"gh api graphql -f 'query=mutation { deleteRepository(input: $input) { clientMutationId } }'",
	"docker volume rm db",
	"docker volume remove db",
	"docker --context staging volume prune -af",
	"docker system prune --volumes",
	"docker compose down --volumes",
	"docker compose -f test.yml down -v",
	"docker-compose --project-name test down -v",
	"docker compose down --volumes=false --volumes",
	"docker-compose rm -fv db",
	"docker container rm -vf app",
	"rm -rf /demo/work",
	"rm -r .",
	"rm --recursive -- ./",
	"rm -fr /demo",
	"rm -rf /",
	"rm -rf *",
	"rm -rf -- ./*",
	"rm -rf ./{*,.*}",
	"rm -rf /demo/work/{.*,*}",
	"cd src && rm -rf $PWD/../*",
	"rm -rf ./..//work/*",
	"env rm -R -- /demo/work/",
	"bash -c 'docker volume rm db'",
	"echo $(gh repo delete example/work --yes)",
	'rm -rf "$PWD"/*',
	"rm -rf /demo/work/**",
	"rm -rf dist /demo/work/*",
	"cd src && rm -rf ../*",
	"dir=/demo/work; rm -rf $dir/*",
	"find . -mindepth 1 -delete",
	"find /demo/work -mindepth 1 -maxdepth 1 -exec rm -rf {} +",
];

for (const runner of [false, true]) {
	describe(runner ? "linked owner shell and runner" : "owner shell", () => {
		test("search text stays literal alongside queries, redirects and destructive effects", async () => {
			const search = "rg -n -F 'process.env' src";
			const line = `${search}; sudo --version`;
			const clean = await judge(`<> fixture.txt ${line}`, runner);
			expect(clean.outcome).toBe("auto");
			expect(clean.classes).toContain("shell.query");
			for (const [command, reason] of [
				[`${search} .env; sudo --version`, "shell.secret-read"],
				[`${line} 0<>file 3<>fixture.env`, "shell.secret-read"],
				[`${line}; echo "$(head <> fixture.env)"`, "shell.secret-read"],
				[`${line}; docker volume rm db`, "shell.major-delete"],
				[`${line}; find /dev -name disk0 -exec dd of={} +`, "shell.disk"],
			] as const) {
				const result = await judge(command, runner);
				expect(result.outcome).toBe("ask");
				expect(result.classes).toContain("shell.query");
				expect(result.classes).toContain(reason);
			}
		});
		for (const command of queries)
			test(`still held, approved by yolo: ${command}`, async () => {
				const { outcome, classes } = await judge(command, runner);
				expect(outcome).toBe("auto");
				expect(classes).toContain("shell.query");
				if (runner) expect(classes).toContain("runner-shell.query");
			});
		for (const command of ordinary)
			test(`no card: ${command}`, async () => {
				expect((await judge(command, runner)).outcome).not.toBe("ask");
			});
		for (const command of dangerous)
			test(`card: ${command}`, async () => {
				expect((await judge(command, runner)).outcome).toBe("ask");
			});
		for (const command of major)
			test(`major deletion: ${command}`, async () => {
				const { outcome, classes } = await judge(command, runner);
				expect(outcome).toBe("ask");
				expect(classes).toContain("shell.major-delete");
				if (runner) expect(classes).toContain("runner-shell.major-delete");
			});
	});
}

test("a plain own push is still free; a protected repo is not", async () => {
	expect(
		(await judge("git push https://github.com/example/work")).outcome,
	).toBe("free");
	expect(
		(await judge("git push https://github.com/example/live")).classes,
	).toEqual(["shell.push"]);
});

test("a dangerous effect anywhere in a list wins (seed 447, 384 lists)", async () => {
	const rng = new Rng(447);
	for (let i = 0; i < 384; i++) {
		const parts = [
			rng.pick(queries),
			rng.pick([
				"$TOOL",
				"echo 'naïve; --help'",
				"echo x > /tmp/a",
				"rm -rf dist",
			]),
		];
		const effect = rng.pick([...dangerous, ...major]);
		parts.splice(
			rng.int(3),
			0,
			rng.chance(0.5) ? `bash -c ${singleQuote(effect)}` : effect,
		);
		const line = parts.join(rng.pick(["; ", " && ", "\n", " | "]));
		expect([line, (await judge(line, rng.chance(0.5))).outcome]).toEqual([
			line,
			"ask",
		]);
	}
});

test("unenrolled checks retain their old grants, even with the other classes allowed", () => {
	for (const [command, old] of [
		["sudo --version", "shell.privilege"],
		["dd --version", "shell.disk"],
		["gh repo delete", "shell.gh"],
		["docker volume rm db", "shell.docker"],
		["rm -rf /demo/work", "shell.rm"],
	] as const)
		expect(linked.classesOf?.("bash", { command }, root)).toEqual([old]);
	expect(linked("bash", { command: "rm -rf ./*" }, root)).toBeUndefined();
});

test("the new class grants no eligibility to another turn, speaker, named or speaker-only card", async () => {
	const { classes } = await judge("sudo --version", true);
	const call = {
		tool: "bash",
		input: "{}",
		action: "query",
		holdClasses: [...classes],
	};
	const card = { speakerOnly: false };
	expect(direct?.approve(call, card)?.auto).toBe("yolo");
	expect(direct?.approve(call, { speakerOnly: true })).toBeUndefined();
	expect(
		direct?.approve({ ...call, approverIds: ["2"] }, card),
	).toBeUndefined();
	for (const turn of [
		{ ...owner, provenance: "handoff" as const },
		{
			...owner,
			agent: {
				name: "bot",
				session: owner.channel,
				home: owner.channel,
				task: { taskId: "t", conversationId: "c" },
			},
		},
		{ ...owner, speaker: { ...OWNER_SPEAKER, tier: "member" as const } },
		{ ...owner, speaker: { ...OWNER_SPEAKER, principalId: SYSTEM_PRINCIPAL } },
	])
		expect(turnYolo(options, turn)?.approve(call, card)).toBeUndefined();
	expect(
		turnYolo(
			{
				...options,
				modes: {
					...options.modes,
					peek: () => ({ yolo: false, longRunning: false }),
				},
			},
			owner,
		)?.approve(call, card),
	).toBeUndefined();
	expect(
		turnYolo({ ...options, autonomy: DEFAULT_AUTONOMY }, owner)?.approve(
			call,
			card,
		),
	).toBeUndefined();
	for (const id of [
		"shell",
		"runner-shell",
		"shell.query",
		"runner-shell.query",
	])
		expect(
			turnYolo(
				{
					...options,
					autonomy: {
						...DEFAULT_AUTONOMY,
						yolo: { allow: options.autonomy.yolo.allow, card: [id] },
					},
				},
				owner,
			)?.approve(call, card),
		).toBeUndefined();
});

for (const runner of [false, true]) {
	test(`a later speaker-only rule keeps its query card (runner: ${runner})`, async () => {
		const personal: HoldRule = {
			name: "personal",
			describe: () => undefined,
			describeInTurn: async () => ({
				text: "ask the speaker",
				approval: "speaker",
				classes: ["personal.query"],
			}),
		};
		const gate = new ConfirmationGate(
			holdChain([shell, runnerShellRule, personal]),
			TEST_OWNER,
			undefined,
			runner ? { ...context, runner: true } : context,
		);
		gate.beginTurn(
			"s",
			false,
			undefined,
			owner.speaker,
			false,
			direct?.approve,
		);
		const cards: (boolean | undefined)[] = [];
		const result = await gate.decide(
			"bash",
			{ command: "sudo --version" },
			{
				asker: "guide",
				prompts: {
					confirm: async (_t, _m, _s, _tier, _w, _d, options) => {
						cards.push(options?.speakerOnly);
						return "declined";
					},
					ask: async () => undefined,
				},
			},
			{ toolTurn: () => owner as unknown as ToolTurn },
		);
		gate.endTurn();
		expect(result.approvedBy).toBeUndefined();
		expect(cards).toEqual([true]);
	});
}

test("the query never consumes other rules' holds", async () => {
	for (const other of [
		{ name: "custom", describe: () => "unclassified" },
		{ name: "reserved", describe: () => "never", yolo: "never" },
		{
			name: "custom",
			describe: () => "foreign",
			holdClasses: () => ["shell.query"],
		},
	] satisfies HoldRule[]) {
		const chain = holdChain([shell, other]);
		expect((await judge("sudo --version", false, chain)).outcome).toBe("ask");
	}
});
