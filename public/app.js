/* global fetch, Intl, navigator, localStorage */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/* ---------------------------------------------------------------- i18n */

const I18N = { en: {}, ar: {} };

async function loadLocales() {
  const [en, ar] = await Promise.all([
    fetch('/locales/en.json').then((response) => {
      if (!response.ok) throw new Error(`en locale: HTTP ${response.status}`);
      return response.json();
    }),
    fetch('/locales/ar.json').then((response) => {
      if (!response.ok) throw new Error(`ar locale: HTTP ${response.status}`);
      return response.json();
    }),
  ]);
  I18N.en = en;
  I18N.ar = ar;
}

const storage = {
  get(key) {
    try {
      if (window.desktop && window.desktop.preferences && typeof window.desktop.preferences.get === 'function') {
        const value = window.desktop.preferences.get(key);
        if (value !== null && value !== undefined) return value;
      }
    } catch { /* fall through */ }
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key, value) {
    try {
      if (window.desktop && window.desktop.preferences && typeof window.desktop.preferences.set === 'function') {
        window.desktop.preferences.set(key, value);
      }
    } catch { /* ignore */ }
    try { localStorage.setItem(key, value); } catch { /* private mode */ }
  },
};

const S = {
  lang: storage.get('kh-lang') === 'ar' ? 'ar' : 'en',
  view: storage.get('kh-view') === 'config' ? 'config' : 'hosts',
  mode: storage.get('kh-mode') === 'advanced' ? 'advanced' : 'simple',
  data: null,
  keyData: null,
  keyDataAt: 0,
  byId: new Map(),
  search: '',
  filter: 'all',
  sort: storage.get('kh-sort') || 'name',
  selected: new Set(),
  open: new Set(),
  scan: new Map(),
  scanning: false,
  scanDone: 0,
  scanTotal: 0,
  scanAbort: null,
  revealed: new Set(),
  probeTerm: '',
  external: false,
  backups: null,
  backupsTarget: 'known_hosts',
  cards: new Map(),
  lastFocus: null,
  config: null,
  configLoading: false,
  configError: null,
  configSearch: '',
  configOpen: new Set(),
  configExternal: false,
  shuttingDown: false,
  canQuit: false,
  events: null,
  pendingFileCheck: false,
  theme: document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark',
  maximized: false,
  update: { status: 'idle', info: null, dismissed: false },
  updateDownloadBusy: false,
};

const dom = {};

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]));

const fmt = (n) => new Intl.NumberFormat('en-US').format(Number(n) || 0);

function t(key, vars) {
  const dict = I18N[S.lang] || I18N.en;
  let text = dict[key] ?? I18N.en[key] ?? key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, String(value));
  }
  return text;
}

function normalize(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064a')
    .replace(/\u0629/g, '\u0647');
}

/* -------------------------------------------------------------- formatting */

function bytes(n) {
  const value = Number(n) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function fmtDate(ms) {
  if (!ms) return '—';
  const locale = S.lang === 'ar' ? 'ar-QA-u-nu-latn' : 'en-GB';
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
}

function relTime(ms) {
  const diff = ms - Date.now();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(S.lang === 'ar' ? 'ar' : 'en', { numeric: 'auto' });
  if (abs < 60_000) return rtf.format(Math.round(diff / 1000), 'second');
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), 'minute');
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), 'hour');
  return rtf.format(Math.round(diff / 86_400_000), 'day');
}

function shortPath(value) {
  const text = String(value ?? '')
    .replace(/^\/home\/[^/]+/, '~')
    .replace(/^\/Users\/[^/]+/, '~');
  if (text.length <= 38) return text;
  const parts = text.split('/').filter(Boolean);
  return `…/${parts.slice(-2).join('/')}`;
}

function hueFor(value) {
  let hue = 0;
  const text = String(value);
  for (let i = 0; i < text.length; i += 1) hue = (hue * 31 + text.charCodeAt(i)) % 360;
  return hue;
}

const TYPE_LABELS = {
  'ssh-ed25519': 'ED25519',
  'ssh-rsa': 'RSA',
  'ssh-dss': 'DSA',
  'ecdsa-sha2-nistp256': 'ECDSA',
  'ecdsa-sha2-nistp384': 'ECDSA384',
  'ecdsa-sha2-nistp521': 'ECDSA521',
};

function typeLabel(type) {
  const text = String(type || '');
  if (TYPE_LABELS[text]) return TYPE_LABELS[text];
  if (text.includes('cert-v01')) return 'CERT';
  if (text.startsWith('sk-')) return 'SK';
  return text.replace(/^(ssh|ecdsa)-/, '').toUpperCase().slice(0, 10);
}

function typeKey(type) {
  const text = String(type || '');
  if (text.includes('cert-v01')) return 'cert';
  if (text.includes('ed25519')) return 'ed25519';
  if (text.includes('rsa')) return 'rsa';
  if (text.includes('ecdsa')) return 'ecdsa';
  return 'other';
}

/* --------------------------------------------------------------- api layer */

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const error = new Error(data.message || `HTTP ${response.status}`);
    error.status = response.status;
    error.code = data.error;
    error.data = data;
    error.details = data.details || null;
    throw error;
  }
  return data;
}

function handleApiError(error) {
  if (error && error.name === 'AbortError') return;
  let message = t('error.generic');
  if (error.status === 409) message = t('error.stale');
  else if (error.status === 404) message = t('error.missing');
  else if (error.code === 'no-keyscan') message = t('scan.unavailable');
  else if (error.message) message = error.message;
  toast(message, { kind: 'error' });
  if (error.status === 409) {
    if (S.view === 'config') {
      S.configExternal = true;
      renderConfigBanners();
    } else {
      S.external = true;
      renderBanners();
    }
  }
}

/* ----------------------------------------------------------------- updates */

function updateBanner() {
  const { status, info, dismissed } = S.update;
  if (status !== 'available' || dismissed || !info) return null;
  const actions = [];
  if (info.download) actions.push({ label: t('update.download'), action: 'update-download', primary: true });
  actions.push({ label: t('update.viewRelease'), action: 'update-release' });
  actions.push({ label: t('banner.dismiss'), action: 'update-dismiss' });
  return {
    tone: 'info',
    icon: 'i-refresh',
    text: t('update.available', {
      version: `<b>v${esc(info.latestVersion)}</b>`,
      current: `<b>v${esc(info.currentVersion)}</b>`,
    }),
    actions,
  };
}

function renderUpdateUi() {
  if (dom.updateBtn) {
    const checking = S.update.status === 'checking';
    dom.updateBtn.disabled = checking;
    dom.updateBtn.classList.toggle('is-checking', checking);
    dom.updateBtn.setAttribute('aria-busy', String(checking));
  }
  if (dom.updateBadge) {
    const latest = S.update.status === 'available' && S.update.info ? S.update.info.latestVersion : '';
    dom.updateBadge.hidden = !latest;
    dom.updateBadge.textContent = latest ? `v${latest}` : '';
  }
  if (S.data) renderBanners();
  if (S.config) renderConfigBanners();
}

function handleUpdateBannerAction(action) {
  if (action === 'update-download') {
    if (canDownloadUpdate()) {
      openUpdateDownload();
    } else if (S.update.info?.download?.url) {
      const opened = window.open(S.update.info.download.url, '_blank', 'noopener,noreferrer');
      if (!opened) toast(t('update.downloadFailed'), { kind: 'error' });
    }
    return true;
  }
  if (action === 'update-release') {
    openReleasePage();
    return true;
  }
  if (action === 'update-dismiss') {
    S.update.dismissed = true;
    renderUpdateUi();
    return true;
  }
  return false;
}

async function checkForUpdates({ manual = false } = {}) {
  if (S.update.status === 'checking') return;
  const previous = { status: S.update.status, info: S.update.info, dismissed: S.update.dismissed };
  S.update.status = 'checking';
  S.update.dismissed = false;
  renderUpdateUi();
  try {
    const result = await api('/api/update-check');
    S.update.info = {
      currentVersion: result.currentVersion,
      latestVersion: result.latestVersion,
      releaseUrl: result.releaseUrl,
      releaseName: result.releaseName || null,
      publishedAt: result.publishedAt || null,
      download: result.download || null,
    };
    S.update.status = result.updateAvailable ? 'available' : 'current';
    S.update.dismissed = false;
    renderUpdateUi();
    if (manual && !result.updateAvailable) {
      toast(t('update.upToDate', { version: `v${result.currentVersion}` }), { kind: 'success', timeout: 4000 });
    }
  } catch {
    S.update.status = previous.status === 'checking' ? 'idle' : previous.status;
    S.update.info = previous.info;
    S.update.dismissed = previous.dismissed;
    renderUpdateUi();
    if (manual) toast(t('update.failed'), { kind: 'error' });
  }
}

async function openReleasePage() {
  const url = S.update.info && S.update.info.releaseUrl;
  if (!url) return;
  if (window.desktop && typeof window.desktop.openExternal === 'function') {
    try {
      const opened = await window.desktop.openExternal(url);
      if (!opened) throw new Error('denied');
    } catch {
      toast(t('update.openFailed'), { kind: 'error' });
    }
    return;
  }
  const opened = window.open(url, '_blank', 'noopener,noreferrer');
  if (!opened) toast(t('update.openFailed'), { kind: 'error' });
}

function canDownloadUpdate() {
  return Boolean(
    window.desktop
    && typeof window.desktop.downloadUpdate === 'function'
    && typeof window.desktop.onUpdateProgress === 'function',
  );
}

function updateFailureMessage(code) {
  if (code === 'checksum-mismatch' || code === 'bad-checksum' || code === 'checksum-fetch-failed') {
    return t('update.checksumFailed');
  }
  if (code === 'busy') return t('update.downloadBusy');
  if (code === 'invalid-request' || code === 'download-unavailable') {
    return t('update.downloadUnavailable');
  }
  if (['EACCES', 'EROFS', 'ENOSPC', 'EPERM', 'EDQUOT', 'ENOENT', 'no-download-dir', 'write-failed', 'destination-exists'].includes(code)) {
    return t('update.saveFailed');
  }
  return t('update.downloadFailed');
}

function openUpdateDownload() {
  const info = S.update.info;
  const download = info && info.download;
  if (!info || !download) {
    toast(t('update.downloadUnavailable'), { kind: 'info' });
    return;
  }
  if (!canDownloadUpdate()) {
    const opened = window.open(download.url, '_blank', 'noopener,noreferrer');
    if (!opened) toast(t('update.downloadFailed'), { kind: 'error' });
    return;
  }
  if (S.updateDownloadBusy) {
    toast(t('update.downloadBusy'), { kind: 'info' });
    return;
  }

  const sizeLabel = Number.isFinite(Number(download.size)) ? bytes(download.size) : '';
  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico blue"><svg class="icon"><use href="#i-download"/></svg></div>
      <div><h3>${esc(t('update.downloadTitle'))}</h3><div class="modal-sub">${esc(t('update.downloadSub', { version: `v${info.latestVersion}` }))}</div></div>
    </div>
    <div class="modal-body">
      <p>${esc(t('update.downloadLead'))}</p>
      <div class="update-file">
        <span class="update-file-name mono">${esc(download.name)}</span>
        <span class="update-file-size">${esc(sizeLabel)}</span>
      </div>
      <div class="update-progress" id="updateProgress" hidden>
        <div class="update-progress-head">
          <span id="updateProgressLabel"></span>
          <span class="mono" id="updateProgressPct"></span>
        </div>
        <div class="update-progress-bar" id="updateProgressBar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span></span></div>
        <div class="update-progress-detail" id="updateProgressDetail"></div>
      </div>
      <div class="update-result" id="updateResult" hidden></div>
      <div class="modal-note info"><svg class="icon"><use href="#i-info"/></svg><span>${esc(t('update.downloadNote'))}</span></div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn ghost" id="updateCancelBtn" hidden>${esc(t('update.cancel'))}</button>
      <button type="button" class="btn ghost" id="updateCloseBtn" data-close="1" data-autofocus>${esc(t('modal.backups.close'))}</button>
      <button type="button" class="btn primary" id="updateOpenBtn" hidden><svg class="icon"><use href="#i-folder"/></svg><span>${esc(t('update.openDownloads'))}</span></button>
      <button type="button" class="btn primary" id="updateDownloadBtn"><svg class="icon"><use href="#i-download"/></svg><span id="updateDownloadBtnLabel">${esc(t('update.downloadStart'))}</span></button>
    </div>
  </div>`;

  openModal(html, (modal) => {
    const progress = modal.querySelector('#updateProgress');
    const progressLabel = modal.querySelector('#updateProgressLabel');
    const progressPct = modal.querySelector('#updateProgressPct');
    const progressBar = modal.querySelector('#updateProgressBar');
    const progressFill = progressBar.querySelector('span');
    const progressDetail = modal.querySelector('#updateProgressDetail');
    const result = modal.querySelector('#updateResult');
    const downloadBtn = modal.querySelector('#updateDownloadBtn');
    const downloadBtnLabel = modal.querySelector('#updateDownloadBtnLabel');
    const cancelBtn = modal.querySelector('#updateCancelBtn');
    const closeBtn = modal.querySelector('#updateCloseBtn');
    const openBtn = modal.querySelector('#updateOpenBtn');
    const totalFromInfo = Number(download.size) || 0;
    let stopping = false;

    const setProgress = (state) => {
      const received = Math.max(0, Number(state?.received) || 0);
      const total = Math.max(0, Number(state?.total) || totalFromInfo);
      const phase = state?.phase || 'downloading';
      const verifying = phase === 'verifying';
      const pct = verifying ? 100 : total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : 0;
      if (!stopping) {
        progressLabel.textContent = verifying
          ? t('update.verifying')
          : phase === 'starting'
            ? t('update.starting')
            : t('update.downloading');
      }
      progressPct.textContent = total > 0 || verifying ? `${pct}%` : '';
      progressFill.style.width = `${pct}%`;
      progressBar.setAttribute('aria-valuenow', String(pct));
      if (total > 0) {
        progressDetail.textContent = t('update.downloadProgress', { received: bytes(received), total: bytes(total) });
      } else {
        progressDetail.textContent = received ? bytes(received) : '';
      }
    };

    const showResult = (kind, title, detail = '', filePath = '') => {
      const icon = kind === 'is-ok' ? 'i-check' : kind === 'is-info' ? 'i-info' : 'i-alert';
      result.className = `update-result ${kind}`;
      result.innerHTML = `<svg class="icon"><use href="#${icon}"/></svg><div class="update-result-body"><strong>${esc(title)}</strong>${detail ? `<span>${esc(detail)}</span>` : ''}${filePath ? `<code class="update-path">${esc(filePath)}</code>` : ''}</div>`;
      result.hidden = false;
    };

    window.desktop.onUpdateProgress((state) => {
      if (S.updateDownloadBusy) setProgress(state);
    });

    cancelBtn.addEventListener('click', () => {
      stopping = true;
      cancelBtn.disabled = true;
      progressLabel.textContent = t('update.cancelling');
      window.desktop.cancelUpdateDownload().catch(() => {});
    });

    openBtn.addEventListener('click', async () => {
      openBtn.disabled = true;
      try {
        const opened = await window.desktop.openDownloads();
        if (!opened) throw new Error('denied');
      } catch {
        toast(t('update.openDownloadsFailed'), { kind: 'error' });
      } finally {
        openBtn.disabled = false;
      }
    });

    downloadBtn.addEventListener('click', async () => {
      if (S.updateDownloadBusy) return;
      stopping = false;
      S.updateDownloadBusy = true;
      downloadBtn.disabled = true;
      downloadBtn.hidden = true;
      cancelBtn.hidden = false;
      cancelBtn.disabled = false;
      closeBtn.disabled = true;
      openBtn.hidden = true;
      result.hidden = true;
      result.innerHTML = '';
      progress.hidden = false;
      setProgress({ phase: 'starting', received: 0, total: totalFromInfo });

      let response;
      try {
        response = await window.desktop.downloadUpdate({
          version: info.latestVersion,
          name: download.name,
          url: download.url,
          checksumUrl: download.checksumUrl,
          size: download.size,
        });
      } catch {
        response = { ok: false, error: 'download-failed' };
      }

      S.updateDownloadBusy = false;
      stopping = false;
      progress.hidden = true;
      cancelBtn.hidden = true;
      cancelBtn.disabled = false;
      closeBtn.disabled = false;
      downloadBtn.disabled = false;

      if (response && response.ok) {
        downloadBtn.hidden = true;
        downloadBtnLabel.textContent = t('update.retry');
        openBtn.hidden = false;
        showResult('is-ok', t('update.downloadDone'), t('update.checksumVerified'), response.path || '');
        return;
      }

      const code = response && response.error;
      downloadBtn.hidden = false;
      downloadBtnLabel.textContent = t('update.retry');
      openBtn.hidden = true;
      if (code === 'cancelled') {
        showResult('is-info', t('update.cancelled'));
      } else {
        showResult('is-error', updateFailureMessage(code));
      }
    });
  });
}

/* ------------------------------------------------------------- SSH health */

function healthIcon(severity) {
  if (severity === 'ok') return 'i-check';
  if (severity === 'warn' || severity === 'error') return 'i-alert';
  return 'i-info';
}

function healthRow({ severity = 'info', title, path = '', description = '', fix = '' }) {
  return `<div class="health-row ${severity}">
    <svg class="icon health-ico"><use href="#${healthIcon(severity)}"/></svg>
    <div class="health-main">
      <div class="health-title">${esc(title)}</div>
      ${path ? `<div class="health-path">${esc(path)}</div>` : ''}
      ${description ? `<div class="health-desc">${esc(description)}</div>` : ''}
      ${fix ? `<div class="health-fix"><code>${esc(fix)}</code><button type="button" class="iconbtn" data-fix="${esc(fix)}" title="${esc(t('health.copyFix'))}" aria-label="${esc(t('health.copyFix'))}"><svg class="icon"><use href="#i-copy"/></svg></button></div>` : ''}
    </div>
  </div>`;
}

function renderHealthModal(data) {
  const warnings = data.summary?.warnings || 0;
  const errors = data.summary?.errors || 0;
  const dirRows = (data.directories || []).map((dir) => {
    let description = t('health.dir.ok', { mode: dir.mode || '—' });
    if (!dir.exists) description = t('health.dir.missing');
    else if (dir.isDirectory === false) description = t('health.dir.notDirectory');
    else if (dir.severity === 'warn') description = t('health.dir.warn', { mode: dir.mode });
    return healthRow({
      severity: dir.severity,
      title: t('health.directory'),
      path: dir.path,
      description,
      fix: dir.fix,
    });
  }).join('');
  const fileRows = (data.files || []).map((file) => {
    let description = t('health.file.ok', { mode: file.mode || '—' });
    if (!file.exists) description = t('health.file.missing');
    else if (file.severity === 'warn') description = t('health.file.warn', { mode: file.mode });
    return healthRow({
      severity: file.severity,
      title: file.target === 'known_hosts' ? t('health.file.knownHosts') : t('health.file.config'),
      path: file.path,
      description,
      fix: file.fix,
    });
  }).join('');
  const identityRows = (data.identities || []).map((identity) => {
    const explanation = identity.problem === 'unresolved'
      ? t('health.identity.unresolved')
      : identity.problem === 'missing'
        ? t('health.identity.missing')
        : identity.problem === 'not-file'
          ? t('health.identity.notFile')
          : identity.problem === 'permissions'
            ? t('health.identity.permissions', { mode: identity.mode })
            : t('health.identity.ok', { mode: identity.mode || '—' });
    return healthRow({
      severity: identity.severity,
      title: identity.aliases && identity.aliases.length > 1
        ? t('health.identityForMany', { n: fmt(identity.aliases.length) })
        : identity.alias ? t('health.identityFor', { alias: identity.alias }) : t('health.identityFile'),
      path: identity.path,
      description: explanation,
      fix: identity.fix,
    });
  }).join('');

  const algorithms = data.weakAlgorithms || {};
  const dsa = algorithms.knownHosts || [];
  const legacy = algorithms.config || [];
  let algorithmRows;
  if (!dsa.length && !legacy.length) {
    algorithmRows = healthRow({
      severity: 'ok',
      title: t('health.alg.title'),
      description: t('health.alg.ok'),
    });
  } else {
    algorithmRows = [
      dsa.length ? healthRow({
        severity: 'warn',
        title: t('health.alg.knownHostsTitle'),
        description: t('health.alg.knownHosts', { n: fmt(dsa.length) }),
      }) : '',
      legacy.length ? healthRow({
        severity: 'warn',
        title: t('health.alg.configTitle'),
        description: t('health.alg.config', { n: fmt(legacy.length) }),
      }) : '',
    ].join('');
  }

  const agent = data.agent || {};
  const agentTexts = {
    running: t('health.agent.running', { n: fmt(agent.keys || 0) }),
    empty: t('health.agent.empty'),
    'not-running': t('health.agent.notRunning'),
    unavailable: t('health.agent.unavailable'),
    'socket-missing': t('health.agent.socketMissing'),
    'socket-invalid': t('health.agent.socketInvalid'),
    unreachable: t('health.agent.unreachable'),
  };
  const agentRow = healthRow({
    severity: agent.severity || 'info',
    title: t('health.agentTitle'),
    path: agent.status === 'not-running' || agent.status === 'unavailable' ? '' : agent.socket,
    description: agentTexts[agent.status] || t('health.agent.unreachable'),
  });

  const summaryText = warnings + errors === 0
    ? t('health.noWarnings')
    : t('health.summary', { warnings: fmt(warnings), errors: fmt(errors) });
  const summaryClass = warnings + errors === 0 ? 'modal-note info' : 'modal-note';
  const summaryIcon = warnings + errors === 0 ? 'i-check' : 'i-alert';

  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico blue"><svg class="icon"><use href="#i-shield"/></svg></div>
      <div><h3>${esc(t('health.title'))}</h3><div class="modal-sub">${esc(t('health.subtitle'))}</div></div>
    </div>
    <div class="modal-body">
      <div class="${summaryClass}"><svg class="icon"><use href="#${summaryIcon}"/></svg><span>${esc(summaryText)}</span></div>
      <div class="health-section">
        <h4 class="health-section-title">${esc(t('health.section.files'))}</h4>
        <div class="health-list">${dirRows}${fileRows}</div>
      </div>
      <div class="health-section">
        <h4 class="health-section-title">${esc(t('health.section.identities'))}</h4>
        <div class="health-list">${identityRows || `<div class="health-empty">${esc(t('health.noIdentities'))}</div>`}</div>
      </div>
      <div class="health-section">
        <h4 class="health-section-title">${esc(t('health.section.algorithms'))}</h4>
        <div class="health-list">${algorithmRows}</div>
      </div>
      <div class="health-section">
        <h4 class="health-section-title">${esc(t('health.section.agent'))}</h4>
        <div class="health-list">${agentRow}</div>
      </div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn ghost" data-close="1" data-autofocus>${esc(t('modal.backups.close'))}</button>
    </div>
  </div>`;

  openModal(html, (modal) => {
    modal.addEventListener('click', (event) => {
      const button = event.target.closest('[data-fix]');
      if (button) copyText(button.dataset.fix, t('toast.copied'));
    });
  }, { wide: true });
}

