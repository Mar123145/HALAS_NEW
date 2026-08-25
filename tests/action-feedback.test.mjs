import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function page(path) {
    return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}

test("saved-pet actions confirm successful saves and removals", async () => {
    const [browse, savedPets] = await Promise.all([
        page("user/browse.html"),
        page("user/saved-pets.html")
    ]);

    assert.match(browse, /title: "Pet Saved",\s*tone: "green"/);
    assert.match(browse, /title: "Saved Pet Removed",\s*tone: "green"/);
    assert.match(savedPets, /title: "Saved Pet Removed",\s*tone: "green"/);
});

test("adopter and admin messaging confirm successful sends", async () => {
    const [adopterMessages, adminMessages] = await Promise.all([
        page("user/messages.html"),
        page("admin/messages.html")
    ]);

    assert.match(adopterMessages, /adminNotificationSent \? "Message Sent" : "Message Sent, Notification Failed"/);
    assert.match(adopterMessages, /adminNotificationSent \? "green" : "amber"/);
    assert.match(adopterMessages, /const success = tone === "green"/);
    assert.match(adminMessages, /notificationSent \? "Reply Sent" : "Reply Sent, Notification Failed"/);
    assert.match(adminMessages, /catch \(notificationError\)/);
    assert.match(adminMessages, /notificationSent \? "green" : "amber"/);
});

test("admin dashboard write actions provide success feedback", async () => {
    const dashboard = await page("admin/dashboard.html");

    assert.match(dashboard, /const isSuccess = tone === "green"/);
    for (const title of [
        "Application Updated",
        "Animal Status Updated",
        "Home Visit Cancelled",
        "Animal Published",
        "Listing Unpublished",
        "Visit Request Resolved"
    ]) {
        assert.match(dashboard, new RegExp(`title: .*${title}|title: "${title}"`));
    }
    assert.match(dashboard, /if \(!notificationWarningShown\)/);
});

test("application details confirms each committed lifecycle action", async () => {
    const details = await page("admin/application-details.html");

    assert.match(details, /const isSuccess = tone === "green"/);
    for (const title of [
        "Availability Requested",
        "Application Updated",
        "Handover Proposed",
        "Adoption Completed",
        "Adoption Cancelled"
    ]) {
        assert.match(details, new RegExp(title));
    }
    assert.match(details, /tone: notified \? "green" : "amber"/);
});
