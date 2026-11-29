export function freePort(): number {
	const probe = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () => new Response(),
	});
	const found = probe.port ?? 0;
	probe.stop(true);
	return found;
}