async function openHealth() {
  if (!dom.healthBtn) return;
  dom.healthBtn.disabled = true;
  try {
    const data = await api('/api/health');
    const issues = (data.summary?.warnings || 0) + (data.summary?.errors || 0);
    if (dom.healthBadge) {
      dom.healthBadge.hidden = issues === 0;
      dom.healthBadge.textContent = issues ? fmt(issues) : '';
    }
    renderHealthModal(data);
  } catch (error) {
    handleApiError(error);
  } finally {
    dom.healthBtn.disabled = false;
  }
}

/* ---------------------------------------------------------------- SSH keys */

const KEYGEN_SPECS = {
  ed25519: { label: 'Ed25519', bits: ['256'], defaultBits: '256' },
  rsa: { label: 'RSA', bits: ['3072', '4096'], defaultBits: '3072' },
  ecdsa: { label: 'ECDSA', bits: ['256', '384', '521'], defaultBits: '256' },
};

function keyTypeLabel(type) {
  const labels = {
    'ssh-ed25519': 'ED25519',
    'ssh-rsa': 'RSA',
    'ssh-dss': 'DSA',
    'ecdsa-sha2-nistp256': 'ECDSA 256',
    'ecdsa-sha2-nistp384': 'ECDSA 384',
    'ecdsa-sha2-nistp521': 'ECDSA 521',
    'sk-ssh-ed25519@openssh.com': 'ED25519-SK',
    'sk-ecdsa-sha2-nistp256@openssh.com': 'ECDSA-SK',
  };
  return labels[String(type || '')] || String(type || '') || t('keys.unnamed');
}

function keyTypeCategory(type) {
  const value = String(type || '');
  if (value === 'ssh-ed25519' || value.startsWith('sk-ssh-ed25519')) return 'ed25519';
  if (value === 'ssh-rsa') return 'rsa';
  if (value.startsWith('ecdsa-sha2-') || value.startsWith('sk-ecdsa-')) return 'ecdsa';
  return 'other';
}

function keyHomePath(value, home) {
  const file = String(value || '');
  const root = String(home || '').replace(/\/$/, '');
  if (root && (file === root || file.startsWith(`${root}/`))) return `~${file.slice(root.length)}`;
  return shortPath(file);
}

function keyPrivateText(key) {
  if (key.privateProblem === 'missing') return t('keys.private.missing');
  if (key.privateProblem === 'not-file') return t('keys.private.notFile');
  if (key.privateProblem === 'unreadable') return t('keys.private.unreadable');
  if (key.privateProblem === 'permissions') return t('keys.private.permissions', { mode: key.privateMode || '—' });
  return t('keys.private.ok', { mode: key.privateMode || '—' });
}

function keyQualityFlags(key) {
  const quality = key.quality || {};
  const flags = [];
  if (quality.weak) flags.push('weak');
  if (quality.legacy) flags.push('legacy');
  if (quality.duplicate) flags.push('duplicate');
  if (quality.unused) flags.push('unused');
  if (quality.publicOnly) flags.push('publicOnly');
  if (quality.privatePermissions) flags.push('privatePermissions');
  if (quality.privateNotFile) flags.push('privateNotFile');
  if (quality.privateUnreadable) flags.push('privateUnreadable');
  if (quality.inAgent) flags.push('inAgent');
  return flags;
}

function keyHasIssue(key) {
  const quality = key.quality || {};
  return Boolean(
    quality.weak
    || quality.legacy
    || quality.duplicate
    || quality.publicOnly
    || quality.privatePermissions
    || quality.privateNotFile
    || quality.privateUnreadable
  );
}

function keyQualityTags(key) {
  const quality = key.quality || {};
  const tags = [];
  if (quality.legacy) tags.push(`<span class="tag danger">${esc(t('keys.quality.legacy'))}</span>`);
  else if (quality.weak) tags.push(`<span class="tag warn">${esc(t('keys.quality.weak'))}</span>`);
  if (quality.duplicate) tags.push(`<span class="tag warn">${esc(t('keys.quality.duplicate'))}</span>`);
  if (quality.publicOnly) tags.push(`<span class="tag warn">${esc(t('keys.quality.publicOnly'))}</span>`);
  if (quality.privatePermissions) tags.push(`<span class="tag warn">${esc(t('keys.quality.privatePermissions'))}</span>`);
  if (quality.privateNotFile) tags.push(`<span class="tag warn">${esc(t('keys.quality.privateNotFile'))}</span>`);
  if (quality.privateUnreadable) tags.push(`<span class="tag warn">${esc(t('keys.quality.privateUnreadable'))}</span>`);
  if (quality.unused) tags.push(`<span class="tag">${esc(t('keys.quality.unused'))}</span>`);
  if (quality.inAgent) tags.push(`<span class="tag blue">${esc(t('keys.quality.inAgent'))}</span>`);
  return tags.join('');
}

function keyQualityMeta(key) {
  const parts = [];
  if (Number.isFinite(Number(key.bits)) && Number(key.bits) > 0) parts.push(t('keys.quality.bits', { n: fmt(key.bits) }));
  if (key.mtimeMs) parts.push(t('keys.quality.modified', { date: fmtDate(key.mtimeMs) }));
  return parts.map((part) => `<span class="key-quality-meta">${esc(part)}</span>`).join('');
}

function keySearchText(key) {
  return [
    key.type,
    key.comment,
    key.publicKey,
    key.fingerprint,
    key.publicPath,
    key.privatePath,
    ...(Array.isArray(key.aliases) ? key.aliases : []),
    ...(Array.isArray(key.installTargets) ? key.installTargets : []),
    ...keyQualityFlags(key).map((flag) => t(`keys.quality.${flag}`)),
  ].filter(Boolean).join(' ').toLowerCase();
}

function keyCommandPath(value, home) {
  const file = String(value || '');
  const root = String(home || '').replace(/\/$/, '');
  if (root && (file === root || file.startsWith(`${root}/`))) {
    const tildePath = `~${file.slice(root.length)}`;
    if (/^[A-Za-z0-9_@%+=:,./~-]+$/.test(tildePath)) return tildePath;
  }
  return shellQuoteArg(file);
}

function keySshConfigArgs(home, configFile, customConfig) {
  if (!customConfig || !configFile) return [];
  return ['-F', keyCommandPath(configFile, home)];
}

function keyInstallCommand(key, target, home, configFile, customConfig) {
  const destination = String(target || '').trim();
  if (!key || !destination) return '';
  const args = ['ssh-copy-id', '-i', keyCommandPath(key.publicPath, home)];
  args.push(...keySshConfigArgs(home, configFile, customConfig));
  args.push(shellQuoteArg(destination));
  return args.join(' ');
}

function keyManualInstallCommand(key, target, home, configFile, customConfig) {
  const destination = String(target || '').trim();
  if (!key || !destination) return '';
  const args = ['ssh', ...keySshConfigArgs(home, configFile, customConfig), shellQuoteArg(destination)];
  const remote = 'mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && cat >> ~/.ssh/authorized_keys';
  return `${args.join(' ')} ${shellQuoteArg(remote)} < ${keyCommandPath(key.publicPath, home)}`;
}

function keyGenerateCommand({ type, bits, comment, filePath }, home) {
  const args = ['ssh-keygen', '-t', type];
  if (type !== 'ed25519' && bits) args.push('-b', String(bits));
  if (comment) args.push('-C', shellQuoteArg(comment));
  args.push('-f', keyCommandPath(filePath, home));
  return args.join(' ');
}

function keyCreatePublicCommand(entry, home) {
  return `ssh-keygen -y -f ${keyCommandPath(entry.privatePath, home)} > ${keyCommandPath(entry.publicPath, home)}`;
}

function keyHostLabel(host) {
  const alias = String(host?.alias || '');
  const hostName = String(host?.hostName || '');
  const user = String(host?.user || '');
  const port = String(host?.port || '');
  const target = hostName || alias;
  if (!user && !hostName) return alias;
  return `${alias} — ${user ? `${user}@` : ''}${target}${port ? `:${port}` : ''}`;
}

function keyAgentStatusText(agent) {
  const status = agent && agent.status ? agent.status : 'unreachable';
  const count = Array.isArray(agent?.keys) ? agent.keys.length : Number(agent?.keys || 0);
  const texts = {
    running: t('health.agent.running', { n: fmt(count) }),
    empty: t('health.agent.empty'),
    'not-running': t('health.agent.notRunning'),
    unavailable: t('health.agent.unavailable'),
    'socket-missing': t('health.agent.socketMissing'),
    'socket-invalid': t('health.agent.socketInvalid'),
    unreachable: t('health.agent.unreachable'),
  };
  return texts[status] || t('health.agent.unreachable');
}

function keyAgentStatusClass(agent) {
  const status = agent && agent.status ? agent.status : 'unreachable';
  if (status === 'socket-missing' || status === 'socket-invalid' || status === 'unreachable') return 'warn';
  if (status === 'empty' || status === 'running') return 'info';
  return '';
}

function updateKeysBadge(count) {
  if (!dom.keysBadge) return;
  dom.keysBadge.hidden = false;
  dom.keysBadge.textContent = fmt(Number(count) || 0);
}

async function loadKeyData({ force = false } = {}) {
  const now = Date.now();
  if (!force && S.keyData && now - S.keyDataAt < 15000) return S.keyData;
  const data = await api('/api/keys');
  S.keyData = data;
  S.keyDataAt = now;
  updateKeysBadge(data.keys?.length || 0);
  return data;
}

async function refreshKeysBadge() {
  try {
    await loadKeyData({ force: true });
  } catch {
    /* The sidebar stays usable if key inspection is unavailable. */
  }
}

function keyActionErrorMessage(code) {
  const messages = {
    'no-terminal': t('keys.action.noTerminal'),
    'ssh-copy-id-missing': t('keys.install.toolMissing'),
    'ssh-keygen-missing': t('keys.action.sshKeygenMissing'),
    'shell-missing': t('keys.action.sshKeygenMissing'),
    'ssh-add-missing': t('keys.action.sshAddMissing'),
    'public-key-exists': t('keys.action.publicExists'),
    'public-key-missing': t('keys.action.publicMissing'),
    'private-key-missing': t('keys.action.privateMissing'),
    'config-missing': t('keys.action.configMissing'),
    'key-exists': t('keys.action.keyExists'),
    'key-directory-missing': t('keys.action.keyDirectoryMissing'),
    'bad-key-type': t('keys.action.badGenerate'),
    'bad-key-bits': t('keys.action.badGenerate'),
    'bad-generate-request': t('keys.action.badGenerate'),
    'bad-install-request': t('keys.action.invalidTarget'),
    'bad-agent-request': t('keys.action.badGenerate'),
    'invalid-request': t('keys.action.failed'),
  };
  return messages[code] || t('keys.action.failed');
}

async function keyActionWithFallback(request, fallbackCommand, successMessage, fallbackMessages = {}) {
  if (!window.desktop || typeof window.desktop.keyAction !== 'function') {
    if (fallbackCommand) copyText(fallbackCommand, fallbackMessages['no-terminal'] || t('keys.action.fallbackCopied'));
    return { ok: false, error: 'no-desktop' };
  }
  let result;
  try {
    result = await window.desktop.keyAction(request);
  } catch {
    result = { ok: false, error: 'key-action-failed' };
  }
  if (result && result.ok) {
    toast(successMessage, { kind: 'success', timeout: 5000 });
    return result;
  }
  const code = result && result.error ? result.error : 'key-action-failed';
  const copyable = new Set(['no-terminal', 'ssh-copy-id-missing', 'ssh-keygen-missing', 'shell-missing', 'ssh-add-missing']);
  if (fallbackCommand && copyable.has(code)) {
    copyText(fallbackCommand, fallbackMessages[code] || t('keys.action.fallbackCopied'));
    return result;
  }
  toast(keyActionErrorMessage(code), { kind: 'error' });
  return result;
}

function suggestKeyPath(sshDir, type, keys, missingPublic) {
  const names = { ed25519: 'id_ed25519', rsa: 'id_rsa', ecdsa: 'id_ecdsa' };
  const used = new Set();
  for (const key of [...keys, ...missingPublic]) {
    if (key.publicPath) used.add(key.publicPath);
    if (key.privatePath) used.add(key.privatePath);
  }
  const root = String(sshDir || '').replace(/\/$/, '');
  const base = names[type] || names.ed25519;
  let candidate = `${root}/${base}`;
  let index = 2;
  while (used.has(candidate) || used.has(`${candidate}.pub`)) {
    candidate = `${root}/${base}_${index}`;
    index += 1;
  }
  return candidate;
}

function expandHomeInput(value, home) {
  const text = String(value || '').trim();
  const root = String(home || '').replace(/\/$/, '');
  if (!root) return text;
  if (text === '~') return root;
  if (text.startsWith('~/')) return `${root}/${text.slice(2)}`;
  return text;
}

async function assignKeyToHost(key, host) {
  if (!key || !host) return;
  await ensureConfigLoaded(true);
  if (!S.config) {
    if (S.configError) handleApiError(S.configError);
    else toast(t('keys.hostGone'), { kind: 'error' });
    return;
  }
  const block = S.config.blocks.find((item) => item.id === host.blockId)
    || S.config.blocks.find((item) => (item.aliases || []).includes(host.alias));
  if (!block) {
    toast(t('keys.hostGone'), { kind: 'error' });
    return;
  }
  closeModal();
  if (S.view !== 'config') switchView('config');
  openConfigEditor({ ...block, identityFile: key.identityFile || key.privatePath });
  toast(t('keys.assignHint'), { kind: 'info', timeout: 4000 });
}

