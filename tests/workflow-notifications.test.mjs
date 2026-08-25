import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

function notificationIdFactory(moduleSource) {
    const compactKey = moduleSource.match(/function compactKey\(value\)[\s\S]*?(?=\n\s*export function workflowNotificationId)/)?.[0] || "";
    const idFunction = moduleSource.match(/export function workflowNotificationId\(eventKey, notification\)[\s\S]*?(?=\n\s*export async function)/)?.[0] || "";
    assert.ok(compactKey && idFunction);
    return new Function(`${compactKey}\n${idFunction.replace("export ", "")}\nreturn workflowNotificationId;`)();
}

test("workflow notifications use deterministic documents and skip an existing event", async () => {
    const helper = await source("user/workflow-notifications.mjs");
    const notificationId = notificationIdFactory(helper);
    const payload = { userId: "user-1", audience: "adopter" };

    assert.equal(notificationId("adoption-completed:application-1", payload), notificationId("adoption-completed:application-1", payload));
    assert.notEqual(notificationId("adoption-cancelled:application-1", payload), notificationId("adoption-completed:application-1", payload));
    assert.notEqual(notificationId("adoption-completed:application-1", { ...payload, userId: "user-2" }), notificationId("adoption-completed:application-1", payload));
    assert.match(helper, /doc\(db, "notifications", notificationId\)/);
    assert.match(helper, /if \(existing\.exists\(\)\) return \{ id: notificationId, created: false \}/);
    assert.match(helper, /workflowEventKey: eventKey/);
    assert.doesNotMatch(helper, /addDoc\(/);
});

test("adopter-generated admin alerts preserve existing notification permissions and dedupe on retry", async () => {
    const helper = await source("user/workflow-notifications.mjs");

    assert.match(helper, /if \(payload\.audience === "admin"\)/);
    assert.match(helper, /await setDoc\(notificationRef, payload\)/);
    assert.match(helper, /const existing = await getDoc\(notificationRef\)\.catch/);
    assert.match(helper, /existing\.data\(\)\.userId === notification\.userId/);
    assert.match(helper, /existing\.data\(\)\.audience === "admin"/);
    assert.match(helper, /existing\.data\(\)\.workflowEventKey === eventKey/);
});

test("every adoption workflow surface uses the shared notification helper instead of random IDs", async () => {
    const paths = [
        "admin/application-details.html",
        "admin/dashboard.html",
        "admin/home-evaluation.html",
        "admin/schedule-visit.html",
        "user/apply.html",
        "user/application.html",
        "user/appointment.html",
        "user/dashboard.html"
    ];
    const pages = await Promise.all(paths.map(source));

    for (const [index, page] of pages.entries()) {
        assert.match(page, /createWorkflowNotification/, paths[index]);
        assert.doesNotMatch(page, /addDoc\(collection\(db, "notifications"\)/, paths[index]);
    }
});

test("important transitions have one stable event key and the intended audience", async () => {
    const [details, dashboard, evaluation, scheduler, apply, applications, appointments, adopterDashboard] = await Promise.all([
        source("admin/application-details.html"),
        source("admin/dashboard.html"),
        source("admin/home-evaluation.html"),
        source("admin/schedule-visit.html"),
        source("user/apply.html"),
        source("user/application.html"),
        source("user/appointment.html"),
        source("user/dashboard.html")
    ]);
    const combined = [details, dashboard, evaluation, scheduler, apply, applications, appointments, adopterDashboard].join("\n");

    for (const event of [
        "application-submitted", "application-status", "application-closed", "application-withdrawn",
        "home-visit-availability-requested", "home-visit-availability-submitted", "home-visit-proposed",
        "home-visit-confirmed", "home-visit-change-requested", "home-evaluation-completed", "home-visit-closed",
        "home-visit-request-resolved", "handover-proposed", "handover-confirmed",
        "handover-reschedule-requested", "adoption-completed", "adoption-cancelled"
    ]) {
        assert.ok(combined.includes(`${event}:`), event);
    }

    for (const page of [apply, applications, appointments, adopterDashboard]) {
        assert.match(page, /audience: "admin"/);
    }
    assert.match(details, /adoption-completed:[^\n]*\{[\s\S]{0,160}userId: adoption\.adopterId/);
    assert.match(details, /adoption-cancelled:[^\n]*\{[\s\S]{0,160}userId: adoption\.adopterId/);
    assert.doesNotMatch(scheduler, /if \(result\.created \|\| result\.updated\)[\s\S]{0,300}createWorkflowNotification/);
});

test("new application submission now creates one admin-audience workflow notification", async () => {
    const apply = await source("user/apply.html");
    const commit = apply.indexOf("const result = await createApplicationAtomically");
    const notification = apply.indexOf("await createWorkflowNotification", commit);

    assert.ok(commit >= 0 && notification > commit);
    assert.match(apply.slice(notification, notification + 700), /audience: "admin"[\s\S]*applicationId: result\.id[\s\S]*petId/);
});
