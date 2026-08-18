# Feedsight Production Website Deployment

This copy is configured for Firebase project `feedsight-production`.

## Before deploying

1. Confirm Email/Password Authentication is enabled.
2. Confirm Cloud Firestore exists.
3. Confirm Realtime Database exists at:
   `https://feedsight-production-default-rtdb.asia-southeast1.firebasedatabase.app`
4. Provision Firebase Storage before deploying `storage.rules` or using pet image uploads.
5. Keep the old Firebase projects available until production testing is complete.

## Brevo authentication emails

Signup verification and forgot-password emails are sent through Brevo templates
from callable Cloud Functions. Reset links open the website's
`reset-password.html` handler, which verifies the one-time code with Firebase
before accepting a new password.

1. In Brevo, create and activate transactional template `1` for verification and
   template `2` for password reset. Both templates must use a verified sender.
2. Use `{{ params.USER_NAME }}` for the recipient name and
   `{{ params.ACTION_URL }}` for the verification/reset button URL.
3. In Brevo's **SMTP & API > API Keys** tab, create an API v3 key. Do not use the
   SMTP key from the SMTP tab.
4. Store the key securely (without quotes or extra spaces), then redeploy the two
   functions so they bind the new secret version:

```bash
firebase functions:secrets:set BREVO_API_KEY
firebase deploy --only functions:sendVerificationEmail,functions:sendPasswordResetEmailCustom
```

The template IDs and return URL default to `1`, `2`, and
`https://feedsight-production.web.app`. They can be overridden with the
`BREVO_VERIFY_TEMPLATE_ID`, `BREVO_RESET_TEMPLATE_ID`, and `APP_BASE_URL`
Firebase parameter values during deployment.

## First admin account

New website sign-ups are intentionally created with `role: "user"`.
To create the first administrator:

1. Create/sign up the administrator account.
2. In Firestore, open `users/{UID}` for that account.
3. Change `role` to `admin` from the Firebase Console using an authorized project owner/editor account.

The production Firestore rules prevent ordinary users from changing their own role.

## Deploy

From this folder after installing Firebase CLI:

```bash
firebase login
firebase use feedsight-production
firebase deploy
```

If Storage has not been provisioned yet, deploy Hosting and Firestore rules first:

```bash
firebase deploy --only hosting,firestore:rules
```

Then provision Storage and deploy its rules:

```bash
firebase deploy --only storage
```

## Verification

After deployment:

- Open `https://feedsight-production.web.app/`.
- Create a test user and verify a `users/{UID}` document is created.
- Verify the email verification link returns to the new production site.
- Request a password reset and verify Brevo template `2` arrives and its link works.
- Create an admin account as described above and test the admin portal.
- Test pet image upload only after Storage is provisioned and its rules are deployed.
