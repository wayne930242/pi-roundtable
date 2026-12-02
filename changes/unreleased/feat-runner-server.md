---
type: Added
packages: [core]
---
A runner container for multi-user conversations' shell tools: `runner/Dockerfile` builds an image with no credential and no network, preinstalling bash, sh, git, jq, coreutils, Bun and Python 3 with numpy, pandas, openpyxl, matplotlib (with CJK fonts), python-docx and Pillow. Its server (`src/runner-server/`, protocol `src/core/runner/protocol.ts`) gives each conversation its own uid and a private workspace, runs every command with only `PATH`, `HOME`, `TMPDIR`, `LANG` and `TERM` set, stops it at its time and output limits, kills whatever it left running when the call returns, and removes idle workspaces on request. It is reached over a unix socket guarded by a per-boot token, or through `docker exec` with `roundtable-runner serve --stdio`. The package ships the Dockerfile, not an image; hosts are wired to it in a later change.
