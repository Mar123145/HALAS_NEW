import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const dashboardUrl = new URL("../user/dashboard.html", import.meta.url);
const headerUrl = new URL("../authenticated-header.mjs", import.meta.url);
const messagesUrl = new URL("../user/messages.html", import.meta.url);

test("shared adopter header excludes admin-audience notifications from its feed and badge", async () => {
    const header = await readFile(headerUrl, "utf8");

    assert.match(header, /notification\.audience \|\| "adopter"/);
    assert.match(header, /isAdmin \? audience === "admin" : audience !== "admin"/);
    assert.match(header, /\.filter\(isVisibleNotification\)/);
    assert.match(header, /renderNotifications\(\)/);
    assert.match(header, /const unread = visibleNotifications\.filter/);
});

test("opening the shared notification feed marks unread records read and refreshes the badge", async () => {
    const header = await readFile(headerUrl, "utf8");

    assert.match(header, /const batch = writeBatch\(db\)/);
    assert.match(header, /batch\.update\(doc\(db, "notifications", item\.id\), \{/);
    assert.match(header, /status: "read"/);
    assert.match(header, /updatedAt: serverTimestamp\(\)/);
    assert.match(header, /await batch\.commit\(\)/);
    assert.match(header, /updateBadge\(\)/);
    assert.ok(header.indexOf("updateBadge();", header.indexOf("async function markNotificationsRead"))
        < header.indexOf("await batch.commit();", header.indexOf("async function markNotificationsRead")));
    assert.match(header, /await markNotificationsRead\(\)/);
    assert.match(header, /!notificationRoot\.contains\(event\.target\)/);
    assert.match(header, /event\.key === "Escape"/);
});

test("dashboard delegates notifications to the shared header without a duplicate read or listener", async () => {
    const dashboard = await readFile(dashboardUrl, "utf8");

    assert.doesNotMatch(dashboard, /getCollectionDocs\("notifications"/);
    assert.doesNotMatch(dashboard, /notificationBellBtn|notificationsPanel|markAdopterNotificationsRead|writeBatch/);
});

test("approved applications remain selectable as adopter message context", async () => {
    const messages = await readFile(messagesUrl, "utf8");
    const filter = messages.match(/function isOngoingApplication\(app\) \{([\s\S]*?)\n\s*\}/);

    assert.ok(filter, "expected the application context filter");
    assert.doesNotMatch(filter[1], /"approved"/);
    for (const terminalStatus of ["rejected", "cancelled", "withdrawn", "adopted"]) {
        assert.match(filter[1], new RegExp(`"${terminalStatus}"`));
    }
    assert.match(messages, /\.filter\(isOngoingApplication\)/);
    assert.match(messages, /applicationId: app\.id/);
});
