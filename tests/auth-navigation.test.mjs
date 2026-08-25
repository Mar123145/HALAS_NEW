import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const userPages = [
    "adoption-history.html",
    "application.html",
    "apply.html",
    "appointment.html",
    "browse.html",
    "dashboard.html",
    "messages.html",
    "pet-details.html",
    "profile.html",
    "saved-pets.html"
];

const adminPages = [
    "add-pet.html",
    "application-details.html",
    "dashboard.html",
    "home-evaluation.html",
    "messages.html",
    "pet-details.html",
    "schedule-visit.html"
];

async function loadPage(area, name) {
    return readFile(new URL(`../${area}/${name}`, import.meta.url), "utf8");
}

test("every adopter-only page installs the shared authentication restoration guard", async () => {
    for (const name of userPages) {
        const html = await loadPage("user", name);
        assert.match(html, /<script type="module" src="\.\.\/protected-page\.mjs"><\/script>/, name);
        assert.doesNotMatch(html, /window\.location\.href = "\.\.\/login\.html"/, name);
        assert.match(html, /window\.location\.replace\("\.\.\/login\.html"\)/, name);
    }
});

test("every admin-only page installs the guard and replaces unauthorized history entries", async () => {
    for (const name of adminPages) {
        const html = await loadPage("admin", name);
        assert.match(html, /<script type="module" src="\.\.\/protected-page\.mjs"><\/script>/, name);
        assert.doesNotMatch(html, /window\.location\.href = "\.\.\/admin-login\.html"/, name);
        assert.doesNotMatch(html, /window\.location\.href = "\.\.\/user\/dashboard\.html"/, name);
        assert.match(html, /window\.location\.replace\("\.\.\/admin-login\.html"\)/, name);
    }
});

test("the shared guard revalidates Firebase authentication on page restoration", async () => {
    const guard = await readFile(new URL("../protected-page.mjs", import.meta.url), "utf8");

    assert.match(guard, /auth\.authStateReady\(\)/);
    assert.match(guard, /onAuthStateChanged\(auth/);
    assert.match(guard, /window\.addEventListener\("pageshow"/);
    assert.match(guard, /window\.location\.replace\(url\)/);
    assert.match(guard, /if \(!user\)/);
    assert.match(guard, /await user\.reload\(\)/);
    assert.match(guard, /!auth\.currentUser\.emailVerified \|\| role !== "user"/);
});

test("the shared guard revalidates the admin role after a cached admin page is restored", async () => {
    const guard = await readFile(new URL("../protected-page.mjs", import.meta.url), "utf8");

    assert.match(guard, /getDoc\(doc\(getFirestore\(app\), "users", user\.uid\)\)/);
    assert.match(guard, /if \(role !== "admin"\) replacePage\(userDashboardUrl\)/);
});

test("the shared guard requires an exact adopter role on adopter-only pages", async () => {
    const guard = await readFile(new URL("../protected-page.mjs", import.meta.url), "utf8");

    assert.match(guard, /if \(isAdminPage\)/);
    assert.match(guard, /role !== "user"/);
    assert.match(guard, /role === "admin" \? adminDashboardUrl : loginUrl/);
});

test("public signup remains outside the protected-page guard", async () => {
    const signup = await loadPage("user", "signup.html");
    assert.doesNotMatch(signup, /protected-page\.mjs/);
});
