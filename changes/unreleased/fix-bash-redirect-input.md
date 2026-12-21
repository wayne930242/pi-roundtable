---
type: Fixed
packages: [core]
---
Opening a protected file for reading and writing with Bash’s `<>` now requires the same approval as reading it with `<`.
The shell still checks the write, and output alone (`>` or `>>`) does not count as a read.
