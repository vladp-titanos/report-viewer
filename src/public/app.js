const searchInput = document.querySelector('#report-search');
const yearFilter = document.querySelector('#filter-year');
const quarterFilter = document.querySelector('#filter-quarter');
const envFilter = document.querySelector('#filter-env');
const actionFilter = document.querySelector('#filter-action');
const reportRows = [...document.querySelectorAll('[data-report-row]')];
const noFilterResults = document.querySelector('#no-filter-results');
const reindexButton = document.querySelector('#reindex-button');
const statusMessage = document.querySelector('#status-message');

function uniqueSorted(values) {
  return [...new Set(values)].sort((left, right) =>
    left.localeCompare(right, undefined, {
      numeric: true,
      sensitivity: 'base',
    }),
  );
}

function populateSelect(select, values, allLabel) {
  if (!select) return;
  select.replaceChildren();

  const allOption = document.createElement('option');
  allOption.value = '';
  allOption.textContent = allLabel;
  select.appendChild(allOption);

  for (const value of values) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    select.appendChild(option);
  }
}

function populateFilters() {
  populateSelect(
    yearFilter,
    uniqueSorted(reportRows.map((row) => row.dataset.year)),
    'All years',
  );
  populateSelect(
    quarterFilter,
    uniqueSorted(reportRows.map((row) => row.dataset.quarter)),
    'All quarters',
  );
  populateSelect(
    envFilter,
    uniqueSorted(reportRows.map((row) => row.dataset.env)),
    'All environments',
  );
  populateSelect(actionFilter, ['view', 'drive'], 'All actions');

  const actionLabels = {
    view: 'View report',
    drive: 'Open in Drive',
  };
  for (const option of actionFilter.options) {
    if (actionLabels[option.value]) {
      option.textContent = actionLabels[option.value];
    }
  }
}

function applyFilters() {
  const query = searchInput?.value.trim().toLowerCase() || '';
  const year = yearFilter?.value || '';
  const quarter = quarterFilter?.value || '';
  const env = envFilter?.value || '';
  const action = actionFilter?.value || '';
  let visibleCount = 0;

  for (const row of reportRows) {
    const matchesSearch = !query || row.dataset.search.includes(query);
    const matchesYear = !year || row.dataset.year === year;
    const matchesQuarter = !quarter || row.dataset.quarter === quarter;
    const matchesEnv = !env || row.dataset.env === env;
    const matchesAction = !action || row.dataset.action === action;
    const visible =
      matchesSearch &&
      matchesYear &&
      matchesQuarter &&
      matchesEnv &&
      matchesAction;

    row.hidden = !visible;
    if (visible) visibleCount += 1;
  }

  if (noFilterResults) {
    noFilterResults.hidden = visibleCount !== 0;
  }
}

populateFilters();
applyFilters();

searchInput?.addEventListener('input', applyFilters);
yearFilter?.addEventListener('change', applyFilters);
quarterFilter?.addEventListener('change', applyFilters);
envFilter?.addEventListener('change', applyFilters);
actionFilter?.addEventListener('change', applyFilters);

function formatReindexStatus(status) {
  if (!status.active) {
    return 'Walking Drive folders — large trees can take a few minutes…';
  }

  const parts = [
    `${status.scanned} folder${status.scanned === 1 ? '' : 's'} scanned`,
    `${status.found} report${status.found === 1 ? '' : 's'} found`,
  ];
  if (status.viewable > 0) {
    parts.push(`${status.viewable} viewable`);
  }
  if (status.currentPath) {
    parts.push(status.currentPath);
  }
  return `Indexing… ${parts.join(' · ')}`;
}

async function pollReindexStatus() {
  try {
    const response = await fetch('/api/reindex/status');
    if (!response.ok) return;
    const status = await response.json();
    statusMessage.textContent = formatReindexStatus(status);
  } catch {
    // Ignore transient poll errors while the long reindex request runs.
  }
}

reindexButton?.addEventListener('click', async () => {
  reindexButton.disabled = true;
  reindexButton.textContent = 'Indexing…';
  statusMessage.textContent =
    'Walking Drive folders — large trees can take a few minutes…';
  statusMessage.classList.remove('status-error');

  const pollId = window.setInterval(pollReindexStatus, 2000);
  await pollReindexStatus();

  try {
    const response = await fetch('/api/reindex', { method: 'POST' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error || `Reindex failed (${response.status})`);
    }
    statusMessage.textContent =
      `Indexed ${result.reportCount} report${result.reportCount === 1 ? '' : 's'}. Reloading…`;
    window.location.reload();
  } catch (error) {
    statusMessage.textContent = error.message;
    statusMessage.classList.add('status-error');
    reindexButton.disabled = false;
    reindexButton.textContent = 'Reindex Drive';
  } finally {
    window.clearInterval(pollId);
  }
});
