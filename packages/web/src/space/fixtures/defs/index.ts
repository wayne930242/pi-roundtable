import { health, healthHost } from "../../example/health.ts";
import type { CheckOptions, SpaceDef } from "../../types.ts";
import { reading, readingHost } from "./every-part.ts";

/**
 * Definitions as they are stored. Each of them has to pass and to be drawn after an upgrade of
 * json-render; add one here for every shape that once went live, and never change one.
 */
export const defs: Record<string, { def: SpaceDef; host: CheckOptions }> = {
	health: { def: health, host: healthHost },
	reading: { def: reading, host: readingHost },
};
