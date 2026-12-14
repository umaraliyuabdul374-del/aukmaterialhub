# Class Rep Invitations

The class-rep area is invite-only. Admins can send, review, resend, and cancel pending email invitations from `/admin.html`. Resending creates a fresh one-use link and invalidates the previous link. Reps use the invitation link to set a password, then sign in from the Class Rep PDF Upload screen. Invitation links expire after 24 hours, and rep sessions expire after 7 days.

## Configure

1. Copy `.env.example` to `.env`.
2. Set `ADMIN_EMAIL` and configure `ADMIN_PASSWORD_HASH` with `npm run admin:password`. This configures the single admin account; the site has no admin sign-up page.
3. Set `GMAIL_USER` to the Gmail account that sends invitations.
4. Create a Google App Password for that account (2-Step Verification must be enabled) and set it as `GMAIL_APP_PASSWORD`. Do not use the account's normal Gmail password.
5. Set `APP_BASE_URL` to the URL where invitees can reach the app. `http://localhost:3000` is only suitable for local testing; use the app's public HTTPS URL for real class reps.

Start the app with `npm start` or `start.bat`, then open `http://localhost:3000/admin.html` and sign in with the configured admin email and password. The password is stored as a salted scrypt hash in `.env`, not as plain text.

Rep accounts are created only by redeeming a valid invitation. Passwords are stored as scrypt hashes, the raw invitation token is not stored, and the upload endpoint requires a server-verified rep session.
