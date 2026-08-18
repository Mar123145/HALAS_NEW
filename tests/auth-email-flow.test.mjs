import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const load = (path) => readFile(new URL(path, root), "utf8");

test("signup sends the verification template through an authenticated callable", async () => {
    const [signup, functionsSource] = await Promise.all([
        load("user/signup.html"),
        load("functions/index.js")
    ]);

    assert.match(signup, /httpsCallable\(\s*functions,\s*"sendVerificationEmail"/);
    assert.doesNotMatch(signup, /sendEmailVerification/);
    assert.match(functionsSource, /if \(!request\.auth\)/);
    assert.match(functionsSource, /VERIFY_TEMPLATE_ID\.value\(\)/);
    assert.match(functionsSource, /ACTION_URL:\s*verificationLink/);
});

test("forgot password sends Firebase's secure reset link through the Brevo template", async () => {
    const [forgotPassword, resetPassword, functionsSource] = await Promise.all([
        load("forgot-password.html"),
        load("reset-password.html"),
        load("functions/index.js")
    ]);

    assert.match(
        forgotPassword,
        /httpsCallable\(\s*functions,\s*"sendPasswordResetEmailCustom"/
    );
    assert.doesNotMatch(forgotPassword, /sendPasswordResetEmail\(auth/);
    assert.match(functionsSource, /generatePasswordResetLink\(/);
    assert.match(
        functionsSource,
        /useCustomActionHandler\(\s*firebaseResetLink,\s*"reset-password\.html"/
    );
    assert.match(functionsSource, /RESET_TEMPLATE_ID\.value\(\)/);
    assert.match(functionsSource, /ACTION_URL:\s*resetLink/);
    assert.match(resetPassword, /verifyPasswordResetCode\(auth, actionCode\)/);
    assert.match(
        resetPassword,
        /confirmPasswordReset\(auth, actionCode, newPasswordInput\.value\)/
    );
    assert.match(resetPassword, /mode !== "resetPassword" \|\| !actionCode/);
});

test("signup reports post-creation email failures without claiming signup failed", async () => {
    const signup = await load("user/signup.html");
    const failureStart = signup.indexOf(
        'console.error("Verification email request failed.", error);'
    );
    const successStart = signup.indexOf(
        '"success",\n                "Verify Your Email"',
        failureStart
    );

    assert.notEqual(failureStart, -1);
    assert.notEqual(successStart, -1);
    const emailFailure = signup.slice(failureStart, successStart);

    assert.match(emailFailure, /Account Created .* Email Not Sent/);
    assert.doesNotMatch(emailFailure, /Signup Failed/);
});
