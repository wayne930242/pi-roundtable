/** `frame/probe/cdp.mjs`: Chromium through its debugging protocol, for whatever drives the sealed one. */
declare module "*/cdp.mjs" {
	export interface Browser {
		send(
			method: string,
			params?: object,
			sessionId?: string,
		): Promise<Record<string, unknown>>;
		close(): Promise<void>;
	}
	export function launch(options: {
		profile: string;
		args?: string[];
		listen(
			method: string,
			params: Record<string, unknown>,
			sessionId: string | undefined,
		): void;
	}): Promise<Browser>;
	export function openPage(
		browser: Browser,
		url: string,
		attached: Set<string>,
	): Promise<{
		sessionId: string;
		targetId: string;
		close(): Promise<unknown>;
	}>;
	export function watch(browser: Browser, sessionId: string): Promise<void>;
}
