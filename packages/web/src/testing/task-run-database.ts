import { test } from "bun:test";
import assert from "node:assert/strict";
import {
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { SQL } from "bun";
import {
	requireDatabase,
	usePostgresForTests as startPostgresForTests,
} from "pi-roundtable/testing";

// The normal preload adopts a configured URL and changes the process-wide test database.
// Run it in a clean test process instead. Its afterAll owns shutdown, even on a failed case.
export async function holdDatabase() {
	assert(!Object.hasOwn(process.env, "ROUNDTABLE_TEST_DATABASE_URL"));
	await startPostgresForTests({ require: true });
	test("hold the task hosts' private PostgreSQL until disconnect", async () => {
		assert(process.send && process.connected);
		const done = Promise.withResolvers<void>();
		process.once("disconnect", done.resolve);
		process.send(requireDatabase());
		await done.promise;
	}, 35_000);
}

interface Server {
	database: string;
	pid: number;
}

async function verifyServer(root: string, database: string): Promise<Server> {
	assert.match(database, /^postgres:\/\/postgres@127\.0\.0\.1:\d+\/postgres$/);
	const { port } = new URL(database);
	assert(Number(port) > 1024 && port !== "5432");
	const dir = readdirSync(root).find((name) =>
		/^roundtable-test-pg-[\w-]+$/.test(name),
	);
	assert(dir);
	const data = join(root, dir, "data");
	const lines = readFileSync(join(data, "postmaster.pid"), "utf8").split("\n");
	const pid = Number(lines[0]);
	assert(Number.isSafeInteger(pid) && pid > 1);
	assert.equal(lines[3], port);
	const sql = new SQL(database, { max: 1 });
	try {
		const [row] = await sql`SELECT current_setting('data_directory') AS dir`;
		assert.equal(realpathSync(row.dir), realpathSync(data));
		return { database, pid };
	} finally {
		await sql.close();
	}
}

export async function withTaskDatabase(
	root: string,
	inspect: (server: Server) => Promise<void>,
) {
	const file = join(root, "private.test.ts");
	writeFileSync(
		file,
		`import { holdDatabase } from ${JSON.stringify(import.meta.path)};\nawait holdDatabase();\n`,
	);
	const ready = Promise.withResolvers<string>();
	const owner = Bun.spawn([process.execPath, "test", "--no-env-file", file], {
		cwd: root,
		env: {
			TMPDIR: root,
			HOME: root,
			LANG: "C",
			PATH: process.env.PATH,
			...(process.env.PG_BIN && { PG_BIN: resolve(process.env.PG_BIN) }),
		},
		stdout: "ignore",
		stderr: "pipe",
		ipc: (database: string) => ready.resolve(database),
	});
	const errors = new Response(owner.stderr).text();
	void owner.exited.then(() =>
		ready.reject(new Error("Private PostgreSQL was not started")),
	);
	try {
		await inspect(await verifyServer(root, await ready.promise));
	} finally {
		if (owner.exitCode === null && !owner.signalCode) owner.disconnect();
		assert.equal(await owner.exited, 0, await errors);
	}
}