function openNewKeyModal(data) {
  const keys = Array.isArray(data.keys) ? data.keys : [];
  const missingPublic = Array.isArray(data.missingPublic) ? data.missingPublic : [];
  const sshDir = data.sshDir || '';
  const home = data.shellHome || data.home || '';
  if (!sshDir) {
    toast(t('keys.openFolderFailed'), { kind: 'error' });
    return;
  }
  const initialType = 'ed25519';
  let suggestedPath = suggestKeyPath(sshDir, initialType, keys, missingPublic);
  const initialComment = data.suggestedComment || '';
  const initialBits = KEYGEN_SPECS[initialType].defaultBits;
  const defaultPreview = keyGenerateCommand({
    type: initialType,
    bits: initialBits,
    comment: initialComment,
    filePath: suggestedPath,
  }, home);

  const typeOptions = Object.entries(KEYGEN_SPECS)
    .map(([value, spec]) => `<option value="${esc(value)}">${esc(spec.label)}</option>`)
    .join('');
  const bitsOptions = KEYGEN_SPECS[initialType].bits
    .map((value) => `<option value="${esc(value)}">${esc(value)}</option>`)
    .join('');

  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico blue"><svg class="icon"><use href="#i-plus"/></svg></div>
      <div><h3>${esc(t('keys.generate.title'))}</h3><div class="modal-sub">${esc(t('keys.generate.subtitle'))}</div></div>
      <button type="button" class="iconbtn modal-close" data-close="1" title="${esc(t('modal.backups.close'))}" aria-label="${esc(t('modal.backups.close'))}"><svg class="icon"><use href="#i-x"/></svg></button>
    </div>
    <form id="keygenForm" autocomplete="off">
      <div class="form-grid">
        <div class="field">
          <label>${esc(t('keys.generate.type'))}</label>
          <select id="keygenType" name="type">${typeOptions}</select>
        </div>
        <div class="field">
          <label>${esc(t('keys.generate.bits'))}</label>
          <select id="keygenBits" name="bits">${bitsOptions}</select>
        </div>
        <div class="field full">
          <label>${esc(t('keys.generate.comment'))}<span>${esc(t('keys.generate.commentHint'))}</span></label>
          <input id="keygenComment" name="comment" class="mono" maxlength="255" value="${esc(initialComment)}">
        </div>
        <div class="field full">
          <label>${esc(t('keys.generate.path'))}<span>${esc(t('keys.generate.pathHint'))}</span></label>
          <input id="keygenPath" name="path" class="mono" value="${esc(suggestedPath)}" autocomplete="off" spellcheck="false">
        </div>
      </div>
      <div class="preview-label"><span>${esc(t('keys.generate.preview'))}</span><span>${esc(t('keys.generate.previewNote'))}</span></div>
      <pre class="cfg-preview" id="keygenPreview">${esc(defaultPreview)}</pre>
      <div class="form-note"><svg class="icon"><use href="#i-shield"/></svg><span>${esc(t('keys.generate.note'))}</span></div>
      <div class="form-error" id="keygenError" hidden></div>
      <div class="modal-foot">
        <button type="button" class="btn ghost" data-keys-back>${esc(t('keys.generate.back'))}</button>
        <button type="submit" class="btn primary" id="keygenOpenBtn">${esc(t('keys.generate.open'))}</button>
      </div>
    </form>
  </div>`;

  openModal(html, (modal) => {
    const form = modal.querySelector('#keygenForm');
    const typeInput = modal.querySelector('#keygenType');
    const bitsInput = modal.querySelector('#keygenBits');
    const commentInput = modal.querySelector('#keygenComment');
    const pathInput = modal.querySelector('#keygenPath');
    const preview = modal.querySelector('#keygenPreview');
    const errorBox = modal.querySelector('#keygenError');
    const openBtn = modal.querySelector('#keygenOpenBtn');
    let lastSuggested = suggestedPath;

    const currentPath = () => expandHomeInput(pathInput.value, home);
    const updatePreview = () => {
      const type = typeInput.value;
      const bits = type === 'ed25519' ? null : bitsInput.value;
      preview.textContent = keyGenerateCommand({
        type,
        bits,
        comment: commentInput.value.trim(),
        filePath: currentPath(),
      }, home);
    };
    const setBits = (type, useSuggestion) => {
      const spec = KEYGEN_SPECS[type] || KEYGEN_SPECS.ed25519;
      bitsInput.innerHTML = spec.bits.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join('');
      bitsInput.value = spec.defaultBits;
      if (useSuggestion) {
        suggestedPath = suggestKeyPath(sshDir, type, keys, missingPublic);
        pathInput.value = suggestedPath;
        lastSuggested = suggestedPath;
      }
    };
    const showError = (message) => {
      errorBox.textContent = message;
      errorBox.hidden = false;
      errorBox.scrollIntoView({ block: 'nearest' });
    };

    setBits(initialType, false);
    updatePreview();
    typeInput.addEventListener('change', () => {
      if (pathInput.value === lastSuggested || !pathInput.value.trim()) setBits(typeInput.value, true);
      else setBits(typeInput.value, false);
      updatePreview();
    });
    bitsInput.addEventListener('change', updatePreview);
    commentInput.addEventListener('input', () => {
      errorBox.hidden = true;
      updatePreview();
    });
    pathInput.addEventListener('input', () => {
      lastSuggested = null;
      errorBox.hidden = true;
      updatePreview();
    });
    modal.addEventListener('click', (event) => {
      if (event.target.closest('[data-keys-back]')) openKeys();
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorBox.hidden = true;
      const type = typeInput.value;
      const bits = type === 'ed25519' ? null : Number(bitsInput.value);
      const comment = commentInput.value.trim();
      const filePath = currentPath();
      if (!filePath || !filePath.startsWith('/')) {
        showError(t('keys.action.invalidPath'));
        pathInput.focus();
        return;
      }
      if (comment.length > 255) {
        showError(t('keys.action.invalidComment'));
        commentInput.focus();
        return;
      }
      const fallback = keyGenerateCommand({ type, bits, comment, filePath }, home);
      if (!window.desktop || typeof window.desktop.keyAction !== 'function') {
        copyText(fallback, t('keys.action.fallbackCopied'));
        return;
      }
      openBtn.disabled = true;
      openBtn.textContent = t('keys.generate.opening');
      let result;
      try {
        result = await window.desktop.keyAction({
          action: 'generate-key',
          type,
          bits,
          comment,
          filePath,
        });
      } catch {
        result = { ok: false, error: 'key-action-failed' };
      }
      openBtn.disabled = false;
      openBtn.textContent = t('keys.generate.open');
      if (result && result.ok) {
        closeModal();
        toast(t('keys.generate.started'), { kind: 'success', timeout: 6000 });
        return;
      }
      const code = result && result.error ? result.error : 'key-action-failed';
      if (code === 'no-terminal') {
        copyText(fallback, t('keys.action.fallbackCopied'));
        return;
      }
      showError(keyActionErrorMessage(code));
    });
  });
}

function renderKeysModal(data, options = {}) {
  const keys = Array.isArray(data.keys) ? data.keys : [];
  const missingPublic = Array.isArray(data.missingPublic) ? data.missingPublic : [];
  const hosts = Array.isArray(data.hosts) ? data.hosts : [];
  const hostsByAlias = new Map(hosts.map((host) => [host.alias, host]));
  const agent = data.agent || { status: 'not-running', keys: [] };
  const agentKeys = Array.isArray(agent.keys) ? agent.keys : [];
  const agentReady = agent.status === 'running' || agent.status === 'empty';
  const home = data.shellHome || data.home || '';
  const configFile = data.configFile || '';
  const customConfig = Boolean(data.customConfig);
  const summary = data.summary || {};
  const focusAlias = String(options.focusAlias || '');
  const focusKeyIndex = focusAlias
    ? keys.findIndex((key) => (Array.isArray(key.aliases) ? key.aliases : []).includes(focusAlias))
    : -1;
  const focusMissingIndex = focusAlias && focusKeyIndex < 0
    ? missingPublic.findIndex((entry) => (Array.isArray(entry.aliases) ? entry.aliases : []).includes(focusAlias))
    : -1;
  const searchTexts = keys.map(keySearchText);
  const missingSearchTexts = missingPublic.map((entry) => [
    ...(Array.isArray(entry.aliases) ? entry.aliases : []),
    entry.privatePath,
    entry.publicPath,
    t('keys.missing.item'),
  ].filter(Boolean).join(' ').toLowerCase());
  const agentSearchTexts = agentKeys.map((item) => [
    item.type,
    item.comment,
    item.fingerprint,
    item.publicKey,
    ...(Array.isArray(item.matchedPublicPaths) ? item.matchedPublicPaths : []),
    t('keys.agent.agentOnly'),
  ].filter(Boolean).join(' ').toLowerCase());

  const hostOptions = hosts.map((host) => `<option value="${esc(host.alias)}">${esc(keyHostLabel(host))}</option>`).join('');
  const cards = keys.map((key, index) => {
    const aliases = Array.isArray(key.aliases) ? key.aliases : [];
    const installTargets = Array.isArray(key.installTargets) ? key.installTargets : [];
    const defaultTarget = installTargets.find((alias) => hostsByAlias.has(alias)) || '';
    const fallbackTarget = defaultTarget || '';
    const command = keyInstallCommand(key, fallbackTarget, home, configFile, customConfig);
    const fallback = keyManualInstallCommand(key, fallbackTarget, home, configFile, customConfig);
    const privateWarn = key.privateSeverity === 'warn';
    const fileName = String(key.publicPath || '').split('/').pop() || '';
    const fileNameLabel = fileName.replace(/\.pub$/, '') || t('keys.unnamed');
    const label = String(key.comment || '').trim() || fileNameLabel;
    const fixButton = key.privateFix
      ? `<button type="button" class="iconbtn" data-copy-fix="${esc(key.privateFix)}" title="${esc(t('health.copyFix'))}" aria-label="${esc(t('health.copyFix'))}"><svg class="icon"><use href="#i-copy"/></svg></button>`
      : '';
    const hostChooser = hosts.length
      ? `<div class="selectwrap key-host-select">
          <select data-key-host="${index}" aria-label="${esc(t('keys.install.title'))}">
            <option value="">${esc(t('keys.install.chooseHost'))}</option>
            ${hosts.map((host) => `<option value="${esc(host.alias)}"${host.alias === defaultTarget ? ' selected' : ''}>${esc(keyHostLabel(host))}</option>`).join('')}
            <option value="__custom__">${esc(t('keys.install.custom'))}</option>
          </select>
          <svg class="icon chev"><use href="#i-chevron"/></svg>
        </div>`
      : '';
    const customInput = `<input type="text" class="key-target mono" data-key-custom-target="${index}" value="" placeholder="${esc(t('keys.install.placeholder'))}" autocomplete="off" spellcheck="false" aria-label="${esc(t('keys.install.placeholder'))}"${hosts.length ? ' hidden' : ''}>`;
    const agentAdd = key.privateExists && !key.quality?.privateNotFile && !key.quality?.privateUnreadable && !key.quality?.inAgent
      ? `<button type="button" class="btn ghost" data-add-agent="${index}"${agentReady ? '' : ` disabled title="${esc(keyAgentStatusText(agent))}"`}><svg class="icon"><use href="#i-key"/></svg>${esc(t('keys.agent.add'))}</button>`
      : '';
    const quality = keyQualityTags(key);
    const qualityMeta = keyQualityMeta(key);
    return `<article class="key-card${index === focusKeyIndex ? ' is-focus' : ''}" data-key-card="${index}">
      <div class="key-head">
        <span class="tag blue key-type">${esc(keyTypeLabel(key.type))}</span>
        <div class="key-title-wrap">
          <strong class="key-title">${esc(label)}</strong>
          <span class="key-file">${esc(fileName)}</span>
        </div>
        <button type="button" class="btn primary key-copy-btn" data-copy-key="${index}"><svg class="icon"><use href="#i-copy"/></svg>${esc(t('keys.copy'))}</button>
      </div>
      <div>
        <div class="key-public-label">${esc(t('keys.publicLabel'))}</div>
        <pre class="key-public">${esc(key.publicKey || '')}</pre>
      </div>
      <div class="key-meta advanced-only">
        <div class="key-fp-row">
          <span class="key-meta-label">${esc(t('keys.fingerprint'))}</span>
          <code>${esc(key.fingerprint || '')}</code>
          <button type="button" class="iconbtn" data-copy-fp="${index}" title="${esc(t('group.copyFp'))}" aria-label="${esc(t('group.copyFp'))}"><svg class="icon"><use href="#i-copy"/></svg></button>
        </div>
        <div class="key-meta-grid">
          <div class="key-meta-item">
            <span class="key-meta-label">${esc(t('keys.publicFile'))}</span>
            <code title="${esc(key.publicPath || '')}">${esc(keyHomePath(key.publicPath, home))}</code>
          </div>
          <div class="key-meta-item">
            <span class="key-meta-label">${esc(t('keys.privateFile'))}</span>
            <code title="${esc(key.privatePath || '')}">${esc(keyHomePath(key.privatePath, home))}</code>
            <span class="key-status ${privateWarn ? 'warn' : key.privateProblem ? 'info' : ''}">${esc(keyPrivateText(key))}${fixButton}</span>
          </div>
        </div>
        <div class="key-used">
          <span class="key-meta-label">${esc(t('keys.usedBy'))}</span>
          <div class="key-aliases">${aliases.length
            ? aliases.map((alias) => `<span class="tag alias">${esc(alias)}</span>`).join('')
            : `<span class="key-unused">${esc(t('keys.unused'))}</span>`}</div>
        </div>
      </div>
      <div class="key-quality advanced-only">
        ${qualityMeta ? `<div class="key-quality-meta-row">${qualityMeta}</div>` : ''}
        ${quality ? `<div class="key-quality-tags">${quality}</div>` : ''}
      </div>
      <div class="key-install">
        <div class="key-install-head">
          <span class="key-meta-label">${esc(t('keys.install.title'))}</span>
          <span class="key-install-hint">${esc(t('keys.install.hint'))}</span>
        </div>
        <div class="key-install-row">
          ${hostChooser}
          ${customInput}
          <button type="button" class="btn ghost" data-copy-install="${index}"${command ? '' : ' disabled'}><svg class="icon"><use href="#i-copy"/></svg>${esc(t('keys.install.copy'))}</button>
        </div>
        <div class="key-install-info advanced-only" data-key-host-info="${index}" hidden></div>
        <div class="key-install-actions advanced-only">
          <button type="button" class="btn ghost" data-install-key="${index}"${command ? '' : ' disabled'}><svg class="icon"><use href="#i-terminal"/></svg>${esc(t('keys.install.direct'))}</button>
          <button type="button" class="btn ghost" data-copy-fallback="${index}"${fallback ? '' : ' disabled'}><svg class="icon"><use href="#i-copy"/></svg>${esc(t('keys.install.fallback'))}</button>
          <button type="button" class="btn ghost" data-assign-host="${index}"${defaultTarget ? '' : ' disabled'}><svg class="icon"><use href="#i-edit"/></svg>${esc(t('keys.install.assign'))}</button>
          ${agentAdd}
        </div>
        <code class="key-command" data-key-command="${index}"${command ? '' : ' hidden'}>${esc(command)}</code>
      </div>
    </article>`;
  }).join('');

  const missingCards = missingPublic.map((entry, index) => {
    const aliases = Array.isArray(entry.aliases) ? entry.aliases : [];
    const command = keyCreatePublicCommand(entry, home);
    const fileName = String(entry.privatePath || '').split('/').pop() || '';
    const fixButton = entry.privateFix
      ? `<button type="button" class="iconbtn" data-copy-fix="${esc(entry.privateFix)}" title="${esc(t('health.copyFix'))}" aria-label="${esc(t('health.copyFix'))}"><svg class="icon"><use href="#i-copy"/></svg></button>`
      : '';
    return `<article class="key-missing${index === focusMissingIndex ? ' is-focus' : ''} advanced-only" data-missing-card="${index}">
      <div class="key-missing-head">
        <svg class="icon"><use href="#i-alert"/></svg>
        <div class="key-missing-title">
          <strong>${esc(t('keys.missing.item'))}</strong>
          <span class="key-file">${esc(fileName)}</span>
        </div>
        <span class="key-status ${entry.privateSeverity === 'warn' ? 'warn' : ''}">${esc(keyPrivateText(entry))}${fixButton}</span>
      </div>
      <div class="key-aliases">${aliases.length
        ? aliases.map((alias) => `<span class="tag alias">${esc(alias)}</span>`).join('')
        : `<span class="key-unused">${esc(t('keys.unused'))}</span>`}</div>
      <code class="key-command">${esc(command)}</code>
      <div class="key-install-actions">
        <button type="button" class="btn ghost" data-create-public="${index}">${esc(t('keys.missing.create'))}</button>
        <button type="button" class="btn ghost" data-copy-create-public="${index}">${esc(t('keys.missing.copy'))}</button>
      </div>
    </article>`;
  }).join('');

  const agentKeyCards = agentKeys.map((item, index) => {
    const matched = Array.isArray(item.matchedPublicPaths) ? item.matchedPublicPaths : [];
    const files = matched.map((file) => String(file || '').split('/').pop()).filter(Boolean);
    const label = String(item.comment || '').trim() || files[0] || t('keys.unnamed');
    return `<div class="agent-key" data-agent-key="${index}">
      <div class="agent-key-main">
        <span class="tag blue key-type">${esc(keyTypeLabel(item.type))}</span>
        <strong class="agent-key-title">${esc(label)}</strong>
        <code>${esc(item.fingerprint || '')}</code>
        ${files.length ? `<span class="key-file">${esc(files.join(', '))}</span>` : `<span class="key-unused">${esc(t('keys.agent.agentOnly'))}</span>`}
      </div>
      <button type="button" class="iconbtn" data-copy-agent="${index}" title="${esc(t('keys.copy'))}" aria-label="${esc(t('keys.copy'))}"><svg class="icon"><use href="#i-copy"/></svg></button>
    </div>`;
  }).join('');

  const filterCounts = {
    all: keys.length,
    used: keys.filter((key) => (key.aliases || []).length > 0).length,
    unused: keys.filter((key) => !(key.aliases || []).length).length,
    agent: agentKeys.length,
    issues: keys.filter(keyHasIssue).length + missingPublic.length,
  };
  const filters = [
    ['all', t('keys.filter.all'), filterCounts.all],
    ['used', t('keys.filter.used'), filterCounts.used],
    ['unused', t('keys.filter.unused'), filterCounts.unused],
    ['agent', t('keys.filter.agent'), filterCounts.agent],
    ['issues', t('keys.filter.issues'), filterCounts.issues],
  ].map(([value, label, count]) => `<button type="button" class="filter${value === 'all' ? ' active' : ''}" data-keys-filter="${value}">${esc(label)}<span class="count">${fmt(count)}</span></button>`).join('');

  const summaryText = keys.length
    ? t('keys.summary', { n: fmt(keys.length), used: fmt(summary.used || 0) })
    : '';
  const hasAdvancedContent = missingPublic.length > 0 || agentKeys.length > 0;
  const showEmpty = keys.length === 0 && (S.mode !== 'advanced' || !hasAdvancedContent);
  const emptyHtml = showEmpty
    ? `<div class="keys-empty">
        <div class="keys-empty-ico"><svg class="icon"><use href="#i-key"/></svg></div>
        <h4>${esc(t('keys.emptyTitle'))}</h4>
        <p>${esc(t('keys.emptyBody'))}</p>
      </div>`
    : '';
  const mainKeysHtml = keys.length
    ? `<div class="keys-toolbar advanced-only">
        <div class="keys-toolbar-top">
          <div class="searchbox keys-searchbox">
            <svg class="icon"><use href="#i-search"/></svg>
            <input type="search" data-keys-search placeholder="${esc(t('keys.searchPlaceholder'))}" aria-label="${esc(t('keys.searchPlaceholder'))}" autocomplete="off" spellcheck="false">
          </div>
          <div class="selectwrap key-type-select">
            <select data-keys-type aria-label="${esc(t('keys.filters.type'))}">
              <option value="all">${esc(t('keys.types.all'))}</option>
              <option value="ed25519">${esc(t('keys.types.ed25519'))}</option>
              <option value="rsa">${esc(t('keys.types.rsa'))}</option>
              <option value="ecdsa">${esc(t('keys.types.ecdsa'))}</option>
              <option value="other">${esc(t('keys.types.other'))}</option>
            </select>
            <svg class="icon chev"><use href="#i-chevron"/></svg>
          </div>
        </div>
        <div class="filters keys-filters" role="group" aria-label="${esc(t('keys.filters.label'))}">${filters}</div>
      </div>
      <div class="key-list">${cards}</div>
      <div class="keys-no-matches" data-keys-no-matches hidden>${esc(t('keys.noMatches'))}</div>`
    : emptyHtml;
  const missingHtml = missingPublic.length
    ? `<section class="keys-section advanced-only" data-missing-section>
        <div class="keys-section-head">
          <h4 class="keys-section-title">${esc(t('keys.missing.title'))}</h4>
          <span class="keys-section-count">${fmt(missingPublic.length)}</span>
        </div>
        <div class="keys-missing-list">${missingCards}</div>
      </section>`
    : '';
  const agentHtml = `<section class="keys-section advanced-only" data-agent-section>
    <div class="keys-section-head">
      <h4 class="keys-section-title">${esc(t('health.agentTitle'))}</h4>
      <span class="keys-agent-status ${keyAgentStatusClass(agent)}">${esc(keyAgentStatusText(agent))}</span>
    </div>
    ${agentKeyCards ? `<div class="agent-key-list">${agentKeyCards}</div>` : ''}
  </section>`;

  const body = `${summaryText ? `<div class="keys-summary">${esc(summaryText)}</div>` : ''}
    ${missingHtml}
    ${mainKeysHtml}
    ${agentHtml}`;

  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico blue"><svg class="icon"><use href="#i-key"/></svg></div>
      <div><h3>${esc(t('keys.title'))}</h3><div class="modal-sub">${esc(t('keys.subtitle'))}</div></div>
      <button type="button" class="iconbtn modal-close" data-close="1" title="${esc(t('modal.backups.close'))}" aria-label="${esc(t('modal.backups.close'))}"><svg class="icon"><use href="#i-x"/></svg></button>
    </div>
    <div class="modal-body">
      <div class="modal-note info"><svg class="icon"><use href="#i-info"/></svg><span>${esc(t('keys.note'))}</span></div>
      ${body}
    </div>
    <div class="modal-foot">
      <button type="button" class="btn ghost" data-keys-refresh><svg class="icon"><use href="#i-refresh"/></svg>${esc(t('keys.refresh'))}</button>
      <button type="button" class="btn ghost advanced-only" data-keys-open-folder><svg class="icon"><use href="#i-folder"/></svg>${esc(t('keys.openFolder'))}</button>
      <button type="button" class="btn ghost advanced-only" data-keys-new><svg class="icon"><use href="#i-plus"/></svg>${esc(t('keys.new'))}</button>
      <button type="button" class="btn ghost" data-close="1" data-autofocus>${esc(t('modal.backups.close'))}</button>
    </div>
  </div>`;

  openModal(html, (modal) => {
    const customTarget = (index) => {
      const select = modal.querySelector(`[data-key-host="${index}"]`);
      const input = modal.querySelector(`[data-key-custom-target="${index}"]`);
      if (!select) return input ? input.value.trim() : '';
      if (select.value === '__custom__') return input ? input.value.trim() : '';
      return select.value;
    };
    const refreshKeyCard = (index) => {
      const key = keys[index];
      if (!key) return;
      const select = modal.querySelector(`[data-key-host="${index}"]`);
      const input = modal.querySelector(`[data-key-custom-target="${index}"]`);
      if (input) input.hidden = select ? select.value !== '__custom__' : false;
      const target = customTarget(index);
      const command = keyInstallCommand(key, target, home, configFile, customConfig);
      const fallback = keyManualInstallCommand(key, target, home, configFile, customConfig);
      const code = modal.querySelector(`[data-key-command="${index}"]`);
      const copyInstall = modal.querySelector(`[data-copy-install="${index}"]`);
      const directInstall = modal.querySelector(`[data-install-key="${index}"]`);
      const copyFallback = modal.querySelector(`[data-copy-fallback="${index}"]`);
      const assign = modal.querySelector(`[data-assign-host="${index}"]`);
      const info = modal.querySelector(`[data-key-host-info="${index}"]`);
      if (code) {
        code.hidden = !command;
        code.textContent = command;
      }
      if (copyInstall) copyInstall.disabled = !command;
      if (directInstall) directInstall.disabled = !command;
      if (copyFallback) copyFallback.disabled = !fallback;
      if (assign) assign.disabled = !hostsByAlias.has(target);
      if (!info) return;
      const host = hostsByAlias.get(target);
      if (!host) {
        info.hidden = true;
        info.innerHTML = '';
        return;
      }
      const hostName = host.hostName || host.alias;
      const destination = `${host.user ? `${host.user}@` : ''}${hostName}${host.port ? `:${host.port}` : ''}`;
      const chips = [`<span class="tag value mono">${esc(destination)}</span>`];
      if (host.identityFile) {
        chips.push(`<span class="tag value mono" title="${esc(host.identityFile)}"><svg class="icon"><use href="#i-key"/></svg>${esc(host.identityFile)}</span>`);
      }
      info.innerHTML = `<span class="key-meta-label">${esc(t('keys.hostInfo'))}</span><span class="key-host-chips">${chips.join('')}</span>`;
      info.hidden = false;
    };
    const allKeyCards = () => [...modal.querySelectorAll('[data-key-card]')];
    const noMatches = modal.querySelector('[data-keys-no-matches]');
    const searchInput = modal.querySelector('[data-keys-search]');
    const typeSelect = modal.querySelector('[data-keys-type]');
    let activeFilter = 'all';

    const applyKeyFilters = () => {
      if (!keys.length) return;
      const query = String(searchInput?.value || '').trim().toLowerCase();
      const type = typeSelect?.value || 'all';
      let visible = 0;
      let missingVisible = 0;
      let agentVisible = 0;
      for (const card of allKeyCards()) {
        const index = Number(card.dataset.keyCard);
        const key = keys[index];
        if (!key) continue;
        let show = true;
        if (activeFilter === 'used' && !(key.aliases || []).length) show = false;
        if (activeFilter === 'unused' && (key.aliases || []).length) show = false;
        if (activeFilter === 'agent' && !key.quality?.inAgent) show = false;
        if (activeFilter === 'issues' && !keyHasIssue(key)) show = false;
        if (type !== 'all' && keyTypeCategory(key.type) !== type) show = false;
        if (query && !searchTexts[index].includes(query)) show = false;
        card.hidden = !show;
        if (show) visible += 1;
      }
      for (const card of modal.querySelectorAll('[data-missing-card]')) {
        const index = Number(card.dataset.missingCard);
        let show = activeFilter === 'all' || activeFilter === 'issues';
        if (type !== 'all') show = false;
        if (query && !missingSearchTexts[index]?.includes(query)) show = false;
        card.hidden = !show;
        if (show) missingVisible += 1;
      }
      for (const row of modal.querySelectorAll('[data-agent-key]')) {
        const index = Number(row.dataset.agentKey);
        let show = activeFilter === 'all' || activeFilter === 'agent';
        if (type !== 'all' && keyTypeCategory(agentKeys[index]?.type) !== type) show = false;
        if (query && !agentSearchTexts[index]?.includes(query)) show = false;
        row.hidden = !show;
        if (show) agentVisible += 1;
      }
      const searching = Boolean(query || activeFilter !== 'all' || type !== 'all');
      const missingSection = modal.querySelector('[data-missing-section]');
      if (missingSection) missingSection.hidden = searching && missingVisible === 0;
      const agentSection = modal.querySelector('[data-agent-section]');
      if (agentSection) agentSection.hidden = searching && agentVisible === 0;
      if (noMatches) noMatches.hidden = visible !== 0 || missingVisible !== 0 || agentVisible !== 0;
    };

    for (let index = 0; index < keys.length; index += 1) refreshKeyCard(index);

    modal.addEventListener('click', (event) => {
      const copyKeyButton = event.target.closest('[data-copy-key]');
      if (copyKeyButton) {
        const key = keys[Number(copyKeyButton.dataset.copyKey)];
        if (key) copyText(key.publicKey, t('keys.publicCopied'));
        return;
      }
      const copyFpButton = event.target.closest('[data-copy-fp]');
      if (copyFpButton) {
        const key = keys[Number(copyFpButton.dataset.copyFp)];
        if (key) copyText(key.fingerprint, t('toast.copied'));
        return;
      }
      const copyFixButton = event.target.closest('[data-copy-fix]');
      if (copyFixButton) {
        copyText(copyFixButton.dataset.copyFix, t('toast.copied'));
        return;
      }
      const copyAgentButton = event.target.closest('[data-copy-agent]');
      if (copyAgentButton) {
        const item = agentKeys[Number(copyAgentButton.dataset.copyAgent)];
        if (item) copyText(item.publicKey, t('keys.publicCopied'));
        return;
      }
      const copyInstallButton = event.target.closest('[data-copy-install]');
      if (copyInstallButton) {
        const index = Number(copyInstallButton.dataset.copyInstall);
        const command = keyInstallCommand(keys[index], customTarget(index), home, configFile, customConfig);
        if (command) copyText(command, t('keys.installCopied'));
        return;
      }
      const copyFallbackButton = event.target.closest('[data-copy-fallback]');
      if (copyFallbackButton) {
        const index = Number(copyFallbackButton.dataset.copyFallback);
        const command = keyManualInstallCommand(keys[index], customTarget(index), home, configFile, customConfig);
        if (command) copyText(command, t('keys.install.fallbackCopied'));
        return;
      }
      const createPublicButton = event.target.closest('[data-create-public]');
      if (createPublicButton) {
        const entry = missingPublic[Number(createPublicButton.dataset.createPublic)];
        if (entry) {
          const fallback = keyCreatePublicCommand(entry, home);
          void keyActionWithFallback({
            action: 'create-public-key',
            privatePath: entry.privatePath,
            publicPath: entry.publicPath,
          }, fallback, t('keys.missing.createStarted'), {
            'ssh-keygen-missing': t('keys.action.sshKeygenMissing'),
            'shell-missing': t('keys.action.sshKeygenMissing'),
          });
        }
        return;
      }
      const copyCreateButton = event.target.closest('[data-copy-create-public]');
      if (copyCreateButton) {
        const entry = missingPublic[Number(copyCreateButton.dataset.copyCreatePublic)];
        if (entry) copyText(keyCreatePublicCommand(entry, home), t('keys.install.fallbackCopied'));
        return;
      }
      const installButton = event.target.closest('[data-install-key]');
      if (installButton) {
        const index = Number(installButton.dataset.installKey);
        const key = keys[index];
        const target = customTarget(index);
        if (key && target) {
          const fallback = keyManualInstallCommand(key, target, home, configFile, customConfig);
          void keyActionWithFallback({
            action: 'install-key',
            publicPath: key.publicPath,
            target,
            configFile,
          }, fallback, t('keys.install.directStarted'), {
            'ssh-copy-id-missing': t('keys.install.toolMissing'),
          });
        }
        return;
      }
      const assignButton = event.target.closest('[data-assign-host]');
      if (assignButton) {
        const index = Number(assignButton.dataset.assignHost);
        const key = keys[index];
        const host = hostsByAlias.get(customTarget(index));
        if (key && host) void assignKeyToHost(key, host);
        return;
      }
      const agentButton = event.target.closest('[data-add-agent]');
      if (agentButton) {
        const index = Number(agentButton.dataset.addAgent);
        const key = keys[index];
        if (key) {
          void keyActionWithFallback({
            action: 'add-to-agent',
            privatePath: key.privatePath,
          }, `ssh-add ${keyCommandPath(key.privatePath, home)}`, t('keys.agent.addStarted'), {
            'ssh-add-missing': t('keys.action.sshAddMissing'),
          });
        }
        return;
      }
      const filterButton = event.target.closest('[data-keys-filter]');
      if (filterButton) {
        activeFilter = filterButton.dataset.keysFilter;
        for (const button of modal.querySelectorAll('[data-keys-filter]')) button.classList.toggle('active', button === filterButton);
        applyKeyFilters();
        return;
      }
      const refreshButton = event.target.closest('[data-keys-refresh]');
      if (refreshButton) {
        void openKeys();
        return;
      }
      const folderButton = event.target.closest('[data-keys-open-folder]');
      if (folderButton) {
        if (window.desktop && typeof window.desktop.openPath === 'function') {
          window.desktop.openPath(data.sshDir).then((ok) => {
            if (!ok) toast(t('keys.openFolderFailed'), { kind: 'error' });
          }).catch(() => toast(t('keys.openFolderFailed'), { kind: 'error' }));
        }
        return;
      }
      const newButton = event.target.closest('[data-keys-new]');
      if (newButton) {
        openNewKeyModal(data);
      }
    });

    modal.addEventListener('input', (event) => {
      const customInput = event.target.closest('[data-key-custom-target]');
      if (customInput) {
        refreshKeyCard(Number(customInput.dataset.keyCustomTarget));
        return;
      }
      if (event.target.closest('[data-keys-search]')) applyKeyFilters();
    });

    modal.addEventListener('change', (event) => {
      const hostSelect = event.target.closest('[data-key-host]');
      if (hostSelect) {
        const index = Number(hostSelect.dataset.keyHost);
        refreshKeyCard(index);
        if (hostSelect.value === '__custom__') {
          const input = modal.querySelector(`[data-key-custom-target="${index}"]`);
          if (input) input.focus();
        }
        return;
      }
      if (event.target.closest('[data-keys-type]')) applyKeyFilters();
    });

    if (focusAlias) {
      const focus = modal.querySelector('.key-card.is-focus, .key-missing.is-focus');
      if (focus) setTimeout(() => focus.scrollIntoView({ block: 'center' }), 0);
    }
  }, { wide: true });
}

