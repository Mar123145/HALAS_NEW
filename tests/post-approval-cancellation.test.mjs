import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

function source(path) {
    return readFile(new URL(path, root), "utf8");
}

test("approved applications cannot bypass adoption cancellation through withdrawal", async () => {
    const [workflows, applications] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("user/application.html")
    ]);
    const withdrawal = workflows.match(/export async function withdrawApplicationAtomically[\s\S]*?(?=\nfunction slotPayload)/)?.[0] || "";
    const withdrawableStatuses = workflows.match(/const WITHDRAWABLE_APPLICATION_STATUSES = new Set\(\[[\s\S]*?\]\);/)?.[0] || "";
    assert.match(withdrawal, /if \(status === "approved"\)/);
    assert.match(withdrawal, /"application-approved"/);
    assert.match(withdrawal, /Contact the shelter if you need to cancel before handover/);
    assert.doesNotMatch(withdrawableStatuses, /approved/);
    assert.match(applications, /canWithdrawApplication\(status\)/);
});

test("post-approval cancellation validates and updates the linked application, adoption, and pet transactionally", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    const cancellation = workflows.match(/export async function cancelAdoptionAtomically[\s\S]*?(?=export async function withdrawApplicationAtomically)/)?.[0] || "";
    assert.match(cancellation, /return runTransaction\(db, async \(transaction\) => \{/);
    assert.match(cancellation, /adoption\.applicationId !== applicationId/);
    assert.match(cancellation, /application\.petId !== adoption\.petId/);
    assert.match(cancellation, /applicationAdopterId !== adoption\.adopterId/);
    assert.match(cancellation, /pet\.activeAdoptionId !== applicationId/);
    assert.match(cancellation, /transaction\.update\(adoptionRef,/);
    assert.match(cancellation, /transaction\.update\(applicationRef,/);
    assert.match(cancellation, /transaction\.update\(petRef,/);
    assert.match(cancellation, /activeAdoptionId:\s*null/);
});

test("Firestore couples cancellation to the matching reservation before releasing the pet", async () => {
    const rules = await source("firestore.rules");
    const cancellation = rules.match(/function validAdoptionCancellation\(adoptionId\)[\s\S]*?(?=\n\s*function validAdoptionUpdate)/)?.[0] || "";
    assert.match(cancellation, /resource\.data\.applicationId == adoptionId/);
    assert.match(cancellation, /application\.data\.petId == resource\.data\.petId/);
    assert.match(cancellation, /application\.data\.userId == resource\.data\.adopterId/);
    assert.match(cancellation, /petBefore\.data\.status == "reserved"/);
    assert.match(cancellation, /petBefore\.data\.activeAdoptionId == adoptionId/);
    assert.match(cancellation, /pet\.data\.status == "available"/);
    assert.match(cancellation, /pet\.data\.get\("activeAdoptionId", null\) == null/);
});
