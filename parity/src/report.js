export function renderMarkdown(report) {
  const lines = [
    "# Legacy PHP import report",
    "",
    `- Run: \`${report.runId}\``,
    `- Mode: \`${report.mode}\``,
    `- Status: **${report.status}**`,
    `- Importer ${report.importer.version} (SHA-256 ${report.importer.sha256})`,
    `- Last completed stage · ${report.lastCompletedStage ?? "—"}`,
    `- Active stage · ${report.activeStage ?? "—"}`,
    `- Started: ${report.startedAt}`,
    `- Completed: ${report.completedAt}`,
    `- Source SHA-256: \`${report.plan.source.checksumSha256}\``,
    `- Uploads SHA-256: \`${report.plan.uploads.checksumSha256}\``,
    "",
    "## Source inventory",
    "",
    "| Table | Rows | SHA-256 |",
    "|---|---:|---|",
    ...Object.entries(report.plan.tables).map(([table, data]) => `| ${table} | ${data.rows} | \`${data.checksumSha256}\` |`),
    "",
    "## Validation",
    "",
    `- Relational orphans: ${report.plan.totals.relationalOrphans}`,
    `- Unresolved relational orphans skipped: ${report.plan.totals.unresolvedRelationalOrphans}`,
    `- Upload orphans: ${report.plan.totals.uploadOrphans}`,
    `- Duplicate primary keys: ${report.plan.totals.duplicateIds}`,
    `- External blockers: ${report.plan.blockers.length}`,
    "",
    "### Expected valid target rows",
    "",
    "```json",
    JSON.stringify(report.plan.expectedImportCounts, null, 2),
    "```",
  ];
  if (report.stages) {
    lines.push("", "## Import stages", "", "```json", JSON.stringify(report.stages, null, 2), "```");
  }
  if (report.reconciliation) {
    lines.push("", "## Target reconciliation", "", "```json", JSON.stringify(report.reconciliation, null, 2), "```");
  }
  if (report.plan.blockers.length) {
    lines.push("", "## Blockers", "");
    for (const blocker of report.plan.blockers) lines.push(`- \`${blocker.code}\`: ${blocker.message ?? "See JSON report."}`);
  }
  if (report.plan.relationalOrphans.length) {
    lines.push("", "## Relational orphans", "", "```json", JSON.stringify(report.plan.relationalOrphans, null, 2), "```");
  }
  if (report.plan.uploadOrphans.length) {
    lines.push("", "## Upload orphans", "", "```json", JSON.stringify(report.plan.uploadOrphans, null, 2), "```");
  }
  lines.push("", "## Replay and recovery", "",
    "The source checksum and per-row stable mappings make this run replay-safe. Unchanged rows are skipped; changed rows update their mapped targets. Cross-service failures are recovered by correcting the source/configuration and replaying the same run (forward-fix).",
    "");
  return lines.join("\n");
}
