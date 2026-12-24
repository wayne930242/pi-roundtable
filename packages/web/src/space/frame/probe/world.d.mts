import type { Arrival, ProbeCase } from "./job.ts";

export declare function buildWorld(plan: {
	cases: readonly ProbeCase[];
	assets: { "page.html": string; "page.js": string };
	pagePort: number;
	outsidePort: number;
}): Promise<{ requests: string[]; arrived: Arrival[] }>;
export declare function lookupsIn(file: string, pattern: RegExp): string[];
