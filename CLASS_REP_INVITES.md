# Class Rep Invitations

The class-rep area is invite-only. Admins can review hub activity and manage pending class-rep invitations from `/admin.html`. They can write a personal message, resend an invitation, or permanently revoke its activation link. The email includes the message and a one-use activation link. Resending creates a fresh link, preserves the message, and invalidates the previous link. Reps use the invitation link to set a password, then sign in from the Class Rep PDF Upload screen. Invitation links expire after 24 hours, and rep sessions expire after 7 days.

## Configure

1. Copy `.env.example` to `.env`.
2. Set `ADMIN_EMAIL` and configure `ADMIN_PASSWORD_HASH` with `npm run admin:password`. This configures the single admin account; the site has no admin sign-up page.
3. Set `GMAIL_USER` to the Gmail account that sends invitations.
4. Create a Google App Password for that account (2-Step Verification must be enabled) and set it as `GMAIL_APP_PASSWORD`. Do not use the account's normal Gmail password.
5. Set `APP_BASE_URL` to the URL where invitees can reach the app. `http://localhost:3000` is only suitable for local testing; use the app's public HTTPS URL for real class reps.

Start the app with `npm start` or `start.bat`, then open `http://localhost:3000/admin.html` and sign in with the configured admin email and password. The password is stored as a salted scrypt hash in `.env`, not as plain text.

Rep accounts are created only by redeeming a valid invitation. Passwords are stored as scrypt hashes, the raw invitation token is not stored, and the upload endpoint requires a server-verified rep session.

## Teacher and lecturer portal

Administrators can send individual teacher invitations from **Admin Console → Teacher invitations → Invite teacher**. Enter the teacher's email and mobile number in international format (for example, `+2348012345678`). The invitation link is sent by email and expires after 24 hours; SMS is also sent when Twilio is configured. Email uses `APP_BASE_URL`, `GMAIL_USER`, and `GMAIL_APP_PASSWORD`; SMS uses a Twilio account configured with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER`. Admins can resend or revoke pending teacher invitations; resending invalidates the previous link. Teachers activate the invite at `/teacher.html` by setting a password, then sign in there. For local testing, `APP_BASE_URL=http://localhost:3000` only works for people using that same computer; use the public HTTPS deployment URL for remote invitees.

Teacher passwords must be at least 12 characters. Teacher sessions are stored as hashed, HTTP-only cookies and expire after 30 days. The optional `TEACHER_INVITE_CODE` registration method remains available for administrators who prefer a shared code; generate a long random code, share it only with approved teachers, and keep it out of source control. Changing the code prevents new registrations with the old code but does not disable existing teachers.

Teachers can upload course PDFs, publish assignments with deadlines, build timed multiple-choice tests, review student PDF submissions, grade them with feedback, and export an assignment's grade sheet as CSV. Late assignment PDFs are accepted and marked late. Test answer keys remain server-side; each student gets one timed attempt, and scores are calculated by the server.

Teacher course PDFs and student submissions use Cloudflare R2 when R2 is configured. Otherwise, they are saved under the private `teacher-files` directory inside `DATA_DIR`; they are not served from the public uploads folder.

## Student Google sign-in

Google sign-in verifies the Google account's email. Existing students can sign in when it matches their registered email. New students can complete their profile with a registration number and department after Google verifies their email. If that registration number already belongs to an account, the student must also enter its password to securely link Google. Create a Google OAuth client ID for a web application, add the app's public origin (for example, `https://aukmaterialhub.onrender.com`) as an authorized JavaScript origin, and set `GOOGLE_CLIENT_ID` in the Render environment. Existing password and registration-number sign-in remain available.

## Production deployment

The backend uses local JSON data files for accounts and invitations, and can store PDFs in the configured Cloudflare R2 bucket. The included `render.yaml` configures a Render web service and persistent disk for the JSON data; PDF uploads use R2 when all R2 settings are configured, or the disk-backed uploads directory otherwise. The Starter web service and disk may incur a monthly charge.

Create the service from the repository using Render's Blueprint flow. Set `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `APP_BASE_URL`, `TEACHER_INVITE_CODE`, `GMAIL_USER`, and `GMAIL_APP_PASSWORD` as service environment variables. Teacher SMS invitations also require `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` from Twilio. To enable R2, also set `AWS_ENDPOINT_URL`, `AWS_ACCESS_KEY_ID`, and `AWS_SECRET_ACCESS_KEY`; `AWS_BUCKET_NAME` is configured as `aukmaterialhub`. Never commit `.env` or paste credentials into source files. Set `APP_BASE_URL` to the HTTPS URL Render assigns to the service. Until you own a domain, use that service URL for the site and invitation links. Once you have a full domain, add it as a custom domain in Render, then configure the DNS records Render provides in Cloudflare.
