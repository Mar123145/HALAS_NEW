import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

function functionSource(page, name, nextName) {
    const expression = new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?(?=\\n\\s*function ${nextName})`);
    const match = page.match(expression);
    assert.ok(match, `expected ${name}`);
    return match[0];
}

function workflowStageClassifier(page, adoptions = []) {
    const normalize = functionSource(page, "normalizeStatus", "formatDate");
    const adoptionLookup = functionSource(page, "adoptionForApplication", "applicationWorkflowStage");
    const classifier = functionSource(page, "applicationWorkflowStage", "applicationWorkflowStageLabel");
    return new Function("adoptions", `${normalize}\n${adoptionLookup}\n${classifier}\nreturn applicationWorkflowStage;`)(adoptions);
}

test("admin application filter presents compact workflow stages without raw status fragmentation", async () => {
    const page = await source("admin/dashboard.html");

    for (const [value, label] of [
        ["pending", "Pending"],
        ["under_review", "Under Review"],
        ["home_visit", "Home Visit"],
        ["approved_handover", "Approved / Handover"],
        ["completed", "Completed"],
        ["rejected", "Rejected"],
        ["closed", "Withdrawn / Cancelled"]
    ]) {
        assert.match(page, new RegExp(`<option value="${value}">${label.replace("/", "\\/")}</option>`));
    }

    assert.doesNotMatch(page, /<option value="home_visit_(?:scheduled|completed)">/);
    assert.match(page, /workflowStage === selectedStatus/);
    assert.match(page, /applicationWorkflowBadge\(app\)/);
});

test("workflow filtering derives completion and handover from the linked adoption record", async () => {
    const page = await source("admin/dashboard.html");
    const completed = workflowStageClassifier(page, [{
        id: "application-completed",
        applicationId: "application-completed",
        status: "completed"
    }]);
    const handover = workflowStageClassifier(page, [{
        id: "application-handover",
        applicationId: "application-handover",
        status: "pending_handover"
    }]);

    assert.equal(completed({ id: "application-completed", status: "approved" }), "completed");
    assert.equal(handover({ id: "application-handover", status: "approved" }), "approved_handover");
    assert.equal(handover({ id: "unlinked", status: "approved" }), "approved_handover");
});

test("workflow filtering groups existing application statuses without creating new stored values", async () => {
    const page = await source("admin/dashboard.html");
    const classify = workflowStageClassifier(page);
    const cases = new Map([
        ["pending", "pending"],
        ["under review", "under_review"],
        ["reviewing", "under_review"],
        ["visit scheduled", "home_visit"],
        ["home_visit_scheduled", "home_visit"],
        ["visit completed", "home_visit"],
        ["home_visit_completed", "home_visit"],
        ["approved", "approved_handover"],
        ["rejected", "rejected"],
        ["withdrawn", "closed"],
        ["cancelled", "closed"]
    ]);

    for (const [status, expectedStage] of cases) {
        assert.equal(classify({ id: status, status }), expectedStage, status);
    }

    const filterHelpers = page.match(/function adoptionForApplication[\s\S]*?(?=\n\s*function applicationActionButtons)/)?.[0] || "";
    assert.ok(filterHelpers);
    assert.doesNotMatch(filterHelpers, /(?:addDoc|setDoc|updateDoc|runTransaction)\(/);
});
