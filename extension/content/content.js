
(() => {
  if (window.__customScreenLoaded) return;
  window.__customScreenLoaded = true;

  const arrowUrl = chrome.runtime.getURL('assets/arrow.svg');

  let remoteCursor = null;
  let controlPanel = null;
  let controlEnabled = false;
  let lastSent = 0;

  function ensureCursor() {
    if (remoteCursor) return remoteCursor;

    remoteCursor = document.createElement('div');
    remoteCursor.id = '__customscreen_remote_cursor';

   Object.assign(remoteCursor.style, {
  position: 'fixed',
  left: '0',
  top: '0',
  width: '3px',
  height: '3px',
  zIndex: '2147483647',
  pointerEvents: 'none',
  background: '#000000',
  border: 'none',
  borderRadius: '50%',
  boxShadow: 'none',
  transform: 'translate(-50%, -50%)',
  display: 'none'
});
    (document.documentElement || document.body).appendChild(remoteCursor);

    return remoteCursor;
  }

  function showControlRequest() {
    if (controlPanel) return;

    controlPanel = document.createElement('div');

    Object.assign(controlPanel.style, {
      position: 'fixed',
      right: '16px',
      top: '16px',
      zIndex: '2147483647',
      background: '#111827',
      color: '#fff',
      padding: '14px',
      borderRadius: '12px',
      boxShadow: '0 8px 30px #0005',
      font: '13px/1.4 system-ui',
      maxWidth: '280px'
    });

    controlPanel.innerHTML =
      '<div style="font-weight:700;margin-bottom:6px">CustomScreen control request</div><div style="opacity:.85;margin-bottom:12px">The viewer wants to click and scroll this tab.</div><button data-action="allow" style="padding:7px 12px;border:0;border-radius:7px;background:#16a34a;color:white;margin-right:7px;cursor:pointer">Allow</button><button data-action="deny" style="padding:7px 12px;border:0;border-radius:7px;background:#374151;color:white;cursor:pointer">Deny</button>';

    document.documentElement.appendChild(controlPanel);

    controlPanel.addEventListener('click', async (e) => {
      const action = e.target?.dataset?.action;

      if (!action) return;

      if (action === 'allow') {
        const result = await chrome.runtime.sendMessage({
          type: 'HOST_APPROVE_CONTROL'
        });

        chrome.runtime.sendMessage({
          type: 'CS_CONTROL_RESULT',
          approved: !!result?.ok
        });

      } else {
        chrome.runtime.sendMessage({
          type: 'HOST_DENY_CONTROL'
        });

        chrome.runtime.sendMessage({
          type: 'CS_CONTROL_RESULT',
          approved: false
        });
      }

      controlPanel?.remove();
      controlPanel = null;
    });
  }

  function showControlState(enabled) {
    controlEnabled = enabled;

    if (controlPanel) {
      controlPanel.remove();
      controlPanel = null;
    }

    const old = document.getElementById('__customscreen_control_state');
    old?.remove();

    if (!enabled) return;

    const bar = document.createElement('div');
    bar.id = '__customscreen_control_state';

    Object.assign(bar.style, {
      position: 'fixed',
      left: '50%',
      bottom: '16px',
      transform: 'translateX(-50%)',
      zIndex: '2147483647',
      background: '#111827',
      color: '#fff',
      padding: '9px 13px',
      borderRadius: '10px',
      font: '12px system-ui',
      boxShadow: '0 4px 20px #0005'
    });

    bar.innerHTML =
      'Viewer control is enabled <button style="margin-left:10px;border:0;border-radius:6px;padding:5px 8px;cursor:pointer">Revoke</button>';

    bar.querySelector('button').addEventListener('click', () =>
      chrome.runtime.sendMessage({
        type: 'HOST_REVOKE_CONTROL'
      })
    );

    document.documentElement.appendChild(bar);
  }

  window.addEventListener('pointermove', (e) => {
    const now = performance.now();

    if (now - lastSent < 25) return;

    lastSent = now;

    chrome.runtime.sendMessage({
      type: 'CS_HOST_CURSOR',
      x: e.clientX / Math.max(1, innerWidth),
      y: e.clientY / Math.max(1, innerHeight),
      visible: true,
      viewport: {
        width: innerWidth,
        height: innerHeight
      }
    }).catch(() => {});

  }, { passive: true });

  window.addEventListener('pointerleave', () =>
    chrome.runtime.sendMessage({
      type: 'CS_HOST_CURSOR',
      x: 0,
      y: 0,
      visible: false,
      viewport: {
        width: innerWidth,
        height: innerHeight
      }
    }).catch(() => {})
  );

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'CS_REMOTE_CURSOR') {
      const el = ensureCursor();

      el.style.display = msg.visible ? 'block' : 'none';

      el.style.left =
        `${Math.max(0, Math.min(1, msg.x)) * innerWidth}px`;

      el.style.top =
        `${Math.max(0, Math.min(1, msg.y)) * innerHeight}px`;

    } else if (msg.type === 'CS_CONTROL_REQUEST') {
      showControlRequest();

    } else if (msg.type === 'CS_CONTROL_STATE') {
      showControlState(msg.enabled);
    }
  });
})();
