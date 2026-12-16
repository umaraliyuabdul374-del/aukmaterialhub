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
const overviewStatus = document.getElementById('overviewStatus');
const invitationRows = document.getElementById('invitationRows');
const invitationSearch = document.getElementById('invitationSearch');
const invitationCount = document.getElementById('invitationCount');
const inviteForm = document.getElementById('inviteForm');
const sendButton = document.getElementById('sendButton');
const loadButton = document.getElementById('loadButton');
const inviteDialog = document.getElementById('inviteDialog');
const closeInviteButton = document.getElementById('closeInviteButton');
const cancelInviteButton = document.getElementById('cancelInviteButton');
const activityList = document.getElementById('activityList');
const overviewPendingList = document.getElementById('overviewPendingList');
const pageTitle = document.getElementById('pageTitle');
const pageDescription = document.getElementById('pageDescription');
const breadcrumbCurrent = document.getElementById('breadcrumbCurrent');
const pendingNavCount = document.getElementById('pendingNavCount');
const teacherInvitationRows = document.getElementById('teacherInvitationRows');
const teacherInvitationSearch = document.getElementById('teacherInvitationSearch');
const teacherInvitationCount = document.getElementById('teacherInvitationCount');
const teacherPendingStatus = document.getElementById('teacherPendingStatus');
const teacherInviteNavCount = document.getElementById('teacherInviteNavCount');
const teacherInviteDialog = document.getElementById('teacherInviteDialog');
const teacherInviteForm = document.getElementById('teacherInviteForm');
const teacherInviteStatus = document.getElementById('teacherInviteStatus');
const sendTeacherInviteButton = document.getElementById('sendTeacherInviteButton');
const closeTeacherInviteButton = document.getElementById('closeTeacherInviteButton');
const cancelTeacherInviteButton = document.getElementById('cancelTeacherInviteButton');
const loadTeacherInvitationsButton = document.getElementById('loadTeacherInvitationsButton');
const newRepInviteButton = document.getElementById('newRepInviteButton');
const newTeacherInviteButton = document.getElementById('newTeacherInviteButton');
let currentAdmin = null;
let invitations = [];
let teacherInvitations = [];
let inviteDialogOpener = null;
let teacherInviteDialogOpener = null;

document.querySelectorAll('[data-toggle-password]').forEach((button) => {
  button.addEventListener('click', () => {
    const input = document.getElementById(button.dataset.togglePassword);
    const shouldShow = input.type === 'password';
    input.type = shouldShow ? 'text' : 'password';
    button.setAttribute('aria-label', shouldShow ? 'Hide password' : 'Show password');
    button.title = shouldShow ? 'Hide password' : 'Show password';
  });
});

const viewCopy = {
  overview: {
    title: 'Overview',
    description: 'A live snapshot of activity across your material hub.',
    breadcrumb: 'OVERVIEW'
  },
  invitations: {
    title: 'Invitations',
    description: 'Compose, track, resend, or revoke class-rep access invitations.',
    breadcrumb: 'INVITATIONS'
  },
  'teacher-invitations': {
    title: 'Teacher invitations',
    description: 'Invite teachers and lecturers to create approved portal accounts.',
    breadcrumb: 'TEACHER INVITATIONS'
  }
};

function setStatus(element, message, type = '') {
  element.className = `status${type ? ` ${type}` : ''}`;
  element.textContent = message;
}

function setAdminView(admin) {
  currentAdmin = admin;
  loginPanel.classList.toggle('hidden', Boolean(admin));
  adminPanel.classList.toggle('hidden', !admin);
  adminIdentity.textContent = admin ? admin.email : '';
  if (admin) showView('overview');
}

function showView(name) {
  const copy = viewCopy[name];
  if (!copy) return;

  document.querySelectorAll('.page-view').forEach((view) => {
    view.classList.toggle('hidden', view.id !== `${name}View`);
  });
  document.querySelectorAll('.nav-link[data-view]').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === name);
    button.setAttribute('aria-current', button.dataset.view === name ? 'page' : 'false');
  });
  pageTitle.textContent = copy.title;
  pageDescription.textContent = copy.description;
  breadcrumbCurrent.textContent = copy.breadcrumb;
  newRepInviteButton.classList.toggle('hidden', name === 'teacher-invitations');
  newTeacherInviteButton.classList.toggle('hidden', name !== 'teacher-invitations');
}

