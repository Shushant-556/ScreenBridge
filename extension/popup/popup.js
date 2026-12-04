const $ = (id) => document.getElementById(id);
let refreshInProgress = false;

async function refresh() {
  if (refreshInProgress) return;
  refreshInProgress = true;
  try {
    const data = await chrome.storage.local.get(['lastViewerUrl', 'sharing', 'sharingState', 'lastError']);
    const active = !!data.sharing;
    const state = data.sharingState || (active ? 'active' : 'idle');
    $('session').classList.toggle('hidden', !data.lastViewerUrl);
    $('viewerUrl').value = data.lastViewerUrl || '';
    $('start').classList.toggle('hidden', active || state === 'starting' || state === 'connecting');
    $('stop').classList.toggle('hidden', !active && state !== 'starting' && state !== 'connecting');

    if (data.lastError) {
      $('status').textContent = `Error: ${data.lastError}`;
      $('status').classList.add('error');
    } else {
      $('status').classList.remove('error');
      const messages = {
        idle: 'Ready to share.',
        starting: 'Starting tab capture…',
        connecting: 'Connecting to server and creating your room…',
        active: 'Sharing session active. Send the viewer link below.'
      };
      $('status').textContent = messages[state] || 'Ready to share.';
    }
  } finally {
    refreshInProgress = false;
  }
}

$('start').addEventListener('click', async () => {
  $('status').textContent = 'Starting tab capture…';
  $('status').classList.remove('error');
  $('start').disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'START_SHARING' });
    if (!result?.ok) {
      $('status').textContent = `Error: ${result?.error || 'Could not start sharing.'}`;
      $('status').classList.add('error');
    } else {
      $('status').textContent = 'Capture started. Connecting to server…';
    }
  } catch (err) {
    $('status').textContent = `Error: ${err.message || 'Extension could not start sharing.'}`;
    $('status').classList.add('error');
  } finally {
    $('start').disabled = false;
    await refresh();
  }
});

$('stop').addEventListener('click', async () => {
  try { await chrome.runtime.sendMessage({ type: 'STOP_SHARING' }); }
  finally { await chrome.storage.local.set({ sharing: false, sharingState: 'idle', lastViewerUrl: '', lastError: '' }); await refresh(); }
});

$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('viewerUrl').value);
    $('copy').textContent = 'Copied';
    setTimeout(() => $('copy').textContent = 'Copy', 1200);
  } catch {
    $('status').textContent = 'Could not copy automatically. Select and copy the link.';
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (['OFFSCREEN_ROOM_CREATED', 'OFFSCREEN_CONNECTING', 'OFFSCREEN_ERROR', 'OFFSCREEN_ENDED'].includes(msg.type)) refresh();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && ['lastViewerUrl', 'sharing', 'sharingState', 'lastError'].some(key => key in changes)) refresh();
});
refresh();