async function openKeys(options = {}) {
  if (!dom.keysBtn) return;
  dom.keysBtn.disabled = true;
  try {
    const data = await loadKeyData({ force: true });
    renderKeysModal(data, options);
  } catch (error) {
    handleApiError(error);
  } finally {
    dom.keysBtn.disabled = false;
  }
}

/* --------------------------------------------------------------- guide */

const GUIDE_SECTIONS = ['start', 'window', 'modes', 'hosts', 'checks', 'connect', 'config', 'keys', 'health', 'backups', 'safety', 'troubleshooting'];

function guideInlineHtml(text) {
  let html = esc(text);
  const code = [];
  html = html.replace(/`([^`]+)`/g, (_, value) => {
    code.push(value);
    return `\u0000${code.length - 1}\u0000`;
  });
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\u0000(\d+)\u0000/g, (_, index) => `<code>${code[Number(index)]}</code>`);
  return html;
}

function renderGuideMarkdown(text) {
  const out = [];
  let list = null;
  const closeList = () => {
    if (!list) return;
    out.push(`<${list.type}>${list.items.map((item) => `<li>${item}</li>`).join('')}</${list.type}>`);
    list = null;
  };
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    const bullet = /^-\s+(.+)$/.exec(line);
    const numbered = /^\d+[.)]\s+(.+)$/.exec(line);
    if (bullet) {
      if (!list || list.type !== 'ul') {
        closeList();
        list = { type: 'ul', items: [] };
      }
      list.items.push(guideInlineHtml(bullet[1]));
    } else if (numbered) {
      if (!list || list.type !== 'ol') {
        closeList();
        list = { type: 'ol', items: [] };
      }
      list.items.push(guideInlineHtml(numbered[1]));
    } else {
      closeList();
      out.push(`<p>${guideInlineHtml(line)}</p>`);
    }
  }
  closeList();
  return out.join('');
}

function openGuide() {
  const toc = GUIDE_SECTIONS
    .map((id) => `<button type="button" class="guide-toc-item" data-guide="${id}">${esc(t(`guide.sections.${id}.title`))}</button>`)
    .join('');
  const content = GUIDE_SECTIONS
    .map((id) => `<section class="guide-section" id="guide-${id}"><h4>${esc(t(`guide.sections.${id}.title`))}</h4>${renderGuideMarkdown(t(`guide.sections.${id}.body`))}</section>`)
    .join('');
  const close = t('guide.close');
  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico blue"><svg class="icon"><use href="#i-book"/></svg></div>
      <div><h3>${esc(t('guide.title'))}</h3><div class="modal-sub">${esc(t('guide.subtitle'))}</div></div>
      <button type="button" class="iconbtn guide-close" data-close="1" title="${esc(close)}" aria-label="${esc(close)}"><svg class="icon"><use href="#i-x"/></svg></button>
    </div>
    <div class="guide-layout">
      <nav class="guide-toc" aria-label="${esc(t('guide.tocLabel'))}">${toc}</nav>
      <div class="guide-content">${content}</div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn ghost" data-close="1">${esc(close)}</button>
    </div>
  </div>`;
  openModal(html, (modal) => {
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    modal.querySelectorAll('[data-guide]').forEach((button) => {
      button.addEventListener('click', () => {
        const target = modal.querySelector(`#guide-${button.dataset.guide}`);
        if (target) target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      });
    });
  }, { wide: true, guide: true });
}

/* ------------------------------------------------------------------ boot */

document.addEventListener('DOMContentLoaded', init);

async function init() {
  await loadLocales();
  cacheDom();
  applyLang();
  setupDesktop();
  applyTheme(S.theme, false);
  applyMode();
  bindEvents();
  renderSkeleton();
  try {
    await loadState();
    await ensureConfigLoaded();
    renderFrame();
  } catch (error) {
    renderFatal(error);
  }
  checkForUpdates({ manual: false });
  refreshKeysBadge();
  connectFileEvents();
  setInterval(pollFile, 9000);
  window.addEventListener('focus', () => {
    if ((S.data || S.config) && !S.scanning) pollFile();
  });
}

function cacheDom() {
  const ids = [
    'stats', 'banners', 'searchInput', 'searchClear', 'filters', 'sortSelect', 'scanBtn', 'scanBtnLabel',
    'listCount', 'selectAllBtn', 'scanBar', 'list', 'empty', 'emptyTitle', 'emptyBody', 'emptyClear',
    'footBackup', 'selbar', 'selCount', 'selClear', 'selDelete', 'modalLayer', 'modalHost', 'toasts',
    'fileChip', 'filePath', 'fileDot', 'backupCount', 'backupsBtn', 'refreshBtn', 'langBtn', 'searchbox',
    'viewTabs', 'hostsView', 'configView', 'configStats', 'configBanners', 'configSearchInput',
    'configSearchClear', 'configHint', 'configRawBtn', 'configAddBtn', 'configCount', 'configNote',
    'configList', 'configEmpty', 'configEmptyTitle', 'configEmptyBody', 'configEmptyAdd', 'configReadonly',
    'quitBtn', 'titlebar', 'titlebarView', 'viewTitle', 'viewSubtitle', 'viewEyebrow',
    'navHostsCount', 'navConfigCount', 'versionLabel', 'themeBtn', 'themeIcon',
    'winMin', 'winMax', 'winClose', 'winMaxIcon', 'updateBtn', 'updateBadge',
    'keysBtn', 'keysBadge', 'healthBtn', 'healthBadge', 'guideBtn', 'modeSwitch',
  ];
  for (const id of ids) dom[id] = document.getElementById(id);
}

function applyLang() {
  document.documentElement.lang = S.lang;
  document.documentElement.dir = S.lang === 'ar' ? 'rtl' : 'ltr';
  document.title = t('app.title');
  dom.langBtn.textContent = S.lang === 'ar' ? 'EN' : 'AR';
  dom.langBtn.title = t('actions.lang');
  dom.langBtn.setAttribute('aria-label', t('actions.lang'));
  $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  $$('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
  $$('[data-i18n-placeholder]').forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
  $$('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); });
  $$('[data-i18n-aria-label]').forEach((el) => el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel)));
  updateThemeButton();
  updateWindowLabels();
  updateDocumentTitle();
  if (S.data || S.config) renderAll();
  applyMode();
}

function applyMode() {
  const mode = S.mode === 'advanced' ? 'advanced' : 'simple';
  document.documentElement.dataset.mode = mode;
  if (!dom.modeSwitch) return;
  for (const button of dom.modeSwitch.querySelectorAll('[data-mode]')) {
    const active = button.dataset.mode === mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

function setMode(mode) {
  S.mode = mode === 'advanced' ? 'advanced' : 'simple';
  storage.set('kh-mode', S.mode);
  applyMode();
}

function bindEvents() {
  dom.langBtn.addEventListener('click', () => {
    S.lang = S.lang === 'ar' ? 'en' : 'ar';
    storage.set('kh-lang', S.lang);
    applyLang();
  });

  dom.refreshBtn.addEventListener('click', () => refreshAll());
  dom.quitBtn.addEventListener('click', () => openQuitConfirm());
  dom.themeBtn.addEventListener('click', () => applyTheme(S.theme === 'dark' ? 'light' : 'dark', true));
  if (dom.modeSwitch) {
    dom.modeSwitch.addEventListener('click', (event) => {
      const button = event.target.closest('[data-mode]');
      if (!button) return;
      setMode(button.dataset.mode);
    });
  }
  dom.backupsBtn.addEventListener('click', () => openBackups());
  if (dom.keysBtn) dom.keysBtn.addEventListener('click', () => openKeys());
  if (dom.healthBtn) dom.healthBtn.addEventListener('click', () => openHealth());
  if (dom.guideBtn) dom.guideBtn.addEventListener('click', () => openGuide());
  if (dom.updateBtn) dom.updateBtn.addEventListener('click', () => checkForUpdates({ manual: true }));
  dom.scanBtn.addEventListener('click', () => runScan());
  dom.fileChip.addEventListener('click', () => {
    const state = activeState();
    if (state) copyText(state.file.path, t('toast.copied'));
  });

  let searchTimer = null;
  let probeTimer = null;
  dom.searchInput.addEventListener('input', () => {
    const value = dom.searchInput.value;
    dom.searchClear.hidden = !value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      S.search = value;
      S.selected.clear();
      if (S.search.trim().length >= 2) {
        clearTimeout(probeTimer);
        probeTimer = setTimeout(() => probeHashed(S.search.trim()), 320);
      } else if (S.revealed.size) {
        S.revealed.clear();
        S.probeTerm = '';
      }
      renderList();
      renderFilters();
      renderSelection();
    }, 80);
  });
  dom.searchClear.addEventListener('click', () => {
    dom.searchInput.value = '';
    dom.searchClear.hidden = true;
    S.search = '';
    S.selected.clear();
    S.revealed.clear();
    S.probeTerm = '';
    clearTimeout(searchTimer);
    clearTimeout(probeTimer);
    renderList();
    renderFilters();
    renderSelection();
    dom.searchInput.focus();
  });

  dom.stats.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('[data-target]');
    if (!card) return;
    event.preventDefault();
    card.click();
  });

  dom.stats.addEventListener('click', (event) => {
    const card = event.target.closest('[data-target]');
    if (!card) return;
    S.filter = card.dataset.target;
    S.selected.clear();
    renderFilters();
    renderList();
    renderSelection();
  });

  dom.filters.addEventListener('click', (event) => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    S.filter = button.dataset.filter;
    S.selected.clear();
    renderFilters();
    renderList();
    renderSelection();
  });

  dom.sortSelect.addEventListener('change', () => {
    S.sort = dom.sortSelect.value;
    storage.set('kh-sort', S.sort);
    renderList();
  });

  dom.selectAllBtn.addEventListener('click', () => {
    const visible = visibleGroups().map((group) => group.id);
    const allSelected = visible.length > 0 && visible.every((id) => S.selected.has(id));
    for (const id of visible) {
      if (allSelected) S.selected.delete(id);
      else S.selected.add(id);
    }
    renderList();
    renderSelection();
  });

  dom.list.addEventListener('change', (event) => {
    const checkbox = event.target.closest('[data-check]');
    if (!checkbox) return;
    const card = checkbox.closest('.host');
    toggleSelection(card.dataset.id, checkbox.checked);
  });

  dom.list.addEventListener('click', (event) => {
    const card = event.target.closest('.host');
    if (!card) return;
    const group = S.byId.get(card.dataset.id);
    if (!group) return;
    const actionEl = event.target.closest('[data-act]');
    if (!actionEl) return;
    const action = actionEl.dataset.act;
    if (action === 'details') {
      toggleDetails(group, card);
    } else if (action === 'delete') {
      openDeleteConfirm([group]);
    } else if (action === 'copy-fp') {
      copyText(actionEl.dataset.fp, t('toast.copied'));
    } else if (action === 'delete-line') {
      openDeleteLineConfirm(group, Number(actionEl.dataset.line));
    } else if (action === 'connect') {
      connectWithSpec(groupConnectionSpec(group));
    } else if (action === 'copy-command') {
      const spec = groupConnectionSpec(group);
      if (spec) copyText(spec.command, t('toast.commandCopied'));
    } else if (action === 'review-key') {
      openKeyReview([group]);
    }
  });

  dom.selClear.addEventListener('click', () => {
    S.selected.clear();
    renderList();
    renderSelection();
  });
  dom.selDelete.addEventListener('click', () => {
    const groups = [...S.selected].map((id) => S.byId.get(id)).filter(Boolean);
    if (!groups.length) {
      toast(t('toast.nothing'), { kind: 'info' });
      return;
    }
    openDeleteConfirm(groups);
  });

  dom.banners.addEventListener('click', (event) => {
    const button = event.target.closest('[data-banner]');
    if (!button) return;
    const action = button.dataset.banner;
    if (handleUpdateBannerAction(action)) return;
    if (action === 'refresh') refreshAll();
    else if (action === 'review-changed') {
      openKeyReview();
    } else if (action === 'filter-unreachable') {
      S.filter = 'unreachable';
      ensureFilterAvailable();
      renderFilters();
      renderList();
      renderSelection();
    } else if (action === 'dismiss-scan') {
      S.scan.clear();
      ensureFilterAvailable();
      renderBanners();
      renderFilters();
      renderList();
    }
  });

  dom.scanBar.addEventListener('click', (event) => {
    if (event.target.closest('[data-scan="cancel"]')) {
      if (S.scanAbort) S.scanAbort.abort();
    }
  });

  dom.emptyClear.addEventListener('click', () => {
    dom.searchClear.click();
    S.filter = 'all';
    renderFilters();
    renderList();
  });

  dom.viewTabs.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-view]');
    if (tab) switchView(tab.dataset.view);
  });

  let configTimer = null;
  dom.configSearchInput.addEventListener('input', () => {
    const value = dom.configSearchInput.value;
    dom.configSearchClear.hidden = !value;
    clearTimeout(configTimer);
    configTimer = setTimeout(() => {
      S.configSearch = value;
      if (S.config) renderConfigList();
    }, 70);
  });
  dom.configSearchClear.addEventListener('click', () => {
    dom.configSearchInput.value = '';
    dom.configSearchClear.hidden = true;
    S.configSearch = '';
    clearTimeout(configTimer);
    if (S.config) renderConfigList();
    dom.configSearchInput.focus();
  });

  dom.configAddBtn.addEventListener('click', () => openConfigEditor(null));
  dom.configEmptyAdd.addEventListener('click', () => openConfigEditor(null));
  dom.configRawBtn.addEventListener('click', () => openRawConfig());

  dom.configBanners.addEventListener('click', (event) => {
    const button = event.target.closest('[data-banner]');
    if (!button) return;
    const action = button.dataset.banner;
    if (handleUpdateBannerAction(action)) return;
    if (action === 'refresh') refreshAll();
    else if (action === 'add') openConfigEditor(null);
  });

  dom.configList.addEventListener('click', (event) => {
    const card = event.target.closest('.cfgcard');
    if (!card || !S.config) return;
    const block = S.config.blocks.find((item) => item.id === card.dataset.id);
    if (!block) return;
    const actionEl = event.target.closest('[data-act]');
    if (!actionEl) return;
    const action = actionEl.dataset.act;
    if (action === 'cfg-details') {
      const open = card.classList.toggle('open');
      if (open) S.configOpen.add(block.id);
      else S.configOpen.delete(block.id);
      actionEl.setAttribute('aria-expanded', String(open));
      actionEl.title = t(open ? 'config.hideDetails' : 'config.details');
      const use = actionEl.querySelector('use');
      if (use) use.setAttribute('href', `#i-${open ? 'eye' : 'list'}`);
    } else if (action === 'cfg-edit') {
      openConfigEditor(block);
    } else if (action === 'cfg-delete') {
      openConfigDelete(block);
    } else if (action === 'cfg-connect') {
      connectWithSpec(blockConnectionSpec(block));
    } else if (action === 'cfg-copy-command') {
      const spec = blockConnectionSpec(block);
      if (spec) copyText(spec.command, t('toast.commandCopied'));
    } else if (action === 'cfg-effective') {
      openEffective(block);
    } else if (action === 'cfg-view-key') {
      const alias = (block.aliases || []).find((item) => item && !item.startsWith('!') && !/[*?]/.test(item));
      openKeys(alias ? { focusAlias: alias } : {});
    }
  });

  dom.modalLayer.addEventListener('click', (event) => {
    if (event.target.closest('[data-close]')) closeModal();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'F1') {
      event.preventDefault();
      if (dom.modalLayer.hidden) openGuide();
      return;
    }
    if (event.key === 'Escape') {
      if (!dom.modalLayer.hidden) {
        closeModal();
        return;
      }
      if (S.view === 'config') {
        if (S.configSearch) dom.configSearchClear.click();
      } else if (S.search) {
        dom.searchClear.click();
      }
      return;
    }
    if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const tag = (event.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (!dom.modalLayer.hidden) return;
      event.preventDefault();
      const input = S.view === 'config' ? dom.configSearchInput : dom.searchInput;
      input.focus();
      input.select();
    }
  });
}

/* -------------------------------------------------------------- state */

async function loadState(options = {}) {
  const state = await api('/api/state');
  applyState(state, options);
}

function applyState(state, { clearScan = true, keepSelection = true } = {}) {
  S.data = state;
  S.byId = new Map(state.groups.map((group) => [group.id, group]));
  for (const group of state.groups) {
    const hay = haystack(group);
    group._hay = hay.meta;
    group._fp = hay.fp;
  }

  if (clearScan) {
    S.scan.clear();
    S.revealed.clear();
    S.probeTerm = '';
  }
  if (!keepSelection) S.selected.clear();
  else for (const id of [...S.selected]) if (!S.byId.has(id)) S.selected.delete(id);
  for (const id of [...S.open]) if (!S.byId.has(id)) S.open.delete(id);
  if (state.meta && state.meta.canQuit) S.canQuit = true;
  S.external = false;
  ensureFilterAvailable();
  renderAll();
}

function ensureFilterAvailable() {
  if (!S.data) return;
  const available = new Set(['all', 'problems', 'shared', 'hashed', 'invalid']);
  if (S.data.stats.crossIpKeys > 0) available.add('dupip');
  if (S.scan.size) available.add('stale');
  if (unreachableCount() > 0) available.add('unreachable');
  if (!available.has(S.filter)) S.filter = 'all';
}

function activeTarget() {
  return S.view === 'config' ? 'config' : 'known_hosts';
}

function activeState() {
  return S.view === 'config' ? S.config : S.data;
}

async function refreshAll() {
  dom.refreshBtn.classList.add('spin');
  try {
    if (S.view === 'config') {
      S.configError = null;
      await loadConfigState();
    } else {
      await loadState();
    }
    toast(t('toast.refreshed'), { kind: 'info', timeout: 2200 });
  } catch (error) {
    if (S.view === 'config') {
      S.configError = error;
      renderConfigError(error);
    } else {
      handleApiError(error);
    }
  } finally {
    setTimeout(() => dom.refreshBtn.classList.remove('spin'), 500);
  }
}

async function pollFile({ auto = false } = {}) {
  if (!S.data || S.scanning || S.shuttingDown) return;
  if (!dom.modalLayer.hidden) return;
  if (document.visibilityState !== 'visible') return;
  const target = activeTarget();
  const state = activeState();
  if (!state) return;
  try {
    const info = await api(`/api/file?target=${target}`);
    const changed = info.exists !== state.file.exists || (info.exists && info.sha256 !== state.file.sha256);
    if (auto && changed) {
      if (target === 'config') {
        await loadConfigState();
        toast(t('toast.fileReloaded'), { kind: 'info', timeout: 2600 });
        return;
      }
      if (S.scan.size === 0) {
        await loadState();
        toast(t('toast.fileReloaded'), { kind: 'info', timeout: 2600 });
        return;
      }
    }
    if (target === 'config') {
      if (changed !== S.configExternal) {
        S.configExternal = changed;
        renderConfigBanners();
      }
    } else if (changed !== S.external) {
      S.external = changed;
      renderBanners();
    }
  } catch {
    /* polling is best effort */
  }
}

function connectFileEvents() {
  if (typeof EventSource !== 'function') return;
  if (S.events) S.events.close();
  const events = new EventSource('/api/events');
  events.addEventListener('files', (event) => {
    let payload = null;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    const targets = Array.isArray(payload?.targets) ? payload.targets : [];
    if (!targets.includes(activeTarget())) return;
    setTimeout(() => {
      if (S.scanning || !dom.modalLayer.hidden) {
        S.pendingFileCheck = true;
        return;
      }
      pollFile({ auto: true });
    }, 500);
  });
  S.events = events;
}

