const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineInt, defineSecret, defineString } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

initializeApp();

const BREVO_API_KEY = defineSecret("BREVO_API_KEY");
const VERIFY_TEMPLATE_ID = defineInt("BREVO_VERIFY_TEMPLATE_ID", { default: 1 });
const RESET_TEMPLATE_ID = defineInt("BREVO_RESET_TEMPLATE_ID", { default: 2 });
const APP_BASE_URL = defineString("APP_BASE_URL", {
    default: "https://feedsight-production.web.app"
});

class BrevoError extends Error {
    constructor(message, { status = 0, code = "unknown" } = {}) {
        super(message);
        this.name = "BrevoError";
        this.status = status;
        this.brevoCode = code;
    }
}

async function getUserName(uid, fallback = "there") {
    try {
        const userDoc = await getFirestore().collection("users").doc(uid).get();
        if (userDoc.exists) {
            const data = userDoc.data();
            return data.firstName || data.name || fallback;
        }
    } catch (error) {
        // A missing profile name should never prevent delivery of an auth email.
        console.warn("Unable to read the user's display name.", { code: error.code });
    }

    return fallback;
}

function getActionCodeSettings() {
    const baseUrl = APP_BASE_URL.value().replace(/\/+$/, "");
    return {
        url: `${baseUrl}/login.html`,
        handleCodeInApp: false
    };
}

function useCustomActionHandler(firebaseActionLink, pageName) {
    const firebaseUrl = new URL(firebaseActionLink);
    const baseUrl = `${APP_BASE_URL.value().replace(/\/+$/, "")}/`;
    const customUrl = new URL(pageName, baseUrl);

    // The one-time code is still generated and validated by Firebase. Only the
    // page that consumes it changes from Firebase's generic UI to our website.
    for (const key of ["mode", "oobCode", "apiKey", "lang", "continueUrl"]) {
        const value = firebaseUrl.searchParams.get(key);
        if (value) customUrl.searchParams.set(key, value);
    }

    return customUrl.toString();
}

async function sendBrevoTemplate({ email, name, templateId, params }) {
    const apiKey = String(BREVO_API_KEY.value() || "").trim();

    // Brevo API v3 keys use the xkeysib- prefix. SMTP keys are not accepted by
    // the REST endpoint and otherwise surface to the browser as a vague 500.
    if (!apiKey.startsWith("xkeysib-")) {
        throw new BrevoError("BREVO_API_KEY is not a Brevo API v3 key.", {
            status: 401,
            code: "invalid-api-key"
        });
    }

    let response;
    try {
        response = await fetch("https://api.brevo.com/v3/smtp/email", {
            method: "POST",
            headers: {
                accept: "application/json",
                "content-type": "application/json",
                "api-key": apiKey
            },
            body: JSON.stringify({
                to: [{ email, name }],
                templateId,
                params
            })
        });
    } catch {
        throw new BrevoError("Unable to reach Brevo.", { code: "network-error" });
    }

    const responseText = await response.text();
    let responseBody = {};
    try {
        responseBody = responseText ? JSON.parse(responseText) : {};
    } catch {
        responseBody = {};
    }

    if (!response.ok) {
        // Do not log the recipient, generated auth URL, or API key.
        console.error("Brevo rejected an auth email.", {
            status: response.status,
            code: responseBody.code || "unknown"
        });
        throw new BrevoError("Brevo rejected the email.", {
            status: response.status,
            code: responseBody.code || "unknown"
        });
    }

    return responseBody;
}

function toEmailHttpsError(error) {
    if (error instanceof HttpsError) return error;

    if (error instanceof BrevoError) {
        if ([400, 401, 403, 404].includes(error.status)) {
            return new HttpsError(
                "failed-precondition",
                "The email service is not configured correctly."
            );
        }
        if (error.status === 429) {
            return new HttpsError(
                "resource-exhausted",
                "The email service is busy. Please try again shortly."
            );
        }
    }

    return new HttpsError(
        "unavailable",
        "The email service is temporarily unavailable. Please try again."
    );
}

exports.sendVerificationEmail = onCall(
    { secrets: [BREVO_API_KEY] },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError("unauthenticated", "You must be signed in.");
        }

        try {
            const user = await getAuth().getUser(request.auth.uid);
            if (!user.email) {
                throw new HttpsError(
                    "failed-precondition",
                    "This account has no email address."
                );
            }
            if (user.emailVerified) {
                return { success: true, alreadyVerified: true };
            }

            const userName = await getUserName(
                user.uid,
                user.displayName || "there"
            );
            const verificationLink = await getAuth().generateEmailVerificationLink(
                user.email,
                getActionCodeSettings()
            );

            await sendBrevoTemplate({
                email: user.email,
                name: userName,
                templateId: VERIFY_TEMPLATE_ID.value(),
                params: {
                    USER_NAME: userName,
                    ACTION_URL: verificationLink
                }
            });

            return { success: true };
        } catch (error) {
            console.error("Verification email delivery failed.", {
                name: error.name,
                code: error.code || error.brevoCode || "unknown"
            });
            throw toEmailHttpsError(error);
        }
    }
);

exports.sendPasswordResetEmailCustom = onCall(
    { secrets: [BREVO_API_KEY] },
    async (request) => {
        const email = String(request.data?.email || "").trim().toLowerCase();
        if (!email) {
            throw new HttpsError("invalid-argument", "Email address is required.");
        }

        let user;
        try {
            user = await getAuth().getUserByEmail(email);
        } catch (error) {
            // Do not reveal whether an address has a Firebase account.
            if (
                error.code === "auth/user-not-found" ||
                error.code === "auth/invalid-email"
            ) {
                return { success: true };
            }
            console.error("Firebase user lookup failed.", { code: error.code });
            throw new HttpsError("unavailable", "Unable to process the request.");
        }

        try {
            const userName = await getUserName(
                user.uid,
                user.displayName || "there"
            );
            const firebaseResetLink = await getAuth().generatePasswordResetLink(
                email,
                getActionCodeSettings()
            );
            const resetLink = useCustomActionHandler(
                firebaseResetLink,
                "reset-password.html"
            );

            await sendBrevoTemplate({
                email,
                name: userName,
                templateId: RESET_TEMPLATE_ID.value(),
                params: {
                    USER_NAME: userName,
                    ACTION_URL: resetLink
                }
            });

            return { success: true };
        } catch (error) {
            console.error("Password reset email delivery failed.", {
                name: error.name,
                code: error.code || error.brevoCode || "unknown"
            });
            throw toEmailHttpsError(error);
        }
    }
);
