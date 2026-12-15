const acceptForm = document.getElementById('acceptForm');
const acceptStatus = document.getElementById('status');
const inviteToken = new URLSearchParams(location.hash.slice(1)).get('token');

document.querySelectorAll('[data-toggle-password]').forEach((button) => {
  button.addEventListener('click', () => {
    const input = document.getElementById(button.dataset.togglePassword);
    const shouldShow = input.type === 'password';
    input.type = shouldShow ? 'text' : 'password';
    button.setAttribute('aria-label', shouldShow ? 'Hide password' : 'Show password');
    button.title = shouldShow ? 'Hide password' : 'Show password';
  });
});

if (inviteToken) {
  history.replaceState(null, '', `${location.pathname}${location.search}`);
} else {
  acceptForm.hidden = true;
  acceptStatus.className = 'error';
  acceptStatus.textContent = 'Invitation link is missing or invalid. Ask the administrator for a new invitation.';
}

acceptForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = document.getElementById('password').value;
  const confirmPassword = document.getElementById('confirmPassword').value;

  if (!inviteToken) return;
  if (password !== confirmPassword) {
    acceptStatus.className = 'error';
    acceptStatus.textContent = 'The passwords do not match.';
    return;
  }

  acceptStatus.className = '';
  acceptStatus.textContent = 'Activating account...';
  try {
    const res = await fetch('/api/rep/invites/accept', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inviteToken, password })
    });
    const data = await res.json();
    if (!res.ok) {
      acceptStatus.className = 'error';
      acceptStatus.textContent = data.error || 'Could not activate this invitation.';
      return;
    }

    acceptForm.hidden = true;
    acceptStatus.className = 'success';
    acceptStatus.textContent = 'Your class-rep account is active. Continue to the hub and open Class Rep PDF Upload.';
  } catch {
    acceptStatus.className = 'error';
    acceptStatus.textContent = 'Could not connect to the server. Please try again.';
  }
});
