import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("application rejection uses its explicit confirmation modal before either admin entry point writes", async () => {
    const [details, dashboard] = await Promise.all([
        source("admin/application-details.html"),
        source("admin/dashboard.html")
    ]);

    for (const page of [details, dashboard]) {
        assert.match(page, /id="rejectionModal"/);
        assert.match(page, />Confirm Rejection<\/button>/);
        assert.match(page, /await showRejectionPrompt\(applicantName, petName\)[\s\S]*?await rejectApplicationAtomically\(/);
    }
});

test("adoption completion, adoption cancellation, visit cancellation, and unpublish await existing confirmation modals", async () => {
    const [details, dashboard] = await Promise.all([
        source("admin/application-details.html"),
        source("admin/dashboard.html")
    ]);

    assert.match(details, /await showConfirm\(\s*"Complete Adoption\?"[\s\S]*?await completeAdoptionAtomically\(/);
    assert.match(details, /await showConfirm\(\s*"Cancel Adoption\?"[\s\S]*?await cancelAdoptionAtomically\(/);
    assert.match(dashboard, /await showConfirm\(\s*"Cancel Home Visit\?"[\s\S]*?await transitionVisitAtomically\(/);
    assert.match(dashboard, /await showConfirm\(\s*"Remove Public Listing\?"[\s\S]*?batch\.delete\(doc\(db, "pets", profileId\)\)/);
});

test("both terminal Home Visit outcomes require the page's existing confirmation modal", async () => {
    const evaluation = await source("admin/home-evaluation.html");

    assert.match(evaluation, /id="outcomeConfirmModal"/);
    assert.match(evaluation, /if \(!await confirmEvaluation\(result\)\) \{/);
    assert.ok(
        evaluation.indexOf("await confirmEvaluation(result)")
            < evaluation.indexOf("await completeHomeEvaluationAtomically(")
    );
    assert.match(evaluation, /if \(!await confirmOutcome\(outcome, reason\)\) return;[\s\S]*?await closeHomeVisitAtomically\(/);
    assert.doesNotMatch(evaluation, /\b(?:window\.)?confirm\s*\(/);
});
