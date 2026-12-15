import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readlinkSync } from "node:fs";

/** A PID is local to a boot and, on Linux, to its PID namespace. Neither can
 * change for a running process. Never substitute a host name or a timestamp. */
function processScope(): string | undefined {
	try {
		let boot: string;
		let namespace = "";
		if (process.platform === "darwin") {
			boot = execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], {
				encoding: "utf8",
				timeout: 1000,
				stdio: ["ignore", "pipe", "ignore"],
			}).trim();
		} else if (process.platform === "linux") {
			boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
			namespace = readlinkSync("/proc/self/ns/pid");
			if (!/^pid:\[\d+\]$/.test(namespace)) return;
		} else return;
		if (
			!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(boot) ||
			/^0+$/.test(boot.replaceAll("-", ""))
		)
			return;
		return createHash("sha256")
			.update([process.platform, boot, namespace].join(":"))
			.digest("hex");
	} catch {
		return;
	}
}

let local: string | null | undefined;
export function runnerScope() {
	if (local === undefined) local = processScope() ?? null;
	return local;
}

/** Signal zero delivers nothing. A suspended process or a reused PID still exists.
 * In particular, access denied is not evidence of absence. */
export function exited(scope: string, pid: number) {
	if (
		!scope ||
		scope !== runnerScope() ||
		!Number.isInteger(pid) ||
		pid <= 1 ||
		pid > 0x7fffffff ||
		pid === process.pid
	)
		return false;
	try {
		process.kill(pid, 0);
		return false;
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "ESRCH";
	}
}
