import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

function exportedFunction(moduleSource, name) {
    const start = moduleSource.indexOf(`export async function ${name}`);
    assert.notEqual(start, -1, `${name} must remain exported`);
    const next = moduleSource.indexOf("\nexport async function ", start + 1);
    return moduleSource.slice(start, next === -1 ? undefined : next);
}

test("admin state-changing application actions re-read their records inside transactions", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    const transitions = [
        "approveApplicationAtomically",
        "rejectApplicationAtomically",
        "proposeHomeVisitAtomically",
        "completeHomeEvaluationAtomically",
        "closeHomeVisitAtomically",
        "scheduleHandoverAtomically",
        "completeAdoptionAtomically",
        "cancelAdoptionAtomically",
        "resolveVisitRequestAtomically"
    ];

    for (const name of transitions) {
        const body = exportedFunction(workflows, name);
        assert.match(body, /runTransaction\(db, async \(transaction\) => \{/);
        assert.match(body, /transaction\.get\(/);
    }
});

test("legacy request resolution validates the active link and does not restore a past schedule", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    const body = exportedFunction(workflows, "resolveVisitRequestAtomically");

    assert.match(body, /canonicalAppointmentStatus\(appointment\.status\) !== expectedStatus/);
    assert.match(body, /application\.activeAppointmentId !== appointmentId/);
    assert.match(body, /application\.petId !== appointment\.petId/);
    assert.match(body, /scheduledMillis <= Date\.now\(\)/);
    assert.match(body, /The original visit time has passed/);
});

test("stale handover proposals cannot replace newer proposals", async () => {
    const [workflows, rules] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("firestore.rules")
    ]);
    const body = exportedFunction(workflows, "scheduleHandoverAtomically");

    assert.match(body, /\["not_scheduled", "reschedule_requested"\]/);
    assert.doesNotMatch(body, /\["not_scheduled", "proposed", "reschedule_requested"\]/);
    assert.match(body, /application\.petId !== adoption\.petId/);
    assert.match(body, /pet\.activeAdoptionId !== applicationId/);
    assert.match(body, /changed after the page loaded/);
    assert.match(rules, /resource\.data\.get\("handoverStatus", "not_scheduled"\) in \["not_scheduled", "reschedule_requested"\]/);
});

test("stale Home Visit scheduling preserves an exact retry but rejects a changed proposal", async () => {
    const [workflows, rules] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("firestore.rules")
    ]);
    const body = exportedFunction(workflows, "proposeHomeVisitAtomically");

    assert.match(body, /canonicalAppointmentStatus\(existingAppointment\.status\) === "proposed"/);
    assert.match(body, /return \{ created: false, updated: false/);
    assert.match(body, /\["reschedule_requested", "cancel_requested", "cancelled", "completed", "unable_to_complete"\]/);
    assert.doesNotMatch(body, /\["proposed", "reschedule_requested"/);
    assert.match(body, /changed after the page loaded/);
    assert.match(rules, /resource\.data\.status in \["reschedule_requested", "cancel_requested", "cancelled", "completed", "unable_to_complete"\]/);
});

test("reject, complete, and cancel validate the current linked Home Visit", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    const reject = exportedFunction(workflows, "rejectApplicationAtomically");
    const complete = exportedFunction(workflows, "completeHomeEvaluationAtomically");
    const close = exportedFunction(workflows, "closeHomeVisitAtomically");

    assert.match(reject, /`\$\{applicationId\}_visit`/);
    assert.match(reject, /activeAppointments\.length > 1/);
    assert.match(reject, /Multiple active Home Visits were found/);
    assert.match(complete, /application\.activeAppointmentId !== appointmentId/);
    assert.match(close, /application\.activeAppointmentId !== appointmentId/);
    assert.match(close, /The linked application changed after the page loaded/);
});