function checkPendingFileChange() {
  if (!S.pendingFileCheck || S.scanning || !dom.modalLayer.hidden) return;
  if (document.visibilityState !== 'visible') return;
  S.pendingFileCheck = false;
  pollFile({ auto: true });
}

/* -------------------------------------------------------------- render */

function renderSkeleton() {
  dom.listCount.textContent = t('common.loading');
  dom.list.innerHTML = Array.from({ length: 6 }, () => '<div class="skeleton"></div>').join('');
}

function renderFatal(error) {
  dom.listCount.textContent = '';
  dom.list.innerHTML = `<div class="empty">
    <div class="empty-ico"><svg class="icon"><use href="#i-alert"/></svg></div>
    <h2>${esc(t('error.load'))}</h2>
    <p>${esc(error.message || t('error.generic'))}</p>
    <button type="button" class="btn ghost" id="retryBtn">${esc(t('error.retry'))}</button>
  </div>`;
  dom.empty.hidden = true;
  const retry = document.getElementById('retryBtn');
  if (retry) retry.addEventListener('click', () => { renderSkeleton(); loadState().catch(renderFatal); });
}

function renderAll() {
  if (S.data) renderHostsAll();
  if (S.config) renderConfigAll();
  renderFrame();
}

function renderHostsAll() {
  if (!S.data) return;
  renderStats();
  renderBanners();
  renderFilters();
  renderSort();
  renderList();
  renderSelection();
  renderScanBar();
  updateScanButton();
}

function renderFrame() {
  dom.hostsView.hidden = S.view !== 'hosts';
  dom.configView.hidden = S.view !== 'config';
  for (const tab of dom.viewTabs.querySelectorAll('[data-view]')) {
    const active = tab.dataset.view === S.view;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  updateFileChip();
  renderFooter();
  dom.quitBtn.hidden = !S.canQuit;
  dom.selbar.hidden = S.view !== 'hosts' || S.selected.size === 0;

  const headingKey = S.view === 'config' ? 'view.config' : 'view.hosts';
  dom.viewTitle.textContent = t(`${headingKey}.title`);
  dom.viewSubtitle.textContent = t(`${headingKey}.subtitle`);
  dom.titlebarView.textContent = t(headingKey);
  dom.navHostsCount.textContent = S.data ? fmt(S.data.stats.servers) : '—';
  dom.navConfigCount.textContent = S.config ? fmt(S.config.stats.hosts) : '—';
  const state = activeState();
  dom.versionLabel.textContent = state && state.meta && state.meta.version ? `v${state.meta.version}` : 'v1.13.0';

  updateThemeButton();
  updateWindowLabels();
  updateDocumentTitle();
}

function updateDocumentTitle() {
  const label = t(S.view === 'config' ? 'view.config.title' : 'view.hosts.title');
  document.title = `${t('app.title')} — ${label}`;
}

function updateFileChip() {
  const state = activeState();
  if (!state) {
    dom.filePath.textContent = '…';
    dom.backupCount.textContent = '0';
    return;
  }
  const file = state.file;
  dom.filePath.textContent = shortPath(file.path);
  dom.fileChip.title = `${file.path}\n${bytes(file.size)} · ${t('file.updated')} ${fmtDate(file.mtimeMs)}${file.mode ? ` · ${file.mode}` : ''}\n${t('file.title')}`;
  dom.fileDot.className = 'statusdot' + (!file.exists ? ' is-bad' : !file.writable ? ' is-warn' : '');
  dom.backupCount.textContent = fmt(state.meta.backupsCount || 0);
}

function renderStats() {
  const stats = S.data.stats;
  const cards = [
    { icon: 'i-server', value: stats.servers, label: t('stats.servers'), hint: t('stats.serversHint') },
    { icon: 'i-key', value: stats.keys, label: t('stats.keys'), hint: t('stats.keysHint') },
    { icon: 'i-link', value: stats.crossIpKeys, label: t('stats.dupip'), hint: t('stats.dupipHint'), tone: 'warn', target: 'dupip' },
    { icon: 'i-lock', value: stats.hashed, label: t('stats.hashed'), hint: t('stats.hashedHint'), tone: 'blue', target: 'hashed' },
    { icon: 'i-alert', value: stats.invalid, label: t('stats.invalid'), hint: t('stats.invalidHint'), tone: 'danger', target: 'invalid' },
  ];
  dom.stats.innerHTML = cards.map((card) => {
    const clickable = card.target && card.value > 0;
    const hint = clickable ? `${card.hint} — ${t('stats.filterHint')}` : card.hint;
    return `
    <div class="stat ${card.value ? '' : 'is-zero'} ${clickable ? 'is-clickable' : ''}"
      ${card.tone ? ` data-tone="${card.tone}"` : ''}
      ${clickable ? ` data-target="${card.target}" role="button" tabindex="0"` : ''}
      title="${esc(hint)}">
      <div class="stat-ico"><svg class="icon"><use href="#${card.icon}"/></svg></div>
      <div class="stat-body">
        <div class="stat-num">${fmt(card.value)}</div>
        <div class="stat-lbl">${esc(card.label)}</div>
      </div>
    </div>`;
  }).join('');
}

function renderBanners() {
  const banners = [];
  const file = S.data.file;
  const update = updateBanner();
  if (update) banners.push(update);

  if (S.external) {
    banners.push({
      tone: 'warn',
      icon: 'i-refresh',
      text: t('banner.external'),
      actions: [{ label: t('banner.refresh'), action: 'refresh' }],
    });
  }
  if (!file.exists) {
    banners.push({ tone: 'danger', icon: 'i-alert', text: t('banner.missing', { path: `<span class="mono">${esc(file.path)}</span>` }) });
  } else if (!file.writable) {
    banners.push({ tone: 'warn', icon: 'i-lock', text: t('banner.readonly', { path: `<span class="mono">${esc(file.path)}</span>` }) });
  }

  if (S.scan.size && !S.scanning) {
    const results = [...S.scan.values()];
    const match = results.filter((r) => r.status === 'match').length;
    const changed = results.filter((r) => r.status === 'changed').length;
    const unreachable = results.filter((r) => r.status === 'unreachable').length;
    const failed = results.filter((r) => r.status === 'error').length;
    const dismiss = { label: t('banner.dismiss'), action: 'dismiss-scan' };
    if (changed > 0) {
      let text = t('banner.scanChanged', { n: `<b>${fmt(changed)}</b>` });
      if (unreachable > 0) text += ` ${t('banner.scanUnreachable', { n: fmt(unreachable) })}`;
      const actions = [{ label: t('banner.reviewChanged'), action: 'review-changed' }];
      if (unreachable > 0) actions.push({ label: t('banner.showUnreachable'), action: 'filter-unreachable' });
      actions.push(dismiss);
      banners.push({ tone: 'danger', icon: 'i-radar', text, actions });
    } else if (unreachable > 0) {
      banners.push({
        tone: 'warn',
        icon: 'i-radar',
        text: t('banner.scanUnreachableFound', { n: `<b>${fmt(unreachable)}</b>` }),
        actions: [{ label: t('banner.showUnreachable'), action: 'filter-unreachable' }, dismiss],
      });
    } else if (match > 0) {
      banners.push({ tone: 'success', icon: 'i-check', text: t('banner.scanAllGood', { n: fmt(match) }), actions: [dismiss] });
    } else if (failed > 0) {
      banners.push({ tone: 'warn', icon: 'i-alert', text: t('banner.scanAllFailed'), actions: [dismiss] });
    }
  }

  dom.banners.innerHTML = banners.map((banner) => `
    <div class="banner" data-tone="${banner.tone}">
      <svg class="icon"><use href="#i-${banner.icon}"/></svg>
      <div class="banner-text">${banner.text}</div>
      ${banner.actions && banner.actions.length ? `<div class="banner-actions">${banner.actions.map((action) => `<button type="button" class="btn ${action.primary ? 'primary' : 'ghost'}" data-banner="${action.action}">${esc(action.label)}</button>`).join('')}</div>` : ''}
    </div>`).join('');
}

function renderFilters() {
  if (!S.data) return;
  ensureFilterAvailable();
  const groups = S.data.groups;
  const counts = {
    all: groups.length,
    problems: groups.filter(isProblem).length,
    dupip: groups.filter((g) => g.dupIp).length,
    shared: groups.filter((g) => (g.shared || []).length > 0).length,
    hashed: groups.filter((g) => g.kind === 'hashed').length,
    invalid: groups.filter((g) => g.kind === 'invalid').length,
    stale: changedCount(),
    unreachable: unreachableCount(),
  };
  const items = ['all', 'problems'];
  if (counts.dupip) items.push('dupip');
  items.push('shared', 'hashed', 'invalid');
  if (S.scan.size) items.push('stale');
  if (counts.unreachable) items.push('unreachable');
  dom.filters.innerHTML = items.map((id) => `
    <button type="button" class="filter ${S.filter === id ? 'active' : ''}" data-filter="${id}" aria-pressed="${S.filter === id}">
      ${esc(t(`filter.${id}`))}<span class="count">${fmt(counts[id] ?? 0)}</span>
    </button>`).join('');
}

function renderSort() {
  const options = [
    ['name', t('sort.name')],
    ['keys', t('sort.keys')],
    ['shared', t('sort.shared')],
    ['lines', t('sort.lines')],
  ];
  dom.sortSelect.innerHTML = options.map(([value, label]) => `<option value="${value}" ${S.sort === value ? 'selected' : ''}>${esc(label)}</option>`).join('');
  dom.sortSelect.setAttribute('aria-label', t('sort.label'));
}

function renderFooter() {
  const state = activeState();
  if (!state) {
    dom.footBackup.textContent = '…';
    return;
  }
  dom.footBackup.innerHTML = t('footer.backup', { n: fmt(state.meta.backupsCount || 0), dir: `<span class="mono">${esc(shortPath(state.meta.backupDir))}</span>` });
}

function renderList() {
  if (!S.data) return;
  const groups = visibleGroups();
  S.cards.clear();
  dom.list.innerHTML = groups.map(groupHtml).join('');
  for (const el of dom.list.children) S.cards.set(el.dataset.id, el);

  const total = S.data.groups.length;
  const filtered = S.search || S.filter !== 'all';
  dom.listCount.innerHTML = filtered
    ? t('list.showing', { shown: `<b>${fmt(groups.length)}</b>`, total: fmt(total) })
    : t('list.countHosts', { n: `<b>${fmt(S.data.stats.servers)}</b>`, k: fmt(S.data.stats.keys) });

  const visibleIds = groups.map((g) => g.id);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => S.selected.has(id));
  dom.selectAllBtn.textContent = allSelected ? t('list.unselectAll') : t('list.selectAll');
  dom.selectAllBtn.hidden = groups.length === 0;

  dom.empty.hidden = groups.length !== 0;
  dom.list.hidden = groups.length === 0;
  if (!groups.length) renderEmpty(filtered);
  updateScanButton();
}

function renderEmpty(filtered) {
  dom.emptyTitle.textContent = filtered ? t('empty.filterTitle') : t('empty.noneTitle');
  dom.emptyBody.textContent = filtered ? t('empty.filterBody') : t('empty.noneBody');
  dom.emptyClear.hidden = !filtered;
}

function renderSelection() {
  const count = S.selected.size;
  dom.selbar.hidden = S.view !== 'hosts' || count === 0;
  dom.selCount.innerHTML = t('selection.count', { n: `<b>${fmt(count)}</b>` });
}

function renderScanBar() {
  if (!S.scanning) {
    dom.scanBar.hidden = true;
    dom.scanBar.innerHTML = '';
    return;
  }
  const percent = S.scanTotal ? Math.round((S.scanDone / S.scanTotal) * 100) : 0;
  dom.scanBar.hidden = false;
  dom.scanBar.innerHTML = `
    <div class="spinner"></div>
    <span>${esc(t('scan.running'))}</span>
    <div class="progress"><span style="width:${percent}%"></span></div>
    <span class="scan-pct">${fmt(S.scanDone)} / ${fmt(S.scanTotal)}</span>
    <button type="button" class="linkbtn" data-scan="cancel">${esc(t('scan.cancel'))}</button>`;
}

function updateScanButton() {
  const available = Boolean(S.data && S.data.meta.scanAvailable);
  const targets = scanTargets();
  const noTargets = !S.scanning && targets.length === 0;
  dom.scanBtn.disabled = !available || noTargets;
  dom.scanBtn.title = !available ? t('scan.unavailable') : noTargets ? t('scan.noHosts') : t('scan.button', { n: fmt(targets.length) });
  dom.scanBtnLabel.textContent = S.scanning ? t('scan.cancel') : t('scan.button', { n: fmt(targets.length) });
  dom.scanBtn.classList.toggle('is-scanning', S.scanning);
}


/* ------------------------------------------------------------ ssh config */

async function ensureConfigLoaded(force = false) {
  if (S.configLoading) return;
  if (S.config && !force) return;
  S.configLoading = true;
  S.configError = null;
  dom.configStats.innerHTML = '';
  dom.configBanners.innerHTML = '';
  dom.configReadonly.hidden = true;
  dom.configEmpty.hidden = true;
  dom.configCount.textContent = t('common.loading');
  dom.configList.hidden = false;
  dom.configList.innerHTML = Array.from({ length: 4 }, () => '<div class="skeleton"></div>').join('');
  try {
    await loadConfigState();
  } catch (error) {
    S.configError = error;
    renderConfigError(error);
  } finally {
    S.configLoading = false;
  }
}

async function loadConfigState() {
  const state = await api('/api/config');
  applyConfigState(state);
  return state;
}

function applyConfigState(state) {
  S.config = state;
  S.configExternal = false;
  S.configError = null;
  if (state.meta && state.meta.canQuit) S.canQuit = true;
  const ids = new Set(state.blocks.map((block) => block.id));
  for (const id of [...S.configOpen]) if (!ids.has(id)) S.configOpen.delete(id);
  renderAll();
}

function renderConfigError(error) {
  dom.configStats.innerHTML = '';
  dom.configBanners.innerHTML = '';
  dom.configCount.textContent = '';
  dom.configReadonly.hidden = true;
  dom.configEmpty.hidden = true;
  dom.configList.hidden = false;
  dom.configList.innerHTML = `<div class="empty">
    <div class="empty-ico"><svg class="icon"><use href="#i-alert"/></svg></div>
    <h2>${esc(t('config.loadError'))}</h2>
    <p>${esc(error && error.message ? error.message : t('error.generic'))}</p>
    <button type="button" class="btn ghost" id="configRetryBtn">${esc(t('config.retry'))}</button>
  </div>`;
  const retry = document.getElementById('configRetryBtn');
  if (retry) retry.addEventListener('click', () => ensureConfigLoaded(true));
}

function renderConfigAll() {
  if (!S.config) {
    if (S.configError) renderConfigError(S.configError);
    return;
  }
  renderConfigStats();
  renderConfigBanners();
  renderConfigList();
  renderConfigReadonly();
}

function renderConfigStats() {
  const stats = S.config.stats;
  const cards = [
    { icon: 'i-server', value: stats.hosts, label: t('config.stat.hosts') },
    { icon: 'i-list', value: stats.options, label: t('config.stat.options') },
    { icon: 'i-terminal', value: stats.globals, label: t('config.stat.globals') },
    { icon: 'i-file', value: stats.includes, label: t('config.stat.includes'), tone: 'blue' },
    { icon: 'i-lock', value: stats.matches, label: t('config.stat.matches'), tone: 'warn' },
  ];
  dom.configStats.innerHTML = cards.map((card) => `
    <div class="stat ${card.value ? '' : 'is-zero'}"${card.tone ? ` data-tone="${card.tone}"` : ''}>
      <div class="stat-ico"><svg class="icon"><use href="#${card.icon}"/></svg></div>
      <div class="stat-body">
        <div class="stat-num">${fmt(card.value)}</div>
        <div class="stat-lbl">${esc(card.label)}</div>
      </div>
    </div>`).join('');
}

function renderConfigBanners() {
  if (!S.config) {
    dom.configBanners.innerHTML = '';
    return;
  }
  const state = S.config;
  const banners = [];
  const update = updateBanner();
  if (update) banners.push(update);
  if (!state.file.exists) {
    banners.push({ tone: 'warn', icon: 'i-info', text: t('config.missing'), actions: [{ label: t('config.add'), action: 'add' }] });
  } else if (!state.file.writable) {
    banners.push({ tone: 'warn', icon: 'i-lock', text: t('config.readonlyWarn', { path: `<span class="mono">${esc(state.file.path)}</span>` }) });
  }
  if (S.configExternal) {
    banners.push({ tone: 'warn', icon: 'i-refresh', text: t('config.external'), actions: [{ label: t('banner.refresh'), action: 'refresh' }] });
  }
  if (state.stats.includes > 0 && state.stats.matches > 0) {
    banners.push({ tone: 'info', icon: 'i-info', text: t('config.hasIncludesMatches') });
  } else if (state.stats.includes > 0) {
    banners.push({ tone: 'info', icon: 'i-info', text: t('config.hasIncludes') });
  } else if (state.stats.matches > 0) {
    banners.push({ tone: 'info', icon: 'i-info', text: t('config.hasMatches') });
  }
  dom.configBanners.innerHTML = banners.map((banner) => `
    <div class="banner" data-tone="${banner.tone}">
      <svg class="icon"><use href="#i-${banner.icon}"/></svg>
      <div class="banner-text">${banner.text}</div>
      ${banner.actions && banner.actions.length ? `<div class="banner-actions">${banner.actions.map((action) => `<button type="button" class="btn ${action.primary ? 'primary' : 'ghost'}" data-banner="${action.action}">${esc(action.label)}</button>`).join('')}</div>` : ''}
    </div>`).join('');
}

function filteredConfigBlocks() {
  const query = normalize(S.configSearch).trim();
  const blocks = [...S.config.blocks];
  if (!query) return blocks.sort(compareConfigBlocks);
  const terms = query.split(/\s+/).filter(Boolean);
  return blocks
    .filter((block) => {
      const hay = normalize([
        block.aliases.join(' '), block.hostName, block.user, block.port,
        block.identityFile, block.extra, block.raw,
      ].join(' '));
      return terms.every((term) => hay.includes(term));
    })
    .sort(compareConfigBlocks);
}

function compareConfigBlocks(a, b) {
  const wildcard = (block) => (block.wildcard ? 1 : 0);
  return wildcard(a) - wildcard(b) || collator.compare(a.aliases[0] || '', b.aliases[0] || '');
}