async function adminRequest(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      credentials: 'same-origin',
      headers: options.headers || {}
    });
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error('Cannot reach the app API. Start the server with npm start, then open http://localhost:3000/admin.html.');
    }
    throw error;
  }

  const contentType = response.headers.get('content-type') || '';
  if (response.status !== 204 && !contentType.includes('application/json')) {
    throw new Error('The app returned a page instead of API data. Open the admin page from http://localhost:3000/admin.html.');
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
  title.textContent = primary || '—';
  cell.append(title);
  if (secondary) {
    const detail = document.createElement('span');
    detail.textContent = secondary;
    cell.append(detail);
  }
  return cell;
}

function formatDate(value, options = {}) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Unknown'
    : date.toLocaleString(undefined, options);
}

function formatRelativeTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Time unavailable';
  const minutes = Math.round((date.getTime() - Date.now()) / 60000);
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (Math.abs(minutes) < 60) return formatter.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return formatter.format(hours, 'hour');
  return formatter.format(Math.round(hours / 24), 'day');
}

function formatExpiry(value) {
  const remaining = Date.parse(value) - Date.now();
  if (!Number.isFinite(remaining)) return 'Expiry unknown';
  if (remaining <= 0) return 'Expired';
  const hours = Math.ceil(remaining / 3600000);
  return hours < 24 ? `Expires in ${hours}h` : `Expires in ${Math.ceil(hours / 24)}d`;
}

function renderActivity(items) {
  activityList.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent = 'No recent activity has been recorded yet.';
    activityList.append(empty);
    return;
  }

  const symbols = {
    invitation: 'IN',
    representative: 'RP',
    student: 'ST',
    material: 'PDF'
  };
  for (const item of items) {
    const row = document.createElement('li');
    row.className = 'activity-item';
    const icon = document.createElement('span');
    icon.className = 'activity-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = symbols[item.type] || 'UP';
    const copy = document.createElement('div');
    copy.className = 'activity-copy';
    const title = document.createElement('strong');
    title.textContent = item.title;
    const detail = document.createElement('span');
    detail.textContent = item.detail || '';
    const time = document.createElement('time');
    time.className = 'activity-time';
    time.dateTime = item.at;
    time.textContent = formatRelativeTime(item.at);
    copy.append(title, detail);
    row.append(icon, copy, time);
    activityList.append(row);
  }
}

function renderPendingPreview(items) {
  overviewPendingList.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent = 'No pending invitations. Create one when you are ready to onboard a class rep.';
    overviewPendingList.append(empty);
    return;
  }

  for (const invitation of items.slice(0, 5)) {
    const row = document.createElement('li');
    row.className = 'preview-item';
    const copy = document.createElement('div');
    copy.className = 'preview-main';
    const name = document.createElement('strong');
    name.textContent = invitation.name;
    const detail = document.createElement('span');
    detail.textContent = `${invitation.email} · ${invitation.department}`;
    const expiry = document.createElement('span');
    expiry.className = 'expiry-tag';
    expiry.textContent = formatExpiry(invitation.expiresAt);
    copy.append(name, detail);
    row.append(copy, expiry);
    overviewPendingList.append(row);
  }
}

