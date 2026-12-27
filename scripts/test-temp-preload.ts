import { ownTempDir } from "./test-temp.ts";

// For a package whose tests need no PostgreSQL; the others get the same from test-preload.ts.
ownTempDir();
