const LOG_EVERY_FOLDERS = 25;
const LOG_EVERY_MS = 5000;

let state = {
  active: false,
  scanned: 0,
  found: 0,
  viewable: 0,
  currentPath: '',
  startedAt: null,
};

let lastLoggedAt = 0;
let lastLoggedScanned = 0;

function begin() {
  state = {
    active: true,
    scanned: 0,
    found: 0,
    viewable: 0,
    currentPath: '',
    startedAt: new Date().toISOString(),
  };
  lastLoggedAt = Date.now();
  lastLoggedScanned = 0;
  console.log('[reindex] started');
}

function complete(summary) {
  state.active = false;
  state.scanned = summary.scanned;
  state.found = summary.found;
  state.viewable = summary.viewable;
  console.log(
    `[reindex] finished: ${summary.scanned} folder(s) scanned, ` +
      `${summary.found} report(s) found (${summary.viewable} viewable)`,
  );
}

function abort() {
  state.active = false;
  console.log('[reindex] failed');
}

function getStatus() {
  return { ...state };
}

function formatPath(parts) {
  return parts.filter(Boolean).join('/');
}

function maybeLogProgress() {
  const now = Date.now();
  if (
    state.scanned - lastLoggedScanned < LOG_EVERY_FOLDERS &&
    now - lastLoggedAt < LOG_EVERY_MS
  ) {
    return;
  }

  console.log(
    `[reindex] progress: ${state.scanned} folder(s) scanned, ` +
      `${state.found} report(s) found (${state.viewable} viewable) ` +
      `— ${state.currentPath || '…'}`,
  );
  lastLoggedAt = now;
  lastLoggedScanned = state.scanned;
}

function noteScan(folderPath) {
  state.scanned += 1;
  state.currentPath = folderPath;
  maybeLogProgress();
}

function noteFound(report) {
  state.found += 1;
  if (report.hasIndexHtml) state.viewable += 1;
  console.log(
    `[reindex] + report: ${formatPath([
      report.year,
      report.quarter,
      report.reportPath,
    ])}${report.hasIndexHtml ? '' : ' (no index.html)'}`,
  );
}

function logPhase(message) {
  console.log(`[reindex] ${message}`);
}

module.exports = {
  abort,
  begin,
  complete,
  getStatus,
  logPhase,
  noteFound,
  noteScan,
};