function initialsForText(value) {
  const text = String(value || '?');
  if (/^\d/.test(text)) {
    const parts = text.replace(/^\[/, '').split(/[.:]/).filter(Boolean);
    return parts.pop().slice(0, 3) || '#';
  }
  return text.charAt(0).toUpperCase();
}

function configCardHtml(block) {
  const open = S.configOpen.has(block.id);
  const main = block.aliases[0] || 'Host';
  const extraAliases = block.aliases.slice(1);
  const extraLines = String(block.extra || '').split('\n').filter((line) => line.trim());
  const connection = blockConnectionSpec(block);
  return `<article class="cfgcard ${block.wildcard ? 'is-wildcard' : ''} ${open ? 'open' : ''}" data-id="${esc(block.id)}">
    <div class="avatar" style="--hue:${hueFor(main)}" aria-hidden="true">${esc(initialsForText(main))}</div>
    <div class="body">
      <div class="head">
        <h2 class="name mono">${esc(main)}</h2>
        ${extraAliases.map((alias) => `<span class="tag accent alias">${esc(alias)}</span>`).join('')}
        <span class="tag host-tag">Host</span>
        ${block.wildcard ? `<span class="tag warn">${esc(t('config.wildcard'))}</span>` : ''}
      </div>
      <div class="cfg-tags">
        ${block.hostName
          ? `<span class="tag blue value mono"><svg class="icon"><use href="#i-globe"/></svg>${esc(block.hostName)}</span>`
          : `<span class="tag value">${esc(t('config.noHostName'))}</span>`}
        ${block.user ? `<span class="tag value"><svg class="icon"><use href="#i-user"/></svg>${esc(block.user)}</span>` : ''}
        ${block.port ? `<span class="tag value mono">:${esc(block.port)}</span>` : ''}
        ${block.identityFile ? `<span class="tag value mono" title="${esc(block.identityFile)}"><svg class="icon"><use href="#i-key"/></svg>${esc(block.identityFile)}</span>` : ''}
        <span class="tag value advanced-only">${esc(block.optionCount === 1 ? t('config.optionOne') : t('config.options', { n: fmt(block.optionCount) }))}</span>
      </div>
      ${extraLines.length ? `<div class="cfg-extra advanced-only">${esc(extraLines[0])}${extraLines.length > 1 ? ` <b>+${fmt(extraLines.length - 1)}</b>` : ''}</div>` : ''}
      <div class="details advanced-only">
        <div class="cfg-detail-meta">${esc(t('config.lineRange', { from: fmt(block.startLine), to: fmt(block.endLine) }))}</div>
        <pre class="ro-block">${esc(block.raw)}</pre>
      </div>
    </div>
    <div class="actions">
      ${connectButtonsHtml(connection, 'cfg-connect', 'cfg-copy-command')}
      ${block.identityFile ? `<button type="button" class="iconbtn advanced-only" data-act="cfg-view-key" title="${esc(t('keys.viewForKey'))}" aria-label="${esc(t('keys.viewForKey'))}"><svg class="icon"><use href="#i-key"/></svg></button>` : ''}
      ${connection ? `<button type="button" class="iconbtn advanced-only" data-act="cfg-effective" title="${esc(t('config.effective'))}" aria-label="${esc(t('config.effective'))}"><svg class="icon"><use href="#i-sliders"/></svg></button>` : ''}
      <button type="button" class="iconbtn advanced-only" data-act="cfg-details" title="${esc(t(open ? 'config.hideDetails' : 'config.details'))}" aria-expanded="${open}"><svg class="icon"><use href="#i-${open ? 'eye' : 'list'}"/></svg></button>
      <button type="button" class="iconbtn" data-act="cfg-edit" title="${esc(t('config.edit'))}"><svg class="icon"><use href="#i-edit"/></svg></button>
      <button type="button" class="btn danger-ghost" data-act="cfg-delete">
        <svg class="icon"><use href="#i-trash"/></svg><span>${esc(t('config.delete'))}</span>
      </button>
    </div>
  </article>`;
}

function renderConfigList() {
  if (!S.config) return;
  const blocks = filteredConfigBlocks();
  dom.configList.innerHTML = blocks.map(configCardHtml).join('');
  const total = S.config.blocks.length;
  const searching = Boolean(S.configSearch.trim());
  dom.configCount.innerHTML = searching
    ? t('config.countShowing', { n: `<b>${fmt(blocks.length)}</b>`, m: fmt(total) })
    : t('config.count', { n: `<b>${fmt(total)}</b>`, o: fmt(S.config.stats.options) });
  dom.configNote.textContent = t('config.note');
  dom.configHint.innerHTML = `<svg class="icon"><use href="#i-info"/></svg><span>${esc(t('config.hint'))}</span>`;
  dom.configEmpty.hidden = blocks.length !== 0;
  dom.configList.hidden = blocks.length === 0;
  if (!blocks.length) {
    dom.configEmptyTitle.textContent = searching ? t('config.noResultsTitle') : t('config.emptyTitle');
    dom.configEmptyBody.textContent = searching ? t('config.noResultsBody') : t('config.emptyBody');
  }
}

function renderConfigReadonly() {
  const config = S.config;
  const parts = [];
  if (config.globals.length) {
    parts.push(`<div class="ro-group">
      <h4>${esc(t('config.globals'))}</h4>
      <table class="ro-table"><tbody>${config.globals.map((item) => `<tr><td>${item.line}</td><td><code>${esc(item.name)} ${esc(item.value)}</code></td></tr>`).join('')}</tbody></table>
    </div>`);
  }
  if (config.includes.length) {
    parts.push(`<div class="ro-group">
      <h4>${esc(t('config.includes'))}</h4>
      <table class="ro-table"><tbody>${config.includes.map((item) => `<tr><td>${item.line}</td><td><code>Include ${esc(item.patterns.join(' '))}</code></td></tr>`).join('')}</tbody></table>
    </div>`);
  }
  for (const match of config.matches) {
    parts.push(`<div class="ro-group">
      <h4>Match ${esc(match.condition)}</h4>
      <pre class="ro-block">${esc(match.raw)}</pre>
    </div>`);
  }
  if (!parts.length) {
    dom.configReadonly.hidden = true;
    dom.configReadonly.innerHTML = '';
    return;
  }
  const count = config.globals.length + config.includes.length + config.matches.length;
  dom.configReadonly.hidden = false;
  dom.configReadonly.innerHTML = `<details class="readonly-panel">
    <summary>
      <svg class="icon"><use href="#i-info"/></svg>
      <span>${esc(t('config.readonlyTitle'))}</span>
      <span class="count">${fmt(count)}</span>
      <svg class="icon chev"><use href="#i-chevron"/></svg>
    </summary>
    <div class="readonly-body">
      <p class="ro-empty">${esc(t('config.readonlyNote'))}</p>
      ${parts.join('')}
    </div>
  </details>`;
}

function previewConfigBlock(data) {
  const aliases = String(data.aliases || '').trim() || '…';
  const lines = [`Host ${aliases}`];
  if (String(data.hostName || '').trim()) lines.push(`    HostName ${String(data.hostName).trim()}`);
  if (String(data.user || '').trim()) lines.push(`    User ${String(data.user).trim()}`);
  if (String(data.port || '').trim()) lines.push(`    Port ${String(data.port).trim()}`);
  if (String(data.identityFile || '').trim()) lines.push(`    IdentityFile ${String(data.identityFile).trim()}`);
  for (const line of String(data.extra || '').replace(/\r\n/g, '\n').split('\n')) {
    if (!line.trim()) continue;
    lines.push(`    ${line.trim()}`);
  }
  return lines.join('\n');
}

function readConfigForm(form) {
  const data = new FormData(form);
  return {
    aliases: String(data.get('aliases') || ''),
    hostName: String(data.get('hostName') || ''),
    user: String(data.get('user') || ''),
    port: String(data.get('port') || ''),
    identityFile: String(data.get('identityFile') || ''),
    extra: String(data.get('extra') || ''),
  };
}

function configFormErrorMessage(error) {
  if (error.code === 'duplicate-alias') return t('config.error.duplicate', { alias: (error.details && error.details.alias) || '' });
  if (error.code === 'invalid-port') return t('config.error.port');
  if (error.code === 'reserved-directive') return t('config.error.reserved');
  if (error.code === 'invalid-identity-file') return t('config.error.identity');
  if (error.code === 'invalid-hostname') return t('config.error.hostname');
  if (error.code === 'invalid-user') return t('config.error.user');
  if (error.code === 'read-only') return t('config.error.readonly');
  if (error.code === 'missing-block') return t('config.error.missingBlock');
  if (error.code === 'alias-required' || error.code === 'invalid-alias' || error.code === 'too-many-aliases') return t('config.error.alias');
  if (error.status === 409) return t('error.stale');
  return error.message || t('config.error.generic');
}

function identityHome(data = S.keyData) {
  return (data && (data.home || data.shellHome)) || '';
}

function identityPickerOptions(data = S.keyData) {
  const options = [];
  const seen = new Set();
  const add = (entry, missingPublic) => {
    const privatePath = String((entry && entry.privatePath) || '');
    if (!privatePath || seen.has(privatePath)) return;
    if (!missingPublic && entry.privateExists === false) return;
    seen.add(privatePath);
    options.push({
      value: String(entry.identityFile || privatePath),
      privatePath,
      type: missingPublic ? '' : String(entry.type || ''),
      bits: missingPublic ? null : entry.bits,
      comment: missingPublic ? '' : String(entry.comment || ''),
      aliases: Array.isArray(entry.aliases) ? entry.aliases : [],
      missingPublic: Boolean(missingPublic),
      fingerprint: missingPublic ? '' : String(entry.fingerprint || ''),
    });
  };
  for (const key of (data && data.keys) || []) add(key, false);
  for (const entry of (data && data.missingPublic) || []) add(entry, true);
  return options;
}

function identityOptionText(option) {
  const parts = [];
  if (option.missingPublic) {
    parts.push(t('config.identity.missingPublic'));
  } else {
    const type = typeLabel(option.type);
    if (type) parts.push(option.bits ? `${type} ${option.bits}` : type);
    if (option.comment) parts.push(option.comment);
  }
  parts.push(option.aliases.length
    ? t('config.identity.usedBy', { aliases: option.aliases.join(', ') })
    : t('config.identity.unused'));
  return parts.join(' · ');
}

function resolveIdentityInput(raw, home) {
  let text = String(raw || '').trim();
  const root = String(home || '').replace(/\/+$/, '');
  if (!text) return '';
  if (text === '~' || text.startsWith('~/')) {
    if (root) text = expandHomeInput(text, root);
  } else if (root && text.startsWith('%d/')) {
    text = `${root}/${text.slice(3)}`;
  } else if (root) {
    text = text.replace(/%d/g, root);
  }
  if (/%[A-Za-z]/.test(text)) return '';
  text = text.replace(/\/+$/, '');
  if (text.endsWith('.pub')) text = text.slice(0, -4);
  return text;
}

function findIdentityOption(options, raw, home) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const resolved = resolveIdentityInput(text, home);
  return options.find((option) => option.value === text
    || option.privatePath === text
    || (resolved && option.privatePath === resolved)) || null;
}

function openConfigEditor(block) {
  const isEdit = Boolean(block);
  const host = block
    ? { ...block, aliases: Array.isArray(block.aliases) ? block.aliases.join(' ') : block.aliases }
    : { aliases: '', hostName: '', user: '', port: '', identityFile: '', extra: '' };
  const html = `<div class="modal form-modal">
    <div class="modal-head">
      <div class="modal-ico blue"><svg class="icon"><use href="#i-${isEdit ? 'edit' : 'plus'}"/></svg></div>
      <div>
        <h3>${esc(t(isEdit ? 'config.editTitle' : 'config.createTitle'))}</h3>
        <div class="modal-sub">${esc(t(isEdit ? 'config.editSub' : 'config.createSub'))}</div>
      </div>
    </div>
    <form id="configForm" autocomplete="off">
      <div class="form-grid">
        <div class="field full">
          <label>${esc(t('config.field.aliases'))}<span>${esc(t('config.field.aliasesHint'))}</span></label>
          <input name="aliases" class="mono" value="${esc(host.aliases)}" placeholder="nas storage" data-autofocus>
        </div>
        <div class="field full">
          <label>${esc(t('config.field.hostName'))}<span>${esc(t('config.field.hostNameHint'))}</span></label>
          <input name="hostName" class="mono" value="${esc(host.hostName)}" placeholder="192.168.1.20">
        </div>
        <div class="field">
          <label>${esc(t('config.field.user'))}<span>${esc(t('config.field.userHint'))}</span></label>
          <input name="user" class="mono" value="${esc(host.user)}" placeholder="root">
        </div>
        <div class="field">
          <label>${esc(t('config.field.port'))}<span>${esc(t('config.field.portHint'))}</span></label>
          <input name="port" inputmode="numeric" value="${esc(host.port)}" placeholder="22">
        </div>
        <div class="field full identity-field">
          <label>${esc(t('config.field.identityFile'))}<span>${esc(t('config.field.identityFileHint'))}</span></label>
          <div class="identity-row">
            <input name="identityFile" class="mono" value="${esc(host.identityFile)}" placeholder="~/.ssh/id_ed25519">
            <button type="button" class="btn ghost identity-toggle" data-identity-toggle aria-expanded="false" aria-controls="identityPicker">
              <svg class="icon"><use href="#i-key"/></svg>
              <span data-identity-toggle-label>${esc(t('config.identity.choose'))}</span>
            </button>
          </div>
          <div class="identity-match" data-identity-match aria-live="polite" hidden></div>
          <div class="identity-picker" id="identityPicker" data-identity-picker hidden>
            <div class="identity-picker-head">
              <span data-identity-heading></span>
              <span class="identity-picker-hint">${esc(t('config.identity.hint'))}</span>
            </div>
            <div class="identity-picker-list" data-identity-list></div>
          </div>
        </div>
        <div class="field full">
          <label>${esc(t('config.field.extra'))}<span>${esc(t('config.field.extraHint'))}</span></label>
          <textarea name="extra" placeholder="ProxyJump bastion">${esc(host.extra)}</textarea>
        </div>
      </div>
      <div class="preview-label"><span>${esc(t('config.preview'))}</span><span>${esc(t('config.previewNote'))}</span></div>
      <pre class="cfg-preview" id="configPreview"></pre>
      <div class="form-error" id="configFormError" hidden></div>
      <div class="form-note"><svg class="icon"><use href="#i-shield"/></svg><span>${esc(t('config.formNote'))}</span></div>
      <div class="modal-foot">
        <button type="button" class="btn ghost" data-close="1">${esc(t('config.cancel'))}</button>
        <button type="submit" class="btn primary" id="configSaveBtn">${esc(t('config.save'))}</button>
      </div>
    </form>
  </div>`;

  openModal(html, (modal) => {
    const form = modal.querySelector('#configForm');
    const preview = modal.querySelector('#configPreview');
    const errorBox = modal.querySelector('#configFormError');
    const saveBtn = modal.querySelector('#configSaveBtn');
    const aliasesInput = form.querySelector('[name="aliases"]');
    const identityInput = form.querySelector('[name="identityFile"]');
    const identityToggle = form.querySelector('[data-identity-toggle]');
    const identityPicker = form.querySelector('[data-identity-picker]');
    const identityList = form.querySelector('[data-identity-list]');
    const identityHeading = form.querySelector('[data-identity-heading]');
    const identityMatch = form.querySelector('[data-identity-match]');
    let identityOptions = [];

    const setIdentityPickerOpen = (open) => {
      identityPicker.hidden = !open;
      identityToggle.setAttribute('aria-expanded', String(open));
      const label = identityToggle.querySelector('[data-identity-toggle-label]');
      if (label) label.textContent = t(open ? 'config.identity.hide' : 'config.identity.choose');
    };

    const updateIdentityMatch = () => {
      const found = findIdentityOption(identityOptions, identityInput.value, identityHome());
      for (const button of identityList.querySelectorAll('[data-identity-option]')) {
        const option = identityOptions[Number(button.dataset.identityOption)];
        const active = option === found;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', String(active));
      }
      if (!found) {
        identityMatch.hidden = true;
        identityMatch.innerHTML = '';
        return;
      }
      identityMatch.hidden = false;
      identityMatch.title = found.fingerprint || '';
      identityMatch.innerHTML = `<svg class="icon"><use href="#i-key"/></svg><span>${esc(identityOptionText(found))}</span>`;
    };

    const renderIdentityOptions = (data) => {
      identityOptions = identityPickerOptions(data || S.keyData);
      identityHeading.textContent = t('config.identity.title', { n: fmt(identityOptions.length) });
      const matched = findIdentityOption(identityOptions, identityInput.value, identityHome());
      identityList.innerHTML = identityOptions.length
        ? identityOptions.map((option, index) => {
            const active = option === matched;
            return `<button type="button" class="identity-option${active ? ' is-active' : ''}" data-identity-option="${index}" aria-pressed="${active}" title="${esc(option.fingerprint || option.privatePath)}">
              <svg class="icon"><use href="#i-key"/></svg>
              <span class="identity-option-text">
                <span class="identity-option-path mono">${esc(option.value)}</span>
                <span class="identity-option-meta">${esc(identityOptionText(option))}</span>
              </span>
            </button>`;
          }).join('')
        : `<p class="identity-empty">${esc(t('config.identity.empty'))}</p>`;
      updateIdentityMatch();
    };

    identityToggle.addEventListener('click', () => {
      setIdentityPickerOpen(identityPicker.hidden);
    });
    identityList.addEventListener('click', (event) => {
      const button = event.target.closest('[data-identity-option]');
      if (!button) return;
      const option = identityOptions[Number(button.dataset.identityOption)];
      if (!option) return;
      identityInput.value = option.value;
      identityInput.dispatchEvent(new Event('input', { bubbles: true }));
      setIdentityPickerOpen(false);
      identityInput.focus();
    });
    identityInput.addEventListener('input', updateIdentityMatch);

    if (S.keyData) renderIdentityOptions(S.keyData);
    else identityList.innerHTML = `<p class="identity-empty">${esc(t('config.identity.loading'))}</p>`;
    if (!String(host.identityFile || '').trim()) setIdentityPickerOpen(true);
    loadKeyData({ force: true }).then((data) => {
      if (!form.isConnected) return;
      renderIdentityOptions(data);
    }).catch(() => {
      if (!form.isConnected || identityOptions.length) return;
      identityHeading.textContent = '';
      identityList.innerHTML = `<p class="identity-empty">${esc(t('config.identity.error'))}</p>`;
      updateIdentityMatch();
    });

    const updatePreview = () => {
      preview.textContent = previewConfigBlock(readConfigForm(form));
    };
    form.addEventListener('input', updatePreview);
    updatePreview();
    requestAnimationFrame(() => aliasesInput.focus());

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorBox.hidden = true;
      const data = readConfigForm(form);
      if (!data.aliases.trim()) {
        errorBox.textContent = t('config.error.alias');
        errorBox.hidden = false;
        errorBox.scrollIntoView({ block: 'nearest' });
        aliasesInput.focus();
        return;
      }
      if (data.port.trim() && (!/^\d+$/.test(data.port.trim()) || Number(data.port) < 1 || Number(data.port) > 65535)) {
        errorBox.textContent = t('config.error.port');
        errorBox.hidden = false;
        errorBox.scrollIntoView({ block: 'nearest' });
        form.querySelector('[name="port"]').focus();
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = t('config.saving');
      try {
        const response = await api('/api/config/host', {
          method: 'POST',
          body: JSON.stringify({
            expectedSha256: S.config ? S.config.file.sha256 : null,
            action: isEdit ? 'update' : 'create',
            blockId: isEdit ? block.id : null,
            host: data,
          }),
        });
        const name = data.aliases.trim().split(/\s+/)[0];
        closeModal();
        applyConfigState(response.state);
        let message = t('config.saved', { name });
        if (response.insertReason === 'before-wildcard') {
          message += ` ${t('config.savedBeforeWildcard')}`;
        } else if (response.insertReason === 'before-match') {
          message += ` ${t('config.savedBeforeMatch')}`;
        }
        toast(message, {
          kind: 'success',
          timeout: 12000,
          action: response.backup ? {
            label: t('config.undo'),
            onClick: () => {
              if (!S.config || S.config.file.sha256 !== response.state.file.sha256) {
                toast(t('error.stale'), { kind: 'error' });
                return;
              }
              restoreBackup(response.backup.name, 'config');
            },
          } : null,
        });
      } catch (error) {
        saveBtn.disabled = false;
        saveBtn.textContent = t('config.save');
        errorBox.textContent = configFormErrorMessage(error);
        errorBox.hidden = false;
        errorBox.scrollIntoView({ block: 'nearest' });
        if (error.status === 409) {
          S.configExternal = true;
          renderConfigBanners();
        }
      }
    });
  }, { wide: true });
}

function openConfigDelete(block) {
  const name = block.aliases.join(' ') || 'Host';
  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico"><svg class="icon"><use href="#i-trash"/></svg></div>
      <div><h3>${esc(t('config.deleteTitle'))}</h3><div class="modal-sub">${esc(t('config.lineRange', { from: fmt(block.startLine), to: fmt(block.endLine) }))}</div></div>
    </div>
    <div class="modal-body">
      <p>${t('config.deleteLead', { name: `<b>${esc(name)}</b>`, from: `<b>${fmt(block.startLine)}</b>`, to: `<b>${fmt(block.endLine)}</b>` })}</p>
      <div class="modal-list"><span class="tag">${esc(name)}</span></div>
      <div class="modal-note"><svg class="icon"><use href="#i-shield"/></svg><span>${esc(t('config.deleteNote'))}</span></div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn ghost" data-close="1" data-autofocus>${esc(t('config.cancel'))}</button>
      <button type="button" class="btn danger" data-confirm>${esc(t('config.deleteConfirm'))}</button>
    </div>
  </div>`;
  openModal(html, (modal) => {
    const confirm = modal.querySelector('[data-confirm]');
    confirm.addEventListener('click', async () => {
      confirm.disabled = true;
      try {
        const response = await api('/api/config/host', {
          method: 'POST',
          body: JSON.stringify({
            expectedSha256: S.config.file.sha256,
            action: 'delete',
            blockId: block.id,
          }),
        });
        closeModal();
        applyConfigState(response.state);
        toast(t('config.deleted', { name }), {
          kind: 'success',
          timeout: 12000,
          action: response.backup ? {
            label: t('config.undo'),
            onClick: () => {
              if (!S.config || S.config.file.sha256 !== response.state.file.sha256) {
                toast(t('error.stale'), { kind: 'error' });
                return;
              }
              restoreBackup(response.backup.name, 'config');
            },
          } : null,
        });
      } catch (error) {
        confirm.disabled = false;
        toast(configFormErrorMessage(error), { kind: 'error' });
        if (error.status === 409) {
          S.configExternal = true;
          renderConfigBanners();
        }
      }
    });
  });
}

function openRawConfig() {
  if (!S.config) return;
  const raw = S.config.raw || '';
  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico blue"><svg class="icon"><use href="#i-file"/></svg></div>
      <div><h3>${esc(t('config.rawTitle'))}</h3><div class="modal-sub mono">${esc(shortPath(S.config.file.path))}</div></div>
    </div>
    <div class="modal-body">
      ${raw ? `<pre class="rawconfig">${esc(raw)}</pre>` : `<p class="raw-empty">${esc(t('config.rawEmpty'))}</p>`}
      <div class="modal-note info"><svg class="icon"><use href="#i-info"/></svg><span>${esc(t('config.rawNote'))}</span></div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn ghost" id="rawCopyBtn"><svg class="icon"><use href="#i-copy"/></svg>${esc(t('config.copyRaw'))}</button>
      <button type="button" class="btn ghost" data-close="1" data-autofocus>${esc(t('modal.backups.close'))}</button>
    </div>
  </div>`;
  openModal(html, (modal) => {
    const copy = modal.querySelector('#rawCopyBtn');
    if (copy) copy.addEventListener('click', () => copyText(raw, t('toast.copied')));
  }, { wide: true });
}

