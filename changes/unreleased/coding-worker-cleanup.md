---
type: Fixed
packages: [coding]
---
Coding workers keep uncommitted changes even when they made no commits or Git hides untracked files.
The report names the retained branch and worktree and explains why cleanup stopped.
Pass the original `WorkerTree` from `addWorktree` to `integrate` or `removeWorktree`, not a copy.
Cleanup refuses to delete a moved branch. Check `Integration.cleanup` for cleanup failures even when the merge succeeded.
