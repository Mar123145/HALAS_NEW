import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

function assertModuleScriptParses(html) {
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match, "expected an inline module script");
    const withoutImports = match[1].replace(/\s*import\s+(?:\{[\s\S]*?\}|[^;]+?)\s+from\s+"[^"]+";\s*/g, "\n");
    assert.doesNotThrow(() => new Function(withoutImports));
}

test("approval creates a pending handover while the pet remains reserved", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    assert.match(workflows, /status:\s*"reserved"[\s\S]{0,220}activeAdoptionId:\s*applicationId/);
    assert.match(workflows, /handoverStatus:\s*"not_scheduled"/);
    assert.match(workflows, /status:\s*"pending_handover"/);
});

test("admin proposal records a separate proposed handover sub-state", async () => {
    const [workflows, page] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("admin/application-details.html")
    ]);
    assert.match(workflows, /export async function scheduleHandoverAtomically/);
    assert.match(workflows, /handoverStatus:\s*"proposed"/);
    assert.match(workflows, /handoverProposedAt:\s*serverTimestamp\(\)/);
    assert.match(workflows, /handoverProposedBy:\s*adminId/);
    assert.match(page, /Handover Date and Time \*/);
    assert.match(page, /Location \*/);
    assert.match(page, /Instructions \(optional\)/);
    assert.match(page, /Handover Schedule Proposed/);
});

test("adopter confirmation schedules only the owned proposed handover", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    assert.match(workflows, /export async function confirmHandoverAtomically/);
    assert.match(workflows, /adoption\.adopterId !== userId/);
    assert.match(workflows, /normalizedStatus\(adoption\.handoverStatus\) !== "proposed"/);
    assert.match(workflows, /handoverStatus:\s*"scheduled"/);
    assert.match(workflows, /handoverConfirmedAt:\s*serverTimestamp\(\)/);
});

test("dashboard replaces the stale next Home Visit with handover states and actions", async () => {
    const dashboard = await source("user/dashboard.html");
    assert.match(dashboard, /id="nextHomeVisitCard"/);
    assert.match(dashboard, /nextHomeVisitCard\.classList\.add\("hidden"\)/);
    assert.match(dashboard, /Next Step: Adoption Handover/);
    assert.match(dashboard, /Handover Schedule Proposed/);
    assert.match(dashboard, /Confirm Handover/);
    assert.match(dashboard, /Request Another Schedule/);
    assert.match(dashboard, /Handover Scheduled/);
    assert.doesNotMatch(dashboard, /data-handover-action="withdraw"/);
    assertModuleScriptParses(dashboard);
});

test("handover reschedule request uses one required and one optional preferred date and time", async () => {
    const [dashboard, workflows] = await Promise.all([
        source("user/dashboard.html"),
        source("admin/firestore-workflows.mjs")
    ]);
    assert.match(dashboard, /Preferred Handover Times \*/);
    assert.match(dashboard, /handoverOption1Date/);
    assert.match(dashboard, /handoverOption1Time/);
    assert.match(dashboard, /handoverOption2Date/);
    assert.match(dashboard, /handoverOption2Time/);
    assert.match(dashboard, /Complete the Preferred Date and Preferred Time/);
    assert.match(dashboard, /preferredAt\.getTime\(\) <= Date\.now\(\)/);
    assert.match(dashboard, /Preferred handover times must be different/);
    assert.doesNotMatch(dashboard, /handoverOption[12]Until/);
    assert.match(workflows, /validatedHandoverReplacementAvailabilityOptions/);
    assert.match(workflows, /return \{ date, preferredTime, preferredAt \}/);
    assert.doesNotMatch(workflows.match(/function validatedHandoverReplacementAvailabilityOptions[\s\S]*?\n\}/)?.[0] || "", /availableUntil/);
    assert.match(workflows, /handoverStatus:\s*"reschedule_requested"/);
    assert.match(workflows, /handoverReplacementAvailability:\s*replacementAvailability/);
});

