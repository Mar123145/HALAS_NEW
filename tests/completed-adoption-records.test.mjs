import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

function assertModuleScriptParses(html) {
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match, "expected an inline module script");
    const withoutImports = match[1].replace(
        /\s*import\s+(?:\{[\s\S]*?\}|[^;]+?)\s+from\s+"[^"]+";\s*/g,
        "\n"
    );
    assert.doesNotThrow(() => new Function(withoutImports));
}

test("completed adoption stays in the existing adoption record with every required relationship and date", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    const approval = workflows.match(/export async function approveApplicationAtomically[\s\S]*?(?=export async function scheduleHandoverAtomically)/)?.[0] || "";
    const completion = workflows.match(/export async function completeAdoptionAtomically[\s\S]*?(?=export async function cancelAdoptionAtomically)/)?.[0] || "";

    for (const field of ["applicationId", "petId", "adopterId", "approvalDate"]) {
        assert.match(approval, new RegExp(`${field}[:,]`));
    }
    assert.match(completion, /adoption\.applicationId !== applicationId/);
    assert.match(completion, /applicationAdopterId !== adoption\.adopterId/);
    assert.match(completion, /!adoption\.approvalDate\?\.toMillis/);
    assert.match(completion, /const handoverScheduledAt = adoption\.handoverScheduledAt/);
    assert.match(completion, /handoverCompletedAt:\s*serverTimestamp\(\)/);
    assert.match(completion, /completedAt:\s*serverTimestamp\(\)/);
    assert.doesNotMatch(completion, /(?:addDoc|transaction\.set)\([^\n]*adoption/i);
});

test("adopter history presents a clear read-only completed adoption record", async () => {
    const [history, dashboard, applications] = await Promise.all([
        source("user/adoption-history.html"),
        source("user/dashboard.html"),
        source("user/application.html")
    ]);

    for (const label of ["Completed Adoption Record", "Adopter", "Pet", "Source Application", "Approved Date", "Confirmed Handover Date", "Completion Date"]) {
        assert.match(history, new RegExp(label));
    }
    assert.match(history, /adoption\.applicationId \|\| item\.id/);
    assert.match(history, /application\.html#application-/);
    assert.doesNotMatch(history, /font-mono/);
    assert.doesNotMatch(history, /escapeHtml\(adoption\.applicationId \|\| item\.id\)/);
    assert.match(history, /adoption\.handoverScheduledAt \|\| adoption\.handoverDate/);
    assert.match(history, /adoption\.completedAt/);
    assert.match(applications, /id="application-\$\{encodeURIComponent\(app\.id\)\}"/);
    assert.match(applications, /sourceApplication\?\.scrollIntoView/);
    assert.match(dashboard, />View Adoption Record<\/a>/);
    assertModuleScriptParses(history);
    assertModuleScriptParses(dashboard);
    assertModuleScriptParses(applications);
});

test("admin application details presents the completed adoption as a linked read-only record", async () => {
    const [details, rules] = await Promise.all([
        source("admin/application-details.html"),
        source("firestore.rules")
    ]);

    assert.match(details, /isCompleted \? "Completed Adoption Record" : "Adoption Lifecycle"/);
    assert.match(details, /Read-only record of the approved application and confirmed physical handover/);
    for (const label of ["Adopter", "Pet", "Source Application", "Approved Date", "Confirmed Handover Date", "Completion Date", "Completed By"]) {
        assert.match(details, new RegExp(`createDetailItem\\(document, "${label}"`));
    }
    assert.doesNotMatch(details, /getApplicantName\(currentApplication\)\} \(\$\{currentAdoption\.adopterId\}\)/);
    assert.doesNotMatch(details, /getPetName\(currentApplication\)\} \(\$\{currentAdoption\.petId\}\)/);
    assert.doesNotMatch(details, /createDetailItem\(document, "Source Application", currentAdoption\.applicationId\)/);
    assert.match(rules, /function adoptionIdentityIsImmutable\(\)/);
    assert.match(rules, /resource\.data\.status == "pending_handover"[\s\S]*request\.resource\.data\.status == "completed"/);
    assert.match(rules, /match \/adoptions\/\{adoptionId\}[\s\S]*allow delete: if false/);
    assertModuleScriptParses(details);
});