async function openEffective(block) {
  if (!block) return;
  if (block.wildcard) {
    toast(t('effective.noAlias'), { kind: 'info' });
    return;
  }
  const alias = (block.aliases || []).find((item) => !item.startsWith('!') && !/[*?]/.test(item) && isSafeConnectTarget(item));
  if (!alias) {
    toast(t('effective.noAlias'), { kind: 'info' });
    return;
  }

  let data;
  try {
    data = await api('/api/ssh/effective', { method: 'POST', body: JSON.stringify({ alias }) });
  } catch (error) {
    toast(error.code === 'ssh-missing' ? t('effective.sshMissing') : t('effective.failed'), { kind: 'error' });
    return;
  }

  const options = Array.isArray(data.options) ? data.options : [];
  const resolved = data.resolved || {};
  const host = resolved.hostname || alias;
  const port = resolved.port || '22';
  const canProbe = isSafeConnectTarget(host)
    && Number.isInteger(Number(port))
    && Number(port) >= 1
    && Number(port) <= 65535;
  const chips = [
    [t('effective.hostname'), resolved.hostname],
    [t('effective.user'), resolved.user],
    [t('effective.port'), resolved.port],
    [t('effective.proxyjump'), resolved.proxyjump],
    [t('effective.identity'), resolved.identityFile],
  ].filter(([, value]) => value);
  const chipHtml = chips.map(([label, value]) => `<span class="effective-chip"><span>${esc(label)}</span><b class="mono">${esc(value)}</b></span>`).join('');
  const rows = options.map((option) => `<div class="effective-row"><span class="effective-key">${esc(option.key)}</span><span class="effective-value">${esc(option.value || '—')}</span></div>`).join('');

  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico blue"><svg class="icon"><use href="#i-sliders"/></svg></div>
      <div><h3>${esc(t('effective.title', { alias }))}</h3><div class="modal-sub">${esc(t('effective.sub'))}</div></div>
    </div>
    <div class="modal-body">
      ${chipHtml ? `<div class="effective-summary">${chipHtml}</div>` : ''}
      <div class="effective-list">${rows || `<p>${esc(t('effective.empty'))}</p>`}</div>
      <div class="effective-test">
        <button type="button" class="btn ghost" id="tcpTestBtn" ${canProbe ? '' : 'disabled'} title="${esc(canProbe ? '' : t('effective.noHost'))}">
          <svg class="icon"><use href="#i-radar"/></svg><span id="tcpTestLabel">${esc(t('effective.testTcp'))}</span>
        </button>
        <div class="tcp-result" id="tcpResult" hidden></div>
      </div>
      <div class="modal-note info"><svg class="icon"><use href="#i-info"/></svg><span>${esc(t('effective.tcpNote'))}</span></div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn ghost" data-close="1" data-autofocus>${esc(t('modal.backups.close'))}</button>
    </div>
  </div>`;

  openModal(html, (modal) => {
    const test = modal.querySelector('#tcpTestBtn');
    const label = modal.querySelector('#tcpTestLabel');
    const result = modal.querySelector('#tcpResult');
    if (!test || !label || !result) return;
    test.addEventListener('click', async () => {
      test.disabled = true;
      label.textContent = t('effective.testing');
      result.hidden = true;
      try {
        const response = await api('/api/ssh/tcp-check', {
          method: 'POST',
          body: JSON.stringify({ host, port }),
        });
        const message = response.reachable
          ? t('effective.tcpOk', { host, port, ms: fmt(response.ms) })
          : t('effective.tcpFailed', { host, port, error: response.error || t('effective.unknownError') });
        result.className = `tcp-result ${response.reachable ? 'is-ok' : 'is-fail'}`;
        result.innerHTML = `<svg class="icon"><use href="#i-${response.reachable ? 'check' : 'alert'}"/></svg><span>${esc(message)}</span>`;
      } catch (error) {
        result.className = 'tcp-result is-fail';
        result.innerHTML = `<svg class="icon"><use href="#i-alert"/></svg><span>${esc(t('effective.tcpFailed', { host, port, error: error.message || t('effective.unknownError') }))}</span>`;
      } finally {
        result.hidden = false;
        test.disabled = !canProbe;
        label.textContent = t('effective.testTcp');
      }
    });
  }, { wide: true });
}

function switchView(view) {
  const next = view === 'config' ? 'config' : 'hosts';
  if (next === S.view) return;
  S.view = next;
  storage.set('kh-view', next);
  renderFrame();
  if (next === 'config') {
    if (S.config) renderConfigAll();
    else if (S.configError) renderConfigError(S.configError);
    else ensureConfigLoaded();
  } else {
    renderHostsAll();
  }
}

/* ----------------------------------------------------------- connections */

function shellQuoteArg(value) {
  const text = String(value ?? '');
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function canLaunchTerminal() {
  return Boolean(window.desktop && typeof window.desktop.connectSsh === 'function');
}

function parseConnectionHost(value) {
  const text = String(value ?? '').trim();
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(text);
  if (bracketed) return { host: bracketed[1], port: bracketed[2] || '' };
  return { host: text, port: '' };
}

function isSafeConnectTarget(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 255 || text.startsWith('-')) return false;
  if (/[\s\x00-\x1f]/.test(text)) return false;
  return !/[*?!]/.test(text);
}

function customConfigFile() {
  const known = S.data && S.data.file ? S.data.file.path : '';
  const config = S.config && S.config.file && S.config.file.exists ? S.config.file.path : '';
  if (!known || !config) return '';
  const slash = known.lastIndexOf('/');
  if (slash < 0) return '';
  return known.slice(0, slash) + '/config' === config ? '' : config;
}

function sshInvocation(target, { port = '', configFile = '' } = {}) {
  if (!isSafeConnectTarget(target)) return null;
  const portNumber = port === '' ? null : Number(port);
  if (port !== '' && (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535)) return null;
  const payload = { target: String(target).trim(), port: port ? String(portNumber) : '', configFile: configFile || '' };
  const argv = ['ssh'];
  if (payload.configFile) argv.push('-F', payload.configFile);
  if (payload.port) argv.push('-p', payload.port);
  argv.push(payload.target);
  return {
    payload,
    command: argv.map(shellQuoteArg).join(' '),
  };
}

function groupConnectionSpec(group) {
  if (!group || group.kind === 'invalid') return null;
  const configFile = customConfigFile();
  if (group.kind === 'hashed') {
    if (!isRevealed(group)) return null;
    const parsed = parseConnectionHost(S.probeTerm);
    return sshInvocation(parsed.host, { port: parsed.port, configFile });
  }
  if (group.aliases && group.aliases.length) {
    const alias = group.aliases.find((item) => isSafeConnectTarget(item));
    if (alias) return sshInvocation(alias, { configFile });
  }
  const parsed = parseConnectionHost(group.name);
  return sshInvocation(parsed.host, { port: parsed.port, configFile });
}

function blockConnectionSpec(block) {
  if (!block || block.wildcard) return null;
  const alias = (block.aliases || []).find((item) => !item.startsWith('!') && !/[*?]/.test(item) && isSafeConnectTarget(item));
  if (!alias) return null;
  return sshInvocation(alias, { configFile: customConfigFile() });
}

function connectButtonsHtml(spec, connectAct, copyAct) {
  if (!spec) return '';
  const connect = canLaunchTerminal()
    ? `<button type="button" class="iconbtn" data-act="${connectAct}" title="${esc(t('group.connect'))}" aria-label="${esc(t('group.connect'))}"><svg class="icon"><use href="#i-terminal"/></svg></button>`
    : '';
  return `${connect}<button type="button" class="iconbtn" data-act="${copyAct}" title="${esc(t('group.copyCommand'))}" aria-label="${esc(t('group.copyCommand'))}"><svg class="icon"><use href="#i-copy"/></svg></button>`;
}

async function connectWithSpec(spec) {
  if (!spec) return;
  if (!canLaunchTerminal()) {
    toast(t('toast.connectUnavailable'), { kind: 'info' });
    return;
  }
  try {
    const result = await window.desktop.connectSsh(spec.payload);
    if (result && result.ok) return;
    if (result && result.error === 'no-terminal') {
      copyText(spec.command, t('toast.connectFallback'));
      return;
    }
    toast(t('toast.connectFailed'), { kind: 'error' });
  } catch {
    toast(t('toast.connectFailed'), { kind: 'error' });
  }
}

/* -------------------------------------------------------------- cards */


function groupHtml(group) {
  const selected = S.selected.has(group.id);
  const open = S.open.has(group.id);
  const scan = S.scan.get(group.id);
  const connection = groupConnectionSpec(group);
  const isText = group.kind === 'invalid' || (group.kind === 'hashed' && !isRevealed(group));
  const hasDetails = group.keys.length > 0;
  const titleHtml = group.kind === 'hashed' && !isRevealed(group)
    ? `${esc(t('group.hashedTitle'))} <bdi class="mono" dir="ltr">#${esc((group.hashShort || '').slice(0, 8))}</bdi>`
    : esc(titleFor(group));
  return `<article class="host ${selected ? 'is-selected' : ''} ${open ? 'open' : ''} ${hasDetails ? '' : 'no-keys'} ${scan && scan.status === 'changed' ? 'is-changed' : ''}"
      data-id="${esc(group.id)}" data-kind="${group.kind}">
    <label class="check" title="${esc(t('selection.toggle'))}">
      <input type="checkbox" data-check ${selected ? 'checked' : ''} aria-label="${esc(t('selection.toggle'))}">
      <span class="box"><svg class="icon"><use href="#i-check"/></svg></span>
    </label>
    <div class="avatar" style="--hue:${hueFor(group.name)}" aria-hidden="true">${esc(initialsFor(group))}</div>
    <div class="body">
      <div class="head">
        <h2 class="name ${isText ? 'is-text' : ''}">${titleHtml}</h2>
        ${badgeFor(group)}
        ${aliasTags(group)}
        <span class="status-slot">${statusHtml(scan)}</span>
      </div>
      ${metaFor(group)}
    </div>
    ${keysFor(group)}
    <div class="actions">
      ${connectButtonsHtml(connection, 'connect', 'copy-command')}
      ${hasDetails ? `<button type="button" class="iconbtn advanced-only" data-act="details" title="${esc(t(open ? 'group.hideDetails' : 'group.details'))}" aria-expanded="${open}"><svg class="icon"><use href="#i-${open ? 'eye' : 'list'}"/></svg></button>` : ''}
      <button type="button" class="btn danger-ghost" data-act="delete">
        <svg class="icon"><use href="#i-trash"/></svg><span>${esc(t('group.delete'))}</span>
      </button>
    </div>
    ${detailsFor(group, hasDetails)}
  </article>`;
}

function titleFor(group) {
  if (group.kind === 'invalid') return `${t('group.invalidTitle')} #${group.lineNumbers[0]}`;
  if (group.kind === 'hashed') {
    if (isRevealed(group)) return S.probeTerm;
    return `${t('group.hashedTitle')} #${(group.hashShort || '').slice(0, 8)}`;
  }
  return group.name;
}

function initialsFor(group) {
  if (group.kind === 'invalid') return '!';
  if (group.kind === 'hashed') return '#';
  if (group.kind === 'ip') {
    const bare = group.name.replace(/^\[/, '').replace(/\](:\d+)?$/, '');
    return bare.split('.').pop().replace(/[^0-9a-f]/gi, '').slice(0, 3) || '#';
  }
  return group.name.charAt(0).toUpperCase();
}

function badgeFor(group) {
  if (group.kind === 'ip') return '<span class="tag">IP</span>';
  if (group.kind === 'name') return '<span class="tag">DNS</span>';
  if (group.kind === 'hashed') return `<span class="tag blue"><svg class="icon"><use href="#i-lock"/></svg>Hash</span>`;
  return `<span class="tag danger"><svg class="icon"><use href="#i-alert"/></svg>${esc(t('group.invalidTag'))}</span>`;
}

function aliasTags(group) {
  if (!group.aliases && !group.names && !group.targetHost) return '';
  const tags = [];
  for (const alias of (group.aliases || []).slice(0, 3)) {
    tags.push(`<span class="tag accent alias" title="${esc(t('group.alias'))}"><svg class="icon"><use href="#i-terminal"/></svg>${esc(alias)}</span>`);
  }
  for (const name of (group.names || []).slice(0, 2)) {
    tags.push(`<span class="tag value mono" title="${esc(t('group.names'))}">${esc(name)}</span>`);
  }
  if (group.targetHost) {
    tags.push(`<span class="tag blue value mono" title="${esc(t('group.target'))}"><svg class="icon"><use href="#i-arrow"/></svg>${esc(group.targetHost)}</span>`);
  }
  return tags.join('');
}

function metaFor(group) {
  if (group.kind === 'invalid') {
    return `<div class="meta"><span class="meta-item warn"><svg class="icon"><use href="#i-alert"/></svg>${esc(reasonText(group.reason))}</span></div>
      <pre class="rawline">${esc(group.raw)}</pre>`;
  }

  const items = [];
  const keyCount = group.keys.length;
  items.push(`<span class="meta-item"><svg class="icon"><use href="#i-key"/></svg>${esc(keyCount === 1 ? t('group.keyOne') : t('group.keys', { n: fmt(keyCount) }))}</span>`);

  const others = new Set();
  for (const shared of group.shared || []) for (const id of shared.with) others.add(id);
  const otherGroups = [...others].map((id) => S.byId.get(id)).filter(Boolean);
  if (group.dupIp) {
    const ipOthers = otherGroups.filter((other) => other.kind === 'ip');
    const sharedLabel = ipOthers.length === 1 ? t('group.sharedIpOne') : t('group.sharedIp', { n: fmt(ipOthers.length) });
    const hint = `${sharedLabel}: ${ipOthers.map(displayLabel).join(' · ')}`;
    items.push(`<span class="meta-item warn" title="${esc(hint)}"><svg class="icon"><use href="#i-link"/></svg>${esc(sharedLabel)}</span>`);
  } else if (group.kind === 'hashed' && otherGroups.length) {
    const sharedLabel = otherGroups.length === 1 ? t('group.sharedOne') : t('group.shared', { n: fmt(otherGroups.length) });
    const hint = `${sharedLabel}: ${otherGroups.map(displayLabel).slice(0, 8).join(' · ')}`;
    items.push(`<span class="meta-item warn" title="${esc(hint)}"><svg class="icon"><use href="#i-link"/></svg>${esc(sharedLabel)}</span>`);
  }

  if (group.linkedNames && group.linkedNames.length) {
    const names = group.linkedNames.slice(0, 3).join(' · ');
    const extra = group.linkedNames.length > 3 ? ` +${group.linkedNames.length - 3}` : '';
    items.push(`<span class="meta-item name-link" title="${esc(t('group.linked'))}"><svg class="icon"><use href="#i-link"/></svg><span class="names">${esc(names)}${esc(extra)}</span></span>`);
  }

  if (group.user) {
    items.push(`<span class="meta-item"><svg class="icon"><use href="#i-terminal"/></svg>${esc(group.user)}${group.port ? `:${esc(group.port)}` : ''}</span>`);
  }

  if (group.kind === 'hashed') {
    items.push(`<span class="meta-item"><svg class="icon"><use href="#i-lock"/></svg><span class="hash">${esc((group.hashShort || '').slice(0, 10))}…</span></span>`);
    const revealed = isRevealed(group);
    const note = revealed
      ? `<p class="ok">${esc(t('group.hashedRevealed', { name: S.probeTerm }))}</p>`
      : (S.search.trim().length >= 2
        ? `<p class="muted">${esc(t('group.hashedNoMatch', { name: S.search.trim() }))}</p>`
        : `<p>${esc(t('group.hashedNote'))}</p>`);
    return `<div class="meta">${joinItems(items)}</div>
      <div class="hashed-note"><svg class="icon"><use href="#i-lock"/></svg><div>${note}</div></div>`;
  }

  return `<div class="meta">${joinItems(items)}</div>`;
}

function joinItems(items) {
  return items.map((item, index) => (index ? '<span class="sep">·</span>' : '') + item).join('');
}

function reasonText(reason) {
  const key = `group.invalidReason.${reason || 'default'}`;
  const dict = I18N[S.lang] || I18N.ar;
  return dict[key] || t('group.invalidReason.default');
}

function keysFor(group) {
  if (group.kind === 'invalid' || !group.keys.length) return '';
  const chips = group.keys.slice(0, 8).map((key) => `
    <button type="button" class="key" data-act="copy-fp" data-fp="${esc(key.fp)}" title="${esc(key.fp)}${key.comment ? `\n${esc(key.comment)}` : ''}">
      <span class="dot" data-type="${typeKey(key.type)}"></span>
      <span class="ktype">${esc(typeLabel(key.type))}</span>
      <span class="fp">${esc(key.fp.replace(/^SHA256:/, '').slice(0, 10))}</span>
      ${key.marker ? `<span class="marker">${key.marker === '@revoked' ? esc(t('group.revoked')) : esc(t('group.cert'))}</span>` : ''}
    </button>`).join('');
  const more = group.keys.length > 8 ? `<span class="key more">+${fmt(group.keys.length - 8)}</span>` : '';
  return `<div class="keys advanced-only">${chips}${more}</div>`;
}

function detailsFor(group, hasDetails) {
  if (!hasDetails) return '';
  const rows = group.keys.map((key) => `
    <tr>
      <td class="mono">#${key.line}</td>
      <td><span class="dot" data-type="${typeKey(key.type)}"></span> ${esc(typeLabel(key.type))}</td>
      <td class="fpcell mono" title="${esc(key.fp)}">${esc(key.fp)}</td>
      <td>
        ${key.hosts && key.hosts.length > 1 ? `<span class="line-warn">${esc(t('group.lineHosts', { n: fmt(key.hosts.length) }))}</span>` : ''}
        ${key.comment ? `<span class="comment">${esc(key.comment)}</span>` : ''}
        ${key.marker ? `<span class="tag ${key.marker === '@revoked' ? 'danger' : 'warn'}">${key.marker === '@revoked' ? esc(t('group.revoked')) : esc(t('group.cert'))}</span>` : ''}
      </td>
      <td class="rowact">
        <button type="button" class="iconbtn" data-act="copy-fp" data-fp="${esc(key.fp)}" title="${esc(t('group.copyFp'))}"><svg class="icon"><use href="#i-copy"/></svg></button>
        <button type="button" class="iconbtn danger" data-act="delete-line" data-line="${key.line}" title="${esc(t('group.deleteLine'))}"><svg class="icon"><use href="#i-trash"/></svg></button>
      </td>
    </tr>`).join('');
  return `<div class="details advanced-only">
    <table class="linetable">
      <thead><tr>
        <th>${esc(t('group.line'))}</th>
        <th>${esc(t('group.type'))}</th>
        <th>${esc(t('group.fingerprint'))}</th>
        <th>${esc(t('group.comment'))}</th>
        <th></th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

function statusHtml(scan) {
  if (!scan) return '';
  const status = scan.status === 'match' || scan.status === 'changed' || scan.status === 'unreachable' ? scan.status : 'error';
  let titleText = t(`scan.live${status === 'match' ? 'Match' : status === 'changed' ? 'Changed' : 'Unreachable'}`);
  if (status === 'changed' && scan.live && scan.live.length) {
    titleText += `\n${scan.live.map((key) => `${typeLabel(key.type)} ${key.fp}`).join('\n')}`;
  }
  if (status === 'changed') {
    titleText += `\n${t('keyReview.open')}`;
    return `<button type="button" class="status changed" data-act="review-key" title="${esc(titleText)}"><i></i>${esc(t('scan.changed'))}</button>`;
  }
  return `<span class="status ${status}" title="${esc(titleText)}"><i></i>${esc(t(`scan.${status}`))}</span>`;
}

function toggleDetails(group, card) {
  const open = card.classList.toggle('open');
  if (open) S.open.add(group.id);
  else S.open.delete(group.id);
  const button = card.querySelector('[data-act="details"]');
  if (button) {
    button.setAttribute('aria-expanded', String(open));
    button.title = t(open ? 'group.hideDetails' : 'group.details');
    const use = button.querySelector('use');
    if (use) use.setAttribute('href', `#i-${open ? 'eye' : 'list'}`);
  }
}

function toggleSelection(id, checked) {
  if (checked) S.selected.add(id);
  else S.selected.delete(id);
  const card = S.cards.get(id);
  if (card) card.classList.toggle('is-selected', checked);
  renderSelection();
}

/* --------------------------------------------------------- filtering */

function haystack(group) {
  const meta = [
    group.name, group.rawHost, group.kind, group.reason, group.raw, group.targetHost, group.user, group.port,
    group.hashShort, ...(group.aliases || []), ...(group.names || []), ...(group.linkedNames || []),
  ];
  const fingerprints = [];
  for (const key of group.keys || []) {
    meta.push(key.type, key.comment, key.marker);
    fingerprints.push(key.fp, `sha256:${key.fp.replace(/^SHA256:/, '')}`);
  }
  return {
    meta: normalize(meta.filter(Boolean).join(' ')),
    fp: normalize(fingerprints.filter(Boolean).join(' ')),
  };
}

function isRevealed(group) {
  if (!S.probeTerm || normalize(S.probeTerm) !== normalize(S.search.trim())) return false;
  return group.lineNumbers.some((line) => S.revealed.has(line));
}

function visibleGroups() {
  const terms = normalize(S.search).split(/\s+/).filter(Boolean);
  return S.data.groups
    .filter((group) => filterMatch(group) && matchesSearch(group, terms))
    .sort(sortGroups);
}

function matchesSearch(group, terms) {
  if (!terms.length) return true;
  let hay = group._hay || '';
  if (group.kind === 'hashed' && isRevealed(group)) hay += ` ${normalize(S.probeTerm)}`;
  return terms.every((term) => hay.includes(term) || (term.length >= 6 && group._fp.includes(term)));
}

function filterMatch(group) {
  switch (S.filter) {
    case 'problems': return isProblem(group);
    case 'shared': return (group.shared || []).length > 0;
    case 'dupip': return Boolean(group.dupIp);
    case 'hashed': return group.kind === 'hashed';
    case 'invalid': return group.kind === 'invalid';
    case 'stale': return S.scan.get(group.id)?.status === 'changed';
    case 'unreachable': return S.scan.get(group.id)?.status === 'unreachable';
    default: return true;
  }
}

function isProblem(group) {
  return group.kind === 'invalid' || Boolean(group.dupIp) || S.scan.get(group.id)?.status === 'changed';
}

function changedCount() {
  return [...S.scan.values()].filter((result) => result.status === 'changed').length;
}

function changedGroups() {
  return [...S.scan.entries()]
    .filter(([, result]) => result.status === 'changed')
    .map(([id]) => S.byId.get(id))
    .filter(Boolean);
}

