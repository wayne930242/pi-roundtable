---
type: Fixed
packages: [core]
---
Searching for `process.env` with `rg` or `grep`, or excluding `*.env` from a search, no longer prompts for approval just because the pattern looks like a secret file.
Reading a protected file, even as a source of search patterns with `-f`, still requires approval.