function renderInvitations() {
  const query = invitationSearch.value.trim().toLowerCase();
  const matching = invitations.filter((invitation) => [
    invitation.name,
    invitation.email,
    invitation.regNumber,
    invitation.department,
    invitation.level
  ].some((value) => String(value || '').toLowerCase().includes(query)));

  invitationRows.replaceChildren();
  invitationCount.textContent = query
    ? `${matching.length} of ${invitations.length} pending invitation${invitations.length === 1 ? '' : 's'}`
    : `${invitations.length} pending invitation${invitations.length === 1 ? '' : 's'}`;

  if (!matching.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 6;
    cell.className = 'table-empty';
    cell.textContent = query ? 'No invitations match your search.' : 'No pending invitations. Create an invitation to get started.';
    row.append(cell);
    invitationRows.append(row);
    return;
  }

  for (const invitation of matching) {
    const row = document.createElement('tr');
    row.append(
      makeCell(invitation.name, `${invitation.email} · ${invitation.regNumber}`),
      makeCell(invitation.department, invitation.level)
    );

    const status = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = 'status-pill';
    badge.textContent = 'Pending';
    status.append(badge);
    row.append(status);

    row.append(
      makeCell(formatDate(invitation.sentAt, { dateStyle: 'medium' })),
      makeCell(formatDate(invitation.expiresAt, { dateStyle: 'medium', timeStyle: 'short' }))
    );

    const actions = document.createElement('td');
    const actionGroup = document.createElement('div');
    actionGroup.className = 'row-actions';
    for (const [action, label, className] of [
      ['resend', 'Resend', 'secondary-button'],
      ['cancel', 'Revoke', 'danger-button']
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = className;
      button.dataset.action = action;
      button.dataset.inviteId = invitation.id;
      button.textContent = label;
      actionGroup.append(button);
    }
    actions.append(actionGroup);
    row.append(actions);
    invitationRows.append(row);
  }
}

function renderTeacherInvitations() {
  const query = teacherInvitationSearch.value.trim().toLowerCase();
  const matching = teacherInvitations.filter((invitation) => [
    invitation.name,
    invitation.email
  ].some((value) => String(value || '').toLowerCase().includes(query)));

  teacherInvitationRows.replaceChildren();
  teacherInvitationCount.textContent = query
    ? `${matching.length} of ${teacherInvitations.length} pending teacher invitation${teacherInvitations.length === 1 ? '' : 's'}`
    : `${teacherInvitations.length} pending teacher invitation${teacherInvitations.length === 1 ? '' : 's'}`;
  teacherInviteNavCount.textContent = String(teacherInvitations.length);

  if (!matching.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 6;
    cell.className = 'table-empty';
    cell.textContent = query
      ? 'No teacher invitations match your search.'
      : 'No pending teacher invitations. Invite a teacher to get started.';
    row.append(cell);
    teacherInvitationRows.append(row);
    return;
  }

  for (const invitation of matching) {
    const row = document.createElement('tr');
    row.append(makeCell(invitation.name), makeCell(invitation.email));
    const status = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = 'status-pill';
    badge.textContent = 'Pending';
    status.append(badge);
    row.append(
      status,
      makeCell(formatDate(invitation.sentAt, { dateStyle: 'medium' })),
      makeCell(formatDate(invitation.expiresAt, { dateStyle: 'medium', timeStyle: 'short' }))
    );

    const actions = document.createElement('td');
    const actionGroup = document.createElement('div');
    actionGroup.className = 'row-actions';
    for (const [action, label, className] of [
      ['resend', 'Resend', 'secondary-button'],
      ['revoke', 'Revoke', 'danger-button']
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = className;
      button.dataset.teacherInviteAction = action;
      button.dataset.teacherInviteId = invitation.id;
      button.textContent = label;
      actionGroup.append(button);
    }
    actions.append(actionGroup);
    row.append(actions);
    teacherInvitationRows.append(row);
  }
}

async function loadOverview() {
  setStatus(overviewStatus, 'Refreshing dashboard...');
  try {
    const data = await adminRequest('/api/admin/overview');
    document.getElementById('metricPending').textContent = data.stats.pendingInvitations;
    document.getElementById('metricReps').textContent = data.stats.activeRepresentatives;
    document.getElementById('metricStudents').textContent = data.stats.studentAccounts;
    document.getElementById('metricMaterials').textContent = data.stats.uploadedMaterials;
    pendingNavCount.textContent = data.stats.pendingInvitations;
    renderActivity(data.activity);
    setStatus(overviewStatus, '');
  } catch (error) {
    setStatus(overviewStatus, error.message || 'Could not load the dashboard.', 'error');
  }
}

async function loadInvitations({ clearStatus = true } = {}) {
  loadButton.disabled = true;
  if (clearStatus) setStatus(pendingStatus, '');
  try {
    const data = await adminRequest('/api/admin/rep-invites');
    invitations = data.invitations;
    renderInvitations();
    renderPendingPreview(invitations);
    pendingNavCount.textContent = invitations.length;
    if (clearStatus) {
      setStatus(pendingStatus, `Updated ${formatDate(new Date(), { timeStyle: 'short' })}.`);
    }
  } catch (error) {
    setStatus(pendingStatus, error.message || 'Could not load invitations.', 'error');
  } finally {
    loadButton.disabled = false;
  }
}

async function loadTeacherInvitations({ clearStatus = true } = {}) {
  if (clearStatus) setStatus(teacherPendingStatus, '');
  loadTeacherInvitationsButton.disabled = true;
  try {
    const data = await adminRequest('/api/admin/teacher-invites');
    teacherInvitations = data.invitations;
    renderTeacherInvitations();
    if (clearStatus) {
      setStatus(teacherPendingStatus, `Updated ${formatDate(new Date(), { timeStyle: 'short' })}.`);
    }
  } catch (error) {
    setStatus(teacherPendingStatus, error.message || 'Could not load teacher invitations.', 'error');
  } finally {
    loadTeacherInvitationsButton.disabled = false;
  }
}

async function refreshWorkspace() {
  await Promise.all([loadOverview(), loadInvitations(), loadTeacherInvitations()]);
}

function openInviteDialog() {
  inviteDialogOpener = document.activeElement;
  inviteDialog.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  setStatus(inviteStatus, '');
  document.getElementById('email').focus();
}

function closeInviteDialog() {
  if (sendButton.disabled) return;
  inviteDialog.classList.add('hidden');
  document.body.style.overflow = '';
  setStatus(inviteStatus, '');
  if (inviteDialogOpener instanceof HTMLElement) inviteDialogOpener.focus();
}

function openTeacherInviteDialog() {
  teacherInviteDialogOpener = document.activeElement;
  teacherInviteDialog.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  setStatus(teacherInviteStatus, '');
  document.getElementById('teacherInviteEmail').focus();
}

function closeTeacherInviteDialog() {
  if (sendTeacherInviteButton.disabled) return;
  teacherInviteDialog.classList.add('hidden');
  document.body.style.overflow = '';
  setStatus(teacherInviteStatus, '');
  if (teacherInviteDialogOpener instanceof HTMLElement) teacherInviteDialogOpener.focus();
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginButton.disabled = true;
  setStatus(loginStatus, 'Verifying your credentials...');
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
    await refreshWorkspace();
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
    invitations = [];
    teacherInvitations = [];
    renderInvitations();
    renderTeacherInvitations();
    setStatus(loginStatus, 'You have signed out.');
  } catch (error) {
    setStatus(overviewStatus, error.message || 'Could not sign out.', 'error');
  } finally {
    logoutButton.disabled = false;
  }
});

