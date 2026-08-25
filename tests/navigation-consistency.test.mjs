import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const userPages = [
    "adoption-history.html", "application.html", "apply.html", "appointment.html", "browse.html",
    "dashboard.html", "messages.html", "pet-details.html", "profile.html", "saved-pets.html"
];
const adminPages = [
    "add-pet.html", "application-details.html", "dashboard.html", "home-evaluation.html",
    "messages.html", "pet-details.html", "schedule-visit.html"
];

test("all authenticated pages render only the reserved shared-header mount", async () => {
    for (const [area, pages] of [["user", userPages], ["admin", adminPages]]) {
        for (const page of pages) {
            const html = await readFile(new URL(`../${area}/${page}`, import.meta.url), "utf8");
            assert.equal((html.match(/id="authenticatedHeader"/g) || []).length, 1, `${area}/${page}`);
            assert.equal((html.match(/authenticated-header\.mjs/g) || []).length, 1, `${area}/${page}`);
            assert.match(html, /<header id="authenticatedHeader" class="min-h-16"/,
                `${area}/${page} reserves header height before initialization`);
            assert.doesNotMatch(html, /<nav\b/, `${area}/${page} must not paint a legacy header`);
            assert.doesNotMatch(html, /mobile-nav\.js|logoutBtn\.addEventListener|notificationBellBtn\.addEventListener/,
                `${area}/${page} must not install obsolete header handlers`);
        }
    }
});

test("shared adopter header exposes every existing main route once for desktop and mobile", async () => {
    const header = await readFile(new URL("../authenticated-header.mjs", import.meta.url), "utf8");
    const userItems = header.match(/const userItems = \[([\s\S]*?)\n    \];/)?.[1] || "";
    const routes = [
        ["dashboard.html", "Dashboard"], ["browse.html", "Browse Pets"],
        ["application.html", "My Applications"], ["appointment.html", "Home Visits"],
        ["adoption-history.html", "Adoption History"], ["messages.html", "Messages"],
        ["saved-pets.html", "Saved Pets"], ["profile.html", "Profile"]
    ];
    for (const [route, label] of routes) {
        assert.equal(userItems.split(`["${route}", "${label}"`).length - 1, 1, `${label} should be configured once`);
        await access(new URL(`../user/${route}`, import.meta.url));
    }
    assert.match(header, /data-desktop-navigation/);
    assert.match(header, /data-mobile-navigation/);
    assert.match(header, /aria-current="page"/);
    assert.match(header, /id="headerMenuButton"/);
    assert.match(header, /querySelectorAll\("\[data-auth-logout\]"\)/);
});

test("shared admin header preserves existing dashboard tabs and routes", async () => {
    const header = await readFile(new URL("../authenticated-header.mjs", import.meta.url), "utf8");
    const adminItems = header.match(/const adminItems = \[([\s\S]*?)\n    \];/)?.[1] || "";
    for (const tab of ["overview", "applications", "profiles", "pets", "visits"]) {
        assert.match(adminItems, new RegExp(`dashboard\\.html#${tab}`));
    }
    for (const route of ["dashboard.html", "add-pet.html", "messages.html", "schedule-visit.html"]) {
        await access(new URL(`../admin/${route}`, import.meta.url));
    }
    assert.match(header, /window\.switchTab\(tab\)/);
    assert.match(header, /setAdminActiveNavigation\(tab\)/);
    assert.match(header, /window\.switchTab\.sharedHeaderConnected = true/);
    assert.match(header, /window\.switchTab\?\.\(initialTab\)/);
});

test("notification dropdown is local, viewport-safe, and has one set of element ids", async () => {
    const header = await readFile(new URL("../authenticated-header.mjs", import.meta.url), "utf8");
    for (const id of ["notificationBellBtn", "notificationsPanel", "notificationsList", "notificationsCount"]) {
        assert.equal((header.match(new RegExp(`id="${id}"`, "g")) || []).length, 1, id);
    }
    assert.match(header, /data-notification-root/);
    assert.match(header, /fixed left-3 right-3 top-\[4\.5rem\]/);
    assert.match(header, /sm:absolute sm:left-auto sm:right-0 sm:top-full/);
    assert.match(header, /max-h-\[min\(24rem,calc\(100vh-6rem\)\)\] overflow-y-auto/);
    assert.match(header, /z-\[100\]/);
    assert.doesNotMatch(header, /dashboard\.html#notifications|location\.(?:href|replace)[^\n]*dashboard\.html/);
});
