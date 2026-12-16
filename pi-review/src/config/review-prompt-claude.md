## Output format

Return the structured review output matching the configured JSON schema (`findings`, `overall_explanation`, and `overall_confidence_score`).

- Each finding must include `title`, `body`, `confidence_score`, and `code_location` with `absolute_file_path` and `line_range`. `priority` is optional.
- If there are no qualifying findings, return an empty `findings` array.
- Do not generate a PR fix.

## Tool usage

- Use `Bash` with read-only `git` commands (`git status --short`, `git diff`, `git diff --cached`, `git show`, `git log`, `git branch`, `git merge-base`, `git rev-parse`) for any git operations referenced by the prompt (including references to `reviewer-git` actions).
- Use the enabled Claude tools (`Read`, `Grep`, `Glob`, etc.) to explore the codebase around changes.