document.querySelectorAll('button[data-view]').forEach((button) => {
  button.addEventListener('click', () => showView(button.dataset.view));
});
document.querySelectorAll('[data-open-invite]').forEach((button) => {
  button.addEventListener('click', openInviteDialog);
});
document.querySelectorAll('[data-open-teacher-invite]').forEach((button) => {
  button.addEventListener('click', openTeacherInviteDialog);
});
invitationSearch.addEventListener('input', renderInvitations);
teacherInvitationSearch.addEventListener('input', renderTeacherInvitations);
loadButton.addEventListener('click', refreshWorkspace);
loadTeacherInvitationsButton.addEventListener('click', () => void loadTeacherInvitations());
closeInviteButton.addEventListener('click', closeInviteDialog);
cancelInviteButton.addEventListener('click', closeInviteDialog);
closeTeacherInviteButton.addEventListener('click', closeTeacherInviteDialog);
cancelTeacherInviteButton.addEventListener('click', closeTeacherInviteDialog);
inviteDialog.addEventListener('click', (event) => {
  if (event.target === inviteDialog) closeInviteDialog();
});
teacherInviteDialog.addEventListener('click', (event) => {
  if (event.target === teacherInviteDialog) closeTeacherInviteDialog();
});
document.addEventListener('keydown', (event) => {
  const activeDialog = [inviteDialog, teacherInviteDialog]
    .find((dialog) => !dialog.classList.contains('hidden'));
  if (!activeDialog) return;
  if (event.key === 'Escape') {
    if (activeDialog === inviteDialog) closeInviteDialog();
    else closeTeacherInviteDialog();
    return;
  }
  if (event.key !== 'Tab') return;

  const focusable = [...activeDialog.querySelectorAll(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])'
  )];
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
});

inviteForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentAdmin) return;

  sendButton.disabled = true;
  setStatus(inviteStatus, 'Sending the message and secure invitation...');
  try {
    await adminRequest('/api/admin/rep-invites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: document.getElementById('email').value,
        regNumber: document.getElementById('regNumber').value,
        name: document.getElementById('name').value,
        department: document.getElementById('department').value,
        level: document.getElementById('level').value,
        message: document.getElementById('message').value
      })
    });
    inviteForm.reset();
    inviteDialog.classList.add('hidden');
    document.body.style.overflow = '';
    showView('invitations');
    await refreshWorkspace();
    setStatus(pendingStatus, 'Invitation email sent. Its activation link expires in 24 hours.', 'success');
  } catch (error) {
    setStatus(inviteStatus, error.message || 'Could not send the invitation.', 'error');
  } finally {
    sendButton.disabled = false;
  }
});

teacherInviteForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!currentAdmin) return;

  sendTeacherInviteButton.disabled = true;
  setStatus(teacherInviteStatus, 'Sending a secure teacher invitation...');
  try {
    const result = await adminRequest('/api/admin/teacher-invites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: document.getElementById('teacherInviteEmail').value,
        name: document.getElementById('teacherInviteName').value,
        message: document.getElementById('teacherInviteMessage').value
      })
    });
    teacherInviteForm.reset();
    teacherInviteDialog.classList.add('hidden');
    document.body.style.overflow = '';
    showView('teacher-invitations');
    await refreshWorkspace();
    setStatus(teacherPendingStatus, teacherInviteDeliveryMessage(result.delivery), result.delivery.email && result.delivery.sms ? 'success' : 'error');
  } catch (error) {
    setStatus(teacherInviteStatus, error.message || 'Could not send the teacher invitation.', 'error');
  } finally {
    sendTeacherInviteButton.disabled = false;
  }
});

invitationRows.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action][data-invite-id]');
  if (!button) return;

  const { action, inviteId } = button.dataset;
  if (action === 'cancel' && !window.confirm('Revoke this invitation? The activation link will stop working immediately.')) {
    return;
  }

  button.disabled = true;
  setStatus(pendingStatus, action === 'resend' ? 'Sending a new invitation link...' : 'Revoking invitation...');
  try {
    if (action === 'resend') {
      await adminRequest(`/api/admin/rep-invites/${encodeURIComponent(inviteId)}/resend`, {
        method: 'POST'
      });
      await refreshWorkspace();
      setStatus(pendingStatus, 'A fresh invitation was sent. The previous link is invalid.', 'success');
    } else {
      await adminRequest(`/api/admin/rep-invites/${encodeURIComponent(inviteId)}`, {
        method: 'DELETE'
      });
      await refreshWorkspace();
      setStatus(pendingStatus, 'Invitation revoked. Its activation link can no longer be used.', 'success');
    }
  } catch (error) {
    setStatus(pendingStatus, error.message || 'Could not update this invitation.', 'error');
  } finally {
    button.disabled = false;
  }
});

teacherInvitationRows.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-teacher-invite-action][data-teacher-invite-id]');
  if (!button) return;

  const { teacherInviteAction: action, teacherInviteId: inviteId } = button.dataset;
  if (action === 'revoke' && !window.confirm('Revoke this teacher invitation? Its activation link will stop working immediately.')) {
    return;
  }

  button.disabled = true;
  setStatus(teacherPendingStatus, action === 'resend' ? 'Sending a fresh teacher invitation...' : 'Revoking teacher invitation...');
  try {
    if (action === 'resend') {
      const result = await adminRequest(`/api/admin/teacher-invites/${encodeURIComponent(inviteId)}/resend`, {
        method: 'POST'
      });
      await refreshWorkspace();
      setStatus(teacherPendingStatus, teacherInviteDeliveryMessage(result.delivery, true), result.delivery.email && result.delivery.sms ? 'success' : 'error');
    } else {
      await adminRequest(`/api/admin/teacher-invites/${encodeURIComponent(inviteId)}`, {
        method: 'DELETE'
      });
      await refreshWorkspace();
      setStatus(teacherPendingStatus, 'Teacher invitation revoked.', 'success');
    }
  } catch (error) {
    setStatus(teacherPendingStatus, error.message || 'Could not update the teacher invitation.', 'error');
  } finally {
    button.disabled = false;
  }
});

function teacherInviteDeliveryMessage(delivery, resent = false) {
  const action = resent ? 'Fresh invitation link' : 'Invitation link';
  if (!delivery?.smsRequested) {
    return resent
      ? 'A fresh invitation link was sent by email. The old link is invalid.'
      : 'Teacher invitation email sent. The link expires in 24 hours.';
  }
  const destination = [
    delivery?.email ? 'email' : '',
    delivery?.sms ? 'SMS' : ''
  ].filter(Boolean).join(' and ');
  const failed = [
    delivery?.email ? '' : 'email',
    delivery?.sms === false ? 'SMS' : ''
  ].filter(Boolean);
  if (delivery?.sms === null) {
    return `${action} sent by email. SMS is not configured; add Twilio settings in Render to enable mobile alerts.`;
  }
  if (failed.length) {
    return `${action} sent by ${destination}. ${failed.join(' and ')} delivery failed; the sent link remains active.`;
  }
  return resent
    ? 'A fresh invitation link was sent by email and SMS. The old link is invalid.'
    : 'Teacher invitation sent by email and SMS. The link expires in 24 hours.';
}

async function restoreAdminSession() {
  try {
    const data = await adminRequest('/api/admin/session');
    setAdminView(data.admin);
    await refreshWorkspace();
  } catch (error) {
    setAdminView(null);
    if (error.message.includes('sign in')) {
      setStatus(loginStatus, 'Sign in with the configured admin email and password.');
    } else {
      setStatus(loginStatus, error.message, 'error');
    }
  }
}

void restoreAdminSession();
