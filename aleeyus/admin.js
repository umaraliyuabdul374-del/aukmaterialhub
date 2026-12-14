const loginPanel = document.getElementById('loginPanel');
const adminPanel = document.getElementById('adminPanel');
const loginForm = document.getElementById('loginForm');
const adminEmailInput = document.getElementById('adminEmail');
const adminPasswordInput = document.getElementById('adminPassword');
const loginButton = document.getElementById('loginButton');
const loginStatus = document.getElementById('loginStatus');
const adminIdentity = document.getElementById('adminIdentity');
const logoutButton = document.getElementById('logoutButton');
const inviteStatus = document.getElementById('inviteStatus');
const pendingStatus = document.getElementById('pendingStatus');
const invitationRows = document.getElementById('invitationRows');
const inviteForm = document.getElementById('inviteForm');
const sendButton = document.getElementById('sendButton');
const loadButton = document.getElementById('loadButton');
let currentAdmin = null;

function setStatus(element, message, type = '') {
  element.className = `status${type ? ` ${type}` : ''}`;
  element.textContent = message;
}

function setAdminView(admin) {
  currentAdmin = admin;
  loginPanel.classList.toggle('hidden', Boolean(admin));
  adminPanel.classList.toggle('hidden', !admin);
  adminIdentity.textContent = admin ? `Signed in as ${admin.email}` : '';
}

async function adminRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    credentials: 'same-origin',
    headers: options.headers || {}
  });
  const contentType = response.headers.get('content-type') || '';
  if (response.status !== 204 && !contentType.includes('application/json')) {
    throw new Error('Could not reach the app API. Start the app with npm start and open this page from the app server.');
  }
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) {
    if (response.status === 401 && currentAdmin && url !== '/api/admin/login') {
      setAdminView(null);
      setStatus(loginStatus, 'Your admin session expired. Please sign in again.', 'error');
    }
    throw new Error(data?.error || `Request failed (${response.status}).`);
  }
  return data;
}

function makeCell(primary, secondary) {
  const cell = document.createElement('td');
  const title = document.createElement('strong');
  title.textContent = primary;
  const detail = document.createElement('span');
  detail.textContent = secondary;
  cell.append(title, detail);
  return cell;
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString();
}

function renderInvitations(invitations) {
  invitationRows.replaceChildren();
  if (!invitations.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 4;
    cell.className = 'empty';
    cell.textContent = 'There are no pending invitations.';
    row.append(cell);
    invitationRows.append(row);
    return;
  }

  for (const invitation of invitations) {
    const row = document.createElement('tr');
    row.append(
      makeCell(invitation.name, `${invitation.email} · ${invitation.regNumber}`),
      makeCell(invitation.department, invitation.level),
      makeCell(formatDate(invitation.expiresAt), invitation.sentAt ? `Sent ${formatDate(invitation.sentAt)}` : ''),
    );

    const actions = document.createElement('td');
    actions.className = 'actions';
    for (const [action, label, className] of [
      ['resend', 'Resend', 'secondary'],
      ['cancel', 'Cancel', 'danger']
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = className;
      button.dataset.action = action;
      button.dataset.inviteId = invitation.id;
      button.textContent = label;
      actions.append(button);
    }
    row.append(actions);
    invitationRows.append(row);
  }
}

async function loadInvitations({ clearPendingStatus = true } = {}) {
  if (!currentAdmin) return;

  loadButton.disabled = true;
  if (clearPendingStatus) setStatus(pendingStatus, '');
  setStatus(pendingStatus, 'Loading invitations...');
  try {
    const data = await adminRequest('/api/admin/rep-invites');
    renderInvitations(data.invitations);
    setStatus(pendingStatus, `Loaded ${data.invitations.length} pending invitation${data.invitations.length === 1 ? '' : 's'}.`, 'success');
  } catch (error) {
    setStatus(pendingStatus, error.message || 'Could not load invitations.', 'error');
  } finally {
    loadButton.disabled = false;
  }
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginButton.disabled = true;
  setStatus(loginStatus, 'Signing in...');
  try {
    const data = await adminRequest('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: adminEmailInput.value,
        password: adminPasswordInput.value
      })
    });
    adminPasswordInput.value = '';
    setAdminView(data.admin);
    setStatus(loginStatus, '');
    await loadInvitations();
  } catch (error) {
    adminPasswordInput.value = '';
    setStatus(loginStatus, error.message || 'Could not sign in.', 'error');
  } finally {
    loginButton.disabled = false;
  }
});

logoutButton.addEventListener('click', async () => {
  logoutButton.disabled = true;
  try {
    await adminRequest('/api/admin/logout', { method: 'POST' });
    setAdminView(null);
    renderInvitations([]);
    setStatus(loginStatus, 'You have signed out.', 'success');
  } catch (error) {
    setStatus(pendingStatus, error.message || 'Could not sign out.', 'error');
  } finally {
    logoutButton.disabled = false;
  }
});

loadButton.addEventListener('click', loadInvitations);

inviteForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentAdmin) return;

  sendButton.disabled = true;
  setStatus(inviteStatus, 'Sending invitation email...');
  try {
    await adminRequest('/api/admin/rep-invites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: document.getElementById('email').value,
        regNumber: document.getElementById('regNumber').value,
        name: document.getElementById('name').value,
        department: document.getElementById('department').value,
        level: document.getElementById('level').value
      })
    });
    inviteForm.reset();
    setStatus(inviteStatus, 'Invitation sent. It expires in 24 hours.', 'success');
    await loadInvitations();
  } catch (error) {
    setStatus(inviteStatus, error.message || 'Could not send the invitation.', 'error');
  } finally {
    sendButton.disabled = false;
  }
});

invitationRows.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action][data-invite-id]');
  if (!button) return;

  const { action, inviteId } = button.dataset;
  if (action === 'cancel' && !window.confirm('Cancel this invitation? Its activation link will stop working.')) {
    return;
  }

  button.disabled = true;
  setStatus(pendingStatus, action === 'resend' ? 'Sending a new invitation link...' : 'Canceling invitation...');
  try {
    if (action === 'resend') {
      await adminRequest(`/api/admin/rep-invites/${encodeURIComponent(inviteId)}/resend`, {
        method: 'POST'
      });
      setStatus(pendingStatus, 'New invitation sent. The old link is no longer valid.', 'success');
    } else {
      await adminRequest(`/api/admin/rep-invites/${encodeURIComponent(inviteId)}`, {
        method: 'DELETE'
      });
      setStatus(pendingStatus, 'Invitation canceled.', 'success');
    }
    await loadInvitations({ clearPendingStatus: false });
  } catch (error) {
    setStatus(pendingStatus, error.message || 'Could not update this invitation.', 'error');
  } finally {
    button.disabled = false;
  }
});

async function restoreAdminSession() {
  try {
    const data = await adminRequest('/api/admin/session');
    setAdminView(data.admin);
    await loadInvitations();
  } catch (error) {
    setAdminView(null);
    setStatus(
      loginStatus,
      error.message.includes('sign in') ? 'Sign in with the configured admin email and password.' : error.message,
      error.message.includes('sign in') ? '' : 'error'
    );
  }
}

void restoreAdminSession();