test("admin confirms handover proposal details before the transaction runs", async () => {
    const page = await source("admin/application-details.html");
    assert.match(page, /Propose Handover Schedule\?/);
    assert.match(page, /id="handoverProposalAdopter"/);
    assert.match(page, /id="handoverProposalPet"/);
    assert.match(page, /id="handoverProposalDateTime"/);
    assert.match(page, /id="handoverProposalLocation"/);
    assert.match(page, /id="handoverProposalInstructions"/);
    assert.match(page, />Go Back</);
    assert.match(page, />Confirm Proposal</);
    assert.match(page, /handoverProposalConfirmBtn\.addEventListener\("click", async \(\) => \{[\s\S]*scheduleHandoverAtomically/);
    assert.match(page, /handoverProposalConfirmBtn\.disabled = true/);
    assert.doesNotMatch(page, /saveHandoverBtn\.addEventListener\("click", async/);
    assert.match(page, /Propose Another Handover/);
    assertModuleScriptParses(page);
});

test("admin handover controls match proposed, reschedule-requested, and scheduled states", async () => {
    const page = await source("admin/application-details.html");
    assert.match(page, /id="handoverProposalControls"/);
    assert.match(page, /handoverStatus === "not_scheduled" \|\| handoverStatus === "reschedule_requested"/);
    assert.match(page, /Waiting for Adopter Confirmation/);
    assert.match(page, /Proposal controls are locked/);
    assert.match(page, /handoverStatus === "reschedule_requested" \? "Propose Another Handover" : "Propose Handover"/);
    assert.match(page, /Confirmed Handover/);
    assert.match(page, /scheduledAt\.getTime\(\) <= Date\.now\(\)/);
    assert.match(page, /const completeDisabled = isBusy \|\| !canCompleteHandoverNow\(\)/);
    assertModuleScriptParses(page);
});

test("reschedule preserves the approved reservation and returns to admin proposal", async () => {
    const [workflows, adminPage] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("admin/application-details.html")
    ]);
    assert.doesNotMatch(workflows, /requestHandoverRescheduleAtomically[\s\S]{0,1800}status:\s*"cancelled"/);
    assert.match(adminPage, /Handover Reschedule Requested/);
    assert.match(adminPage, /Adopter replacement availability/);
    assert.match(adminPage, /Propose Another Handover/);
    assert.match(workflows, /\["not_scheduled", "reschedule_requested"\]/);
    assert.doesNotMatch(
        workflows.match(/export async function scheduleHandoverAtomically[\s\S]*?\n\}/)?.[0] || "",
        /\["not_scheduled", "proposed", "reschedule_requested"\]/
    );
});

test("handover details remain visible in adoption history", async () => {
    const [history, application] = await Promise.all([
        source("user/adoption-history.html"),
        source("user/application.html")
    ]);
    assert.match(history, /Handover status:/);
    assert.match(history, /adoption\.handoverLocation/);
    assert.match(history, /adoption\.handoverInstructions/);
    assert.match(application, /Home Evaluation Completed/);
});

test("completion requires a confirmed scheduled handover at trusted time", async () => {
    const [workflows, rules] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("firestore.rules")
    ]);
    assert.match(workflows, /normalizedStatus\(adoption\.handoverStatus\) !== "scheduled"/);
    assert.match(workflows, /!adoption\.handoverConfirmedAt\?\.toMillis/);
    assert.match(workflows, /handoverScheduledAt\.toMillis\(\) > Date\.now\(\)/);
    assert.match(workflows, /handoverStatus:\s*"completed"/);
    assert.match(workflows, /handoverCompletedAt:\s*serverTimestamp\(\)/);
    assert.match(rules, /resource\.data\.handoverConfirmedAt is timestamp/);
    assert.match(rules, /resource\.data\.handoverScheduledAt <= request\.time/);
    assert.match(rules, /request\.resource\.data\.handoverCompletedAt == request\.time/);
});

test("completion validates the application, pet, adoption, and adopter relationship in one transaction", async () => {
    const [workflows, rules] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("firestore.rules")
    ]);
    assert.match(workflows, /return runTransaction\(db, async \(transaction\) => \{/);
    assert.match(workflows, /adoption\.applicationId !== applicationId/);
    assert.match(workflows, /application\.petId !== adoption\.petId/);
    assert.match(workflows, /applicationAdopterId !== adoption\.adopterId/);
    assert.match(workflows, /transaction\.update\(adoptionRef,[\s\S]*transaction\.update\(petRef,/);
    assert.match(rules, /resource\.data\.applicationId == adoptionId/);
    assert.match(rules, /application\.data\.petId == resource\.data\.petId/);
    assert.match(rules, /application\.data\.userId == resource\.data\.adopterId/);
    assert.match(rules, /pet\.data\.activeAdoptionId == adoptionId/);
});

test("Rules expose only owned confirmation/reschedule and retain admin completion/cancellation", async () => {
    const rules = await source("firestore.rules");
    assert.match(rules, /function validAdopterHandoverConfirmation/);
    assert.match(rules, /function validAdopterHandoverReschedule/);
    assert.match(rules, /resource\.data\.adopterId == request\.auth\.uid/);
    assert.match(rules, /validAdopterHandoverConfirmation\(\)/);
    assert.match(rules, /validAdopterHandoverReschedule\(\)/);
    assert.match(rules, /isAdmin\(\)[\s\S]{0,200}validAdoptionCompletion/);
    assert.match(rules, /validAdoptionCancellation\(adoptionId\)/);
});
