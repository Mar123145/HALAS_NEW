import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

function assertModuleScriptParses(html) {
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match, "expected an inline module script");
    const withoutImports = match[1].replace(
        /\s*import\s+(?:\{[\s\S]*?\}|[^;]+?)\s+from\s+"[^"]+";\s*/g,
        "\n"
    );
    assert.doesNotThrow(() => new Function(withoutImports));
}

test("adopter dashboard loads the signed-in user's existing adoption records", async () => {
    const dashboard = await readFile(new URL("../user/dashboard.html", import.meta.url), "utf8");

    assert.match(dashboard, /collection\(db, "adoptions"\)/);
    assert.match(dashboard, /where\("adopterId", "==", userId\)/);
    assert.match(dashboard, /getAdoptionDocs\(user\.uid\)/);
    assert.match(dashboard, /updateApplicationStatus\(applications, appointments, adoptions\)/);
    assert.match(dashboard, /updateAdoptionStatus\(adoptions, applications\)/);
});

test("adopter dashboard keeps only ongoing applications and pending handovers in progress", async () => {
    const dashboard = await readFile(new URL("../user/dashboard.html", import.meta.url), "utf8");

    assert.match(dashboard, /if \(\["rejected", "cancelled", "withdrawn"\]\.includes\(status\)\) return false/);
    assert.match(dashboard, /normalizeStatus\(adoption\?\.status\) === "pending_handover"/);
    assert.match(dashboard, /normalizeStatus\(adoption\.status\) === "pending_handover"/);
    assert.match(dashboard, /const sortedApplications = activeApplications\.slice\(\)/);
    assert.match(dashboard, /No Active Application/);
    assert.match(dashboard, /Completed and closed records are available in Adoption History/);
    assert.match(dashboard, /const ongoingAdoptions = adoptions\.filter/);
    assert.match(dashboard, /status === "pending_handover"/);
    assert.match(dashboard, /Pending Handover/);
    assert.match(dashboard, /Handover Scheduled/);
    assert.match(dashboard, /Handover Schedule Proposed/);
    assert.match(dashboard, /Confirm Handover/);
    assert.match(dashboard, /Request Another Schedule/);
    assert.match(dashboard, /activeApplications\.length > 0 && !hasOngoingAdoption/);
    assert.match(dashboard, /hour: "numeric"/);
    assert.match(dashboard, /minute: "2-digit"/);
});

test("adoption presentation preserves existing dashboard loaders and uses scoped workflow helpers", async () => {
    const dashboard = await readFile(new URL("../user/dashboard.html", import.meta.url), "utf8");

    for (const collectionName of ["applications", "savedPets"]) {
        assert.match(dashboard, new RegExp(`getCollectionDocs\\("${collectionName}", user\\.uid\\)`));
    }
    assert.doesNotMatch(dashboard, /getCollectionDocs\("notifications"/);
    assert.match(dashboard, /applicationsPromise\.then\(getAppointmentDocsForApplications\)/);
    assert.match(dashboard, /getDoc\(doc\(db, "appointments", appointmentId\)\)/);
    assert.doesNotMatch(dashboard, /getCollectionDocs\("appointments"/);
    assert.match(dashboard, /getRecommendedPets\(\)/);
    assert.match(dashboard, /confirmHandoverAtomically/);
    assert.match(dashboard, /requestHandoverRescheduleAtomically/);
    assert.doesNotMatch(dashboard, /(?:setDoc|updateDoc|deleteDoc)\([^\n]*"adoptions"/);
    assertModuleScriptParses(dashboard);
});
