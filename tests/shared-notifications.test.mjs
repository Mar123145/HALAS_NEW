import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const headerUrl = new URL("../authenticated-header.mjs", import.meta.url);

function functionBody(source, name) {
    const match = source.match(new RegExp(`function ${name}\\([^)]*\\) \\{([\\s\\S]*?)\\n        \\}`));
    assert.ok(match, `expected ${name}`);
    return match[1];
}

test("one shared notification controller supports admin and adopter audiences", async () => {
    const header = await readFile(headerUrl, "utf8");

    assert.match(header, /\$\{notificationMarkup\(\)\}/);
    assert.match(header, /where\("audience", "==", "admin"\)/);
    assert.match(header, /where\("userId", "==", user\.uid\)/);
    assert.match(header, /isAdmin \? audience === "admin" : audience !== "admin"/);
    assert.equal((header.match(/notificationButton\.addEventListener\("click"/g) || []).length, 1);
    assert.equal((header.match(/onAuthStateChanged\(auth/g) || []).length, 1);
    assert.doesNotMatch(header, /onSnapshot\(/);
});

test("unread badge displays the count and hides at zero", async () => {
    const header = await readFile(headerUrl, "utf8");
    const body = functionBody(header, "updateBadge");
    const runUpdate = new Function("visibleNotifications", "notificationCount", body);

    const toggles = [];
    const badge = {
        textContent: "",
        classList: { toggle: (name, hidden) => toggles.push([name, hidden]) }
    };
    runUpdate([{ status: "unread" }, { status: "read" }, {}], badge);
    assert.equal(badge.textContent, "2");
    assert.deepEqual(toggles.at(-1), ["hidden", false]);

    runUpdate([{ status: "read" }], badge);
    assert.equal(badge.textContent, "0");
    assert.deepEqual(toggles.at(-1), ["hidden", true]);
});

test("opening the bell stays on-page and marks loaded notifications read optimistically", async () => {
    const header = await readFile(headerUrl, "utf8");
    const markStart = header.indexOf("async function markNotificationsRead");
    const localUpdate = header.indexOf("visibleNotifications = visibleNotifications.map", markStart);
    const badgeUpdate = header.indexOf("updateBadge();", localUpdate);
    const commit = header.indexOf("await batch.commit();", markStart);

    assert.ok(markStart >= 0 && localUpdate > markStart && badgeUpdate > localUpdate && commit > badgeUpdate);
    assert.match(header, /notificationPanel\.classList\.toggle\("hidden", !opening\)/);
    assert.match(header, /await markNotificationsRead\(\)/);
    assert.doesNotMatch(header, /dashboard\.html#notifications|window\.location[^\n]*notification/);
});

test("admin-audience workflows cover the requested staff events including messages", async () => {
    const files = await Promise.all([
        "user/apply.html",
        "user/application.html",
        "user/appointment.html",
        "user/dashboard.html",
        "user/messages.html"
    ].map((path) => readFile(new URL(`../${path}`, import.meta.url), "utf8")));
    const combined = files.join("\n");

    for (const event of [
        "application-submitted",
        "application-withdrawn",
        "home-visit-availability-submitted",
        "home-visit-confirmed",
        "home-visit-change-requested",
        "handover-confirmed",
        "handover-reschedule-requested",
        "message-sent"
    ]) {
        assert.match(combined, new RegExp(event));
    }
    assert.match(files[4], /createWorkflowNotification\(db, `message-sent:\$\{messageDoc\.id\}`/);
    assert.match(files[4], /audience: "admin"/);
});

test("application decision panel remains in normal document flow", async () => {
    const details = await readFile(new URL("../admin/application-details.html", import.meta.url), "utf8");
    const decisionSection = details.match(/<section id="decisionPanel" class="([^"]*)">/);

    assert.ok(decisionSection, "expected the Decision section");
    assert.doesNotMatch(decisionSection[1], /(?:^|\s)(?:sticky|fixed)(?:\s|$)/);
    assert.doesNotMatch(details, /#decisionPanel(?:Sticky)?\s*\{[\s\S]*?position:\s*(?:sticky|fixed)/);
    assert.doesNotMatch(details, /id="decisionPanelSticky"/);
    assert.equal((details.match(/id="decisionActions"/g) || []).length, 1);
});
