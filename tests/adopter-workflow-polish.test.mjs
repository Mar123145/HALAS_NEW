import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const dashboardUrl = new URL("../user/dashboard.html", import.meta.url);
const messagesUrl = new URL("../user/messages.html", import.meta.url);

test("adopter dashboard excludes admin-audience notifications from its feed and badge", async () => {
    const dashboard = await readFile(dashboardUrl, "utf8");

    assert.match(dashboard, /notification\.audience \|\| "adopter"/);
    assert.match(dashboard, /toLowerCase\(\) !== "admin"/);
    assert.match(dashboard, /adopterNotifications = notifications\.filter\(isAdopterVisibleNotification\)/);
    assert.match(dashboard, /renderNotifications\(adopterNotifications\)/);
    assert.match(dashboard, /const unreadNotifications = adopterNotifications\.filter/);
});

test("opening the adopter notification feed marks its unread records read and refreshes the badge", async () => {
    const dashboard = await readFile(dashboardUrl, "utf8");

    assert.match(dashboard, /const batch = writeBatch\(db\)/);
    assert.match(dashboard, /batch\.update\(doc\(db, "notifications", item\.id\), \{/);
    assert.match(dashboard, /status: "read"/);
    assert.match(dashboard, /updatedAt: serverTimestamp\(\)/);
    assert.match(dashboard, /await batch\.commit\(\)/);
    assert.match(dashboard, /updateNotificationBadge\(remainingUnread\.length\)/);
    assert.match(dashboard, /if \(isOpening\) await markAdopterNotificationsRead\(\)/);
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
