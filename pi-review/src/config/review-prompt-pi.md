## Output format

When the review is complete, call the `finish-review` tool with the findings. This is the only way to submit results. Do not output raw JSON.

- The `finish-review` tool accepts `findings`, `overall_explanation`, and `overall_confidence_score`.
- Each finding must include `title`, `body`, `confidence_score`, and `code_location` with `absolute_file_path` and `line_range`. `priority` is optional.
- If there are no qualifying findings, call `finish-review` with an empty `findings` array.
- Do not generate a PR fix.

## Tool usage

- Use `reviewer-git` for all git operations, including diffs, status, show, and log. Do not request `bash`.
- Use `read`, `grep`, `find`, and `ls` to explore the codebase around changes.