function unreachableCount() {
  return [...S.scan.values()].filter((result) => result.status === 'unreachable').length;
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function sortGroups(a, b) {
  if (S.sort === 'keys') return b.keys.length - a.keys.length || collator.compare(a.name, b.name);
  if (S.sort === 'shared') return (b.shared || []).length - (a.shared || []).length || collator.compare(a.name, b.name);
  if (S.sort === 'lines') return (a.lineNumbers[0] || 0) - (b.lineNumbers[0] || 0);
  return collator.compare(a.name, b.name);
}

/* ------------------------------------------------------------- scanning */

function scanTargets() {
  if (!S.data) return [];
  return visibleGroups().filter((group) => group.kind === 'ip' || group.kind === 'name');
}

function chunk(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

function updateCardStatus(id) {
  const card = S.cards.get(id);
  if (!card) return;
  const scan = S.scan.get(id);
  const slot = card.querySelector('.status-slot');
  if (slot) slot.innerHTML = statusHtml(scan);
  card.classList.toggle('is-changed', scan?.status === 'changed');
}

async function runScan() {
  if (S.scanning) {
    if (S.scanAbort) S.scanAbort.abort();
    return;
  }
  if (!S.data) return;
  if (!S.data.meta.scanAvailable) {
    toast(t('scan.unavailable'), { kind: 'error' });
    return;
  }
  const targets = scanTargets();
  if (!targets.length) {
    toast(t('scan.noHosts'), { kind: 'info' });
    return;
  }

  S.scanning = true;
  S.scan.clear();
  ensureFilterAvailable();
  S.scanDone = 0;
  S.scanTotal = targets.length;
  S.scanAbort = new AbortController();
  updateScanButton();
  renderScanBar();
  renderBanners();
  renderFilters();
  renderList();

  const batches = chunk(targets, 8);
  let cursor = 0;

  const worker = async () => {
    while (cursor < batches.length) {
      if (S.scanAbort.signal.aborted) return;
      const batch = batches[cursor];
      cursor += 1;
      let results = null;
      try {
        const response = await api('/api/scan', {
          method: 'POST',
          body: JSON.stringify({ hosts: batch.map((group) => group.name) }),
          signal: S.scanAbort.signal,
        });
        results = response.results;
      } catch (error) {
        if (error.name === 'AbortError') return;
        for (const group of batch) {
          S.scan.set(group.id, { status: 'error', error: error.message, live: [] });
          updateCardStatus(group.id);
        }
      }
      if (results) {
        for (const result of results) {
          const id = `h:${result.host}`;
          S.scan.set(id, result);
          updateCardStatus(id);
        }
      }
      S.scanDone += batch.length;
      renderScanBar();
    }
  };

  await Promise.all([worker(), worker(), worker()]);

  const aborted = S.scanAbort ? S.scanAbort.signal.aborted : false;
  S.scanning = false;
  S.scanAbort = null;
  updateScanButton();
  renderScanBar();
  renderBanners();
  renderFilters();
  renderList();
  if (aborted) toast(t('scan.stopped'), { kind: 'info', timeout: 2500 });
  checkPendingFileChange();
}

/* -------------------------------------------------------- hashed reveal */

async function probeHashed(name) {
  if (!S.data || !S.data.groups.some((group) => group.kind === 'hashed')) return;
  try {
    const response = await api('/api/reveal', { method: 'POST', body: JSON.stringify({ name }) });
    if (S.search.trim() !== name) return;
    S.probeTerm = name;
    S.revealed = new Set(response.matches.map((match) => match.line));
    renderList();
    renderFilters();
  } catch {
    /* reveal is best effort */
  }
}

/* ------------------------------------------------------------ deletion */

function buildTargets(groups) {
  const seen = new Set();
  const targets = [];
  for (const group of groups) {
    if (group.kind === 'invalid' || group.kind === 'hashed') {
      for (const line of group.lineNumbers) {
        const key = `${line}|*`;
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push({ line, whole: true });
      }
    } else {
      for (const line of group.lineNumbers) {
        const key = `${line}|${group.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push({ line, host: group.name });
      }
    }
  }
  return targets;
}

function displayLabel(group) {
  if (group.kind === 'invalid') return `${t('group.invalidTitle')} #${group.lineNumbers[0]}`;
  if (group.kind === 'hashed') return `${t('group.hashedTitle')} #${(group.hashShort || '').slice(0, 8)}`;
  return group.name;
}

function dedupeFingerprintKeys(keys) {
  const seen = new Set();
  return (keys || []).filter((key) => {
    if (!key || !key.fp) return false;
    const id = `${key.type || ''}|${key.fp}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function keyFingerprintList(keys) {
  const list = dedupeFingerprintKeys(keys);
  if (!list.length) return `<div class="keyreview-none">${esc(t('keyReview.none'))}</div>`;
  return `<ul class="keyreview-keys">${list.map((key) => `<li><span class="tag">${esc(typeLabel(key.type))}</span><code>${esc(key.fp)}</code></li>`).join('')}</ul>`;
}

function openKeyReview(groups = changedGroups()) {
  const entries = [];
  for (const group of groups) {
    const scan = S.scan.get(group.id);
    if (scan && scan.status === 'changed') entries.push({ group, scan });
  }
  if (!entries.length) {
    toast(t('keyReview.empty'), { kind: 'info' });
    return;
  }

  const rows = entries.map(({ group, scan }) => {
    const oldKeys = (group.keys || []).filter((key) => (scan.stored || []).includes(key.fp));
    const canReplace = (group.kind === 'ip' || group.kind === 'name')
      && scan.live.length > 0
      && scan.live.every((key) => key.type && key.keyBase64);
    return `<div class="keyreview-row">
      <div class="keyreview-head">
        <strong class="mono">${esc(displayLabel(group))}</strong>
        <span class="status changed"><i></i>${esc(t('scan.changed'))}</span>
      </div>
      <div class="keyreview-cols">
        <div>
          <div class="keyreview-label">${esc(t('keyReview.stored'))}</div>
          ${keyFingerprintList(oldKeys)}
        </div>
        <div>
          <div class="keyreview-label">${esc(t('keyReview.current'))}</div>
          ${keyFingerprintList(scan.live)}
        </div>
      </div>
      <div class="keyreview-actions">
        <button type="button" class="btn ghost" data-review="replace" data-id="${esc(group.id)}" ${canReplace ? '' : 'disabled'}>${esc(t('keyReview.replace'))}</button>
        <button type="button" class="btn danger-ghost" data-review="delete" data-id="${esc(group.id)}">${esc(t('keyReview.delete'))}</button>
      </div>
    </div>`;
  }).join('');
  const bulk = entries.length > 1
    ? `<button type="button" class="btn danger-ghost" data-review="delete-all">${esc(t('banner.deleteChanged'))}</button>`
    : '';

  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico"><svg class="icon"><use href="#i-key"/></svg></div>
      <div><h3>${esc(t('keyReview.title'))}</h3><div class="modal-sub">${esc(t('keyReview.sub'))}</div></div>
    </div>
    <div class="modal-body">
      <div class="keyreview-list">${rows}</div>
      <div class="modal-note"><svg class="icon"><use href="#i-shield"/></svg><span>${esc(t('keyReview.note'))}</span></div>
    </div>
    <div class="modal-foot">
      ${bulk}
      <button type="button" class="btn ghost" data-close="1" data-autofocus>${esc(t('modal.backups.close'))}</button>
    </div>
  </div>`;

  openModal(html, (modal) => {
    let busy = false;
    modal.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-review]');
      if (!button || busy) return;
      const action = button.dataset.review;
      if (action === 'delete-all') {
        closeModal();
        openDeleteConfirm(entries.map((entry) => entry.group));
        return;
      }
      const entry = entries.find((item) => item.group.id === button.dataset.id);
      if (!entry) return;
      if (action === 'delete') {
        closeModal();
        openDeleteConfirm([entry.group]);
        return;
      }
      if (action !== 'replace') return;
      if (!entry.scan.live.every((key) => key.type && key.keyBase64)) return;
      busy = true;
      button.disabled = true;
      try {
        const response = await api('/api/replace-key', {
          method: 'POST',
          body: JSON.stringify({
            host: entry.scan.host || entry.group.name,
            expectedSha256: S.data.file.sha256,
            keys: entry.scan.live.map((key) => ({ type: key.type, keyBase64: key.keyBase64 })),
          }),
        });
        closeModal();
        applyState(response.state);
        const connect = canLaunchTerminal() ? groupConnectionSpec(entry.group) : null;
        toast(t('toast.keyReplaced', { name: displayLabel(entry.group) }), {
          kind: 'success',
          timeout: 12000,
          action: connect ? {
            label: t('group.connect'),
            onClick: () => connectWithSpec(connect),
          } : null,
        });
      } catch (error) {
        busy = false;
        button.disabled = false;
        handleApiError(error);
      }
    });
  }, { wide: true });
}

function openDeleteConfirm(groups) {
  if (!groups.length) {
    toast(t('toast.nothing'), { kind: 'info' });
    return;
  }
  const targets = buildTargets(groups);
  const lineSet = new Set(targets.map((target) => target.line));
  const keyCount = groups.reduce((sum, group) => sum + group.keys.length, 0);
  const labels = groups.map(displayLabel);
  const multiHost = groups.some((group) => (group.keys || []).some((key) => key.hosts && key.hosts.length > 1));
  const connect = groups.length === 1 && canLaunchTerminal() ? groupConnectionSpec(groups[0]) : null;
  openDeleteTargets({ targets, labels, keyCount, lineSet, multiHost, connect });
}

function openDeleteLineConfirm(group, line) {
  const key = (group.keys || []).find((item) => item.line === line);
  openDeleteTargets({
    targets: [{ line, whole: true }],
    labels: [`#${line}${key ? ` · ${typeLabel(key.type)}` : ''}`],
    keyCount: key ? 1 : 0,
    lineSet: new Set([line]),
    multiHost: Boolean(key && key.hosts && key.hosts.length > 1),
  });
}

function openDeleteTargets({ targets, labels, keyCount, lineSet, multiHost, connect = null }) {
  if (!targets.length) {
    toast(t('toast.nothing'), { kind: 'info' });
    return;
  }
  const lines = [...lineSet].sort((a, b) => a - b);
  const lead = t('modal.delete.lead', {
    hosts: `<b>${fmt(labels.length)}</b>`,
    keys: `<b>${fmt(keyCount)}</b>`,
    lines: `<b>${fmt(lines.length)}</b>`,
  });
  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico"><svg class="icon"><use href="#i-trash"/></svg></div>
      <div><h3>${esc(t('modal.delete.title'))}</h3><div class="modal-sub">${esc(t('modal.delete.sub'))}</div></div>
    </div>
    <div class="modal-body">
      <p>${lead}</p>
      <div class="modal-list">${labels.slice(0, 40).map((label) => `<span class="tag">${esc(label)}</span>`).join('')}${labels.length > 40 ? `<span class="tag">+${fmt(labels.length - 40)}</span>` : ''}</div>
      <p class="modal-sub">${esc(t('modal.delete.lines'))}: <span class="mono">${lines.slice(0, 60).join(', ')}${lines.length > 60 ? '…' : ''}</span></p>
      ${multiHost ? `<div class="modal-note"><svg class="icon"><use href="#i-info"/></svg><span>${esc(t('modal.delete.multi'))}</span></div>` : ''}
      <div class="modal-note"><svg class="icon"><use href="#i-shield"/></svg><span>${esc(t('modal.delete.note'))} ${esc(t('modal.delete.warn'))}</span></div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn ghost" data-close="1" data-autofocus>${esc(t('modal.delete.cancel'))}</button>
      ${connect ? `<button type="button" class="btn danger-ghost" data-confirm-connect><svg class="icon"><use href="#i-terminal"/></svg>${esc(t('modal.delete.confirmConnect'))}</button>` : ''}
      <button type="button" class="btn danger" data-confirm>${esc(t('modal.delete.confirm'))}</button>
    </div>
  </div>`;
  openModal(html, (modal) => {
    const confirm = modal.querySelector('[data-confirm]');
    const confirmConnect = modal.querySelector('[data-confirm-connect]');
    const runDelete = async (andConnect) => {
      confirm.disabled = true;
      if (confirmConnect) confirmConnect.disabled = true;
      try {
        const response = await api('/api/delete', {
          method: 'POST',
          body: JSON.stringify({ expectedSha256: S.data.file.sha256, targets }),
        });
        closeModal();
        applyState(response.state);
        const removedCount = response.removed.hosts || response.removed.lines;
        toast(t('toast.deleted', { n: fmt(removedCount) }), {
          kind: 'success',
          timeout: 12000,
          action: response.backup ? {
            label: t('action.undo'),
            onClick: () => {
              if (S.data.file.sha256 !== response.state.file.sha256) {
                toast(t('error.stale'), { kind: 'error' });
                return;
              }
              restoreBackup(response.backup.name, 'known_hosts');
            },
          } : null,
        });
        if (andConnect && connect) connectWithSpec(connect);
      } catch (error) {
        confirm.disabled = false;
        if (confirmConnect) confirmConnect.disabled = false;
        handleApiError(error);
      }
    };
    confirm.addEventListener('click', () => runDelete(false));
    if (confirmConnect) confirmConnect.addEventListener('click', () => runDelete(true));
  });
}

async function restoreBackup(name, target = activeTarget()) {
  const state = target === 'config' ? S.config : S.data;
  if (!state) {
    toast(t('error.generic'), { kind: 'error' });
    return;
  }
  try {
    const response = await api('/api/restore', {
      method: 'POST',
      body: JSON.stringify({ name, target, expectedSha256: state.file.sha256 }),
    });
    closeModal();
    if (response.target === 'config') applyConfigState(response.state);
    else applyState(response.state);
    toast(t('toast.restored'), { kind: 'success' });
  } catch (error) {
    handleApiError(error);
  }
}

function backupReasonLabel(meta) {
  switch (meta.reason) {
    case 'delete': return t('modal.backups.reason.delete');
    case 'restore': return t('modal.backups.reason.restore');
    case 'config-create': return t('config.backupReason.create');
    case 'config-edit': return t('config.backupReason.edit');
    case 'config-delete': return t('config.backupReason.delete');
    case 'replace-key': return t('modal.backups.reason.replace-key');
    default: return t('modal.backups.reason.manual');
  }
}

/* ------------------------------------------------------------- backups */

async function openBackups() {
  const target = activeTarget();
  const state = activeState();
  if (!state) return;
  let response;
  try {
    response = await api(`/api/backups?target=${target}`);
  } catch (error) {
    handleApiError(error);
    return;
  }
  S.backups = response.backups;
  S.backupsTarget = target;
  const rows = response.backups.length
    ? response.backups.map((backup) => {
      const meta = backup.meta || {};
      const reason = backupReasonLabel(meta);
      const isConfigReason = String(meta.reason || '').startsWith('config-');
      let names = '';
      if (Array.isArray(meta.names) && meta.names.length) {
        const list = meta.names.slice(0, 4).join(', ');
        names = isConfigReason && meta.reason !== 'config-delete'
          ? ` · ${t('config.backupsAffected', { names: list })}`
          : ` · ${t('modal.backups.removed', { names: list })}`;
      }
      return `<div class="backup">
        <div class="backup-main">
          <div class="backup-time">${esc(fmtDate(backup.mtimeMs))} <span class="tag">${esc(reason)}</span></div>
          <div class="backup-meta">${esc(relTime(backup.mtimeMs))} · ${esc(bytes(backup.size))}${esc(names)}</div>
        </div>
        <button type="button" class="btn ghost" data-restore="${esc(backup.name)}">${esc(t('modal.backups.restore'))}</button>
      </div>`;
    }).join('')
    : `<div class="modal-note info"><svg class="icon"><use href="#i-info"/></svg><span>${esc(t('modal.backups.empty'))}</span></div>`;

  const title = target === 'config' ? t('config.backupsTitle') : t('modal.backups.titleHosts');
  const subtitle = target === 'config'
    ? t('config.backupsSub', { n: fmt(state.meta.maxBackups) })
    : t('modal.backups.sub', { n: fmt(state.meta.maxBackups) });
  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico blue"><svg class="icon"><use href="#i-archive"/></svg></div>
      <div><h3>${esc(title)}</h3><div class="modal-sub">${esc(subtitle)}</div></div>
    </div>
    <div class="modal-body">
      <div class="backup-list">${rows}</div>
      <div class="modal-note info"><svg class="icon"><use href="#i-info"/></svg><span>${esc(t('modal.backups.note', { dir: shortPath(response.dir) }))}</span></div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn ghost" data-close="1" data-autofocus>${esc(t('modal.backups.close'))}</button>
    </div>
  </div>`;

  openModal(html, (modal) => {
    modal.addEventListener('click', (event) => {
      const button = event.target.closest('[data-restore]');
      if (!button) return;
      openRestoreConfirm(button.dataset.restore, target);
    });
  });
}

function openRestoreConfirm(name, target) {
  const backup = (S.backups || []).find((item) => item.name === name);
  if (!backup) return;
  const meta = backup.meta || {};
  const reason = backupReasonLabel(meta);
  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico blue"><svg class="icon"><use href="#i-undo"/></svg></div>
      <div><h3>${esc(t('modal.restore.title'))}</h3><div class="modal-sub">${esc(reason)} · ${esc(bytes(backup.size))} · ${esc(relTime(backup.mtimeMs))}</div></div>
    </div>
    <div class="modal-body">
      <p>${t('modal.restore.lead', { time: `<b>${esc(fmtDate(backup.mtimeMs))}</b>` })}</p>
      <div class="modal-note info"><svg class="icon"><use href="#i-shield"/></svg><span>${esc(t('modal.restore.note'))}</span></div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn ghost" data-close="1" data-autofocus>${esc(t('modal.delete.cancel'))}</button>
      <button type="button" class="btn primary" data-confirm>${esc(t('modal.restore.confirm'))}</button>
    </div>
  </div>`;
  openModal(html, (modal) => {
    const confirm = modal.querySelector('[data-confirm]');
    confirm.addEventListener('click', async () => {
      confirm.disabled = true;
      await restoreBackup(name, target);
    });
  });
}

function openQuitConfirm() {
  const html = `<div class="modal">
    <div class="modal-head">
      <div class="modal-ico blue"><svg class="icon"><use href="#i-power"/></svg></div>
      <div><h3>${esc(t('quit.title'))}</h3></div>
    </div>
    <div class="modal-body">
      <p>${esc(t('quit.lead'))}</p>
      <div class="modal-note info"><svg class="icon"><use href="#i-info"/></svg><span>${esc(t('quit.note'))}</span></div>
    </div>
    <div class="modal-foot">
      <button type="button" class="btn ghost" data-close="1" data-autofocus>${esc(t('modal.delete.cancel'))}</button>
      <button type="button" class="btn danger" data-confirm>${esc(t('quit.confirm'))}</button>
    </div>
  </div>`;
  openModal(html, (modal) => {
    const confirm = modal.querySelector('[data-confirm]');
    confirm.addEventListener('click', async () => {
      confirm.disabled = true;
      try {
        await api('/api/shutdown', { method: 'POST', body: '{}' });
      } catch (error) {
        confirm.disabled = false;
        toast(error.message || t('error.generic'), { kind: 'error' });
        return;
      }
      S.shuttingDown = true;
      S.scanning = false;
      if (S.scanAbort) S.scanAbort.abort();
      showStopped();
    });
  });
}

function showStopped() {
  dom.modalLayer.hidden = true;
  dom.modalHost.classList.remove('wide');
  dom.modalHost.classList.remove('guide');
  dom.modalHost.innerHTML = '';
  document.body.classList.remove('modal-open');
  dom.selbar.hidden = true;
  dom.toasts.innerHTML = '';
  if (dom.scanBar) dom.scanBar.hidden = true;
  const app = document.querySelector('.app');
  if (app) {
    app.innerHTML = `<div class="stopped">
      <div class="empty-ico"><svg class="icon"><use href="#i-power"/></svg></div>
      <h2>${esc(t('quit.doneTitle'))}</h2>
      <p>${esc(t('quit.doneBody'))}</p>
    </div>`;
  }
}

function applyTheme(theme, persist) {
  S.theme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', S.theme);
  if (persist) storage.set('kh-theme', S.theme);
  updateThemeButton();
}

function updateThemeButton() {
  if (!dom.themeBtn) return;
  const target = S.theme === 'dark' ? 'light' : 'dark';
  const label = t(target === 'light' ? 'theme.toLight' : 'theme.toDark');
  dom.themeBtn.title = label;
  dom.themeBtn.setAttribute('aria-label', label);
  if (dom.themeIcon) dom.themeIcon.setAttribute('href', target === 'light' ? '#i-sun' : '#i-moon');
}

function updateWindowLabels() {
  if (!window.desktop) return;
  if (dom.winMin) {
    dom.winMin.title = t('window.minimize');
    dom.winMin.setAttribute('aria-label', t('window.minimize'));
  }
  if (dom.winClose) {
    dom.winClose.title = t('window.close');
    dom.winClose.setAttribute('aria-label', t('window.close'));
  }
  if (dom.winMax) {
    const label = t(S.maximized ? 'window.restore' : 'window.maximize');
    dom.winMax.title = label;
    dom.winMax.setAttribute('aria-label', label);
  }
}

function setupDesktop() {
  if (!window.desktop) return;
  document.documentElement.classList.add('is-desktop');

  dom.winMin.addEventListener('click', () => window.desktop.minimize());
  dom.winMax.addEventListener('click', () => window.desktop.toggleMaximize());
  dom.winClose.addEventListener('click', () => window.desktop.close());

  const setMaximized = (value) => {
    S.maximized = Boolean(value);
    if (dom.winMaxIcon) dom.winMaxIcon.setAttribute('href', S.maximized ? '#i-win-restore' : '#i-win-max');
    updateWindowLabels();
  };
  if (window.desktop.onMaximizeChange) window.desktop.onMaximizeChange(setMaximized);
  if (window.desktop.isMaximized) {
    window.desktop.isMaximized().then(setMaximized).catch(() => {});
  }

  dom.titlebar.addEventListener('dblclick', (event) => {
    if (event.target.closest('.window-controls')) return;
    window.desktop.toggleMaximize();
  });
}

/* --------------------------------------------------------------- modal */

function openModal(html, setup, options = {}) {
  if (!S.lastFocus && !dom.modalLayer.contains(document.activeElement)) S.lastFocus = document.activeElement;
  dom.modalHost.classList.toggle('wide', Boolean(options.wide));
  dom.modalHost.classList.toggle('guide', Boolean(options.guide));
  dom.modalHost.innerHTML = html;
  dom.modalHost.scrollTop = 0;
  dom.modalLayer.hidden = false;
  document.body.classList.add('modal-open');
  const modal = dom.modalHost.firstElementChild;
  if (setup) setup(modal);
  modal.tabIndex = -1;
  modal.focus({ preventScroll: true });
}

function closeModal() {
  if (dom.modalLayer.hidden) return;
  if (S.updateDownloadBusy) {
    toast(t('update.downloadBusy'), { kind: 'info', timeout: 2200 });
    return;
  }
  dom.modalLayer.hidden = true;
  dom.modalHost.classList.remove('wide');
  dom.modalHost.classList.remove('guide');
  dom.modalHost.innerHTML = '';
  document.body.classList.remove('modal-open');
  if (S.lastFocus && typeof S.lastFocus.focus === 'function') S.lastFocus.focus();
  S.lastFocus = null;
  setTimeout(checkPendingFileChange, 0);
}

/* --------------------------------------------------------------- toast */

function toast(message, { kind = 'info', action = null, timeout = 5000 } = {}) {
  if (!message) return;
  const icon = kind === 'success' ? 'i-check' : kind === 'error' ? 'i-alert' : 'i-info';
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<svg class="icon"><use href="#${icon}"/></svg><span class="toast-msg">${esc(message)}</span>`;

  let timer = null;
  const remove = () => {
    clearTimeout(timer);
    el.classList.remove('in');
    setTimeout(() => el.remove(), 250);
  };
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'linkbtn';
    button.textContent = action.label;
    button.addEventListener('click', () => {
      remove();
      action.onClick();
    });
    el.append(button);
  }
  dom.toasts.append(el);
  while (dom.toasts.children.length > 3) dom.toasts.firstElementChild.remove();
  requestAnimationFrame(() => el.classList.add('in'));
  timer = setTimeout(remove, action ? Math.max(timeout, 10000) : timeout);
}

async function copyText(text, message) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(message, { kind: 'success', timeout: 2200 });
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    try {
      document.execCommand('copy');
      toast(message, { kind: 'success', timeout: 2200 });
    } catch {
      toast(t('toast.failed'), { kind: 'error' });
    }
    area.remove();
  }
}
