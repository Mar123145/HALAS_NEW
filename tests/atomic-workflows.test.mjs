import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

async function source(path) {
    return readFile(new URL(path, root), "utf8");
}

test("state-dependent admin workflows are implemented with Firestore transactions", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    for (const exportedWorkflow of [
        "createApplicationAtomically",
        "approveApplicationAtomically",
        "rejectApplicationAtomically",
        "scheduleHandoverAtomically",
        "confirmHandoverAtomically",
        "requestHandoverRescheduleAtomically",
        "completeAdoptionAtomically",
        "cancelAdoptionAtomically",
        "scheduleVisitAtomically",
        "transitionVisitAtomically",
        "resolveVisitRequestAtomically",
        "withdrawApplicationAtomically"
    ]) {
        assert.match(workflows, new RegExp(`export async function ${exportedWorkflow}\\b`));
    }
    assert.ok((workflows.match(/runTransaction\(db/g) || []).length >= 10);
});

test("application creation rereads pet availability and the deterministic ID in one transaction", async () => {
    const [apply, workflows, rules] = await Promise.all([
        source("user/apply.html"),
        source("admin/firestore-workflows.mjs"),
        source("firestore.rules")
    ]);
    assert.match(apply, /await createApplicationAtomically\(\s*db,\s*currentUser\.uid,\s*petId,\s*collectApplicationData\(\)\s*\)/);
    assert.doesNotMatch(apply, /setDoc\(applicationRef\(\)/);
    assert.doesNotMatch(apply, /getDoc\(applicationRef\(\)\)/);
    assert.match(apply, /where\("userId", "==", currentUser\.uid\)/);
    assert.match(workflows, /const applicationId = `\$\{userId\}_\$\{petId\}`/);
    assert.match(workflows, /transaction\.get\(petRef\)/);
    assert.match(workflows, /if \(!isPetAvailableForApplication\(pet\)\)/);
    assert.match(workflows, /transaction\.set\(applicationRef, payload\)/);
    assert.match(workflows, /const existingApplication = await getDoc\(applicationRef\)/);
    assert.match(workflows, /"application-exists"/);
    assert.match(rules, /function isPetAvailableForApplication\(petId\)[\s\S]*getAfter\(petPath\)/);
    assert.match(rules, /function isPetAvailableForApplication\(petId\)[\s\S]*existsAfter\(petPath\)/);
});

test("the application form refreshes availability immediately before the transactional submission", async () => {
    const apply = await source("user/apply.html");
    const submitHandler = apply.match(/applicationForm\.addEventListener\("submit"[\s\S]*?(?=\n\s*onAuthStateChanged)/)?.[0] || "";
    assert.match(submitHandler, /const petIsStillAvailable = await loadPet\(\)/);
    assert.match(submitHandler, /if \(!petIsStillAvailable\)[\s\S]*return;/);
    assert.ok(
        submitHandler.indexOf("await loadPet()")
            < submitHandler.indexOf("await createApplicationAtomically(")
    );
    assert.match(submitHandler, /error\?\.workflowCode === "pet-unavailable"/);
    assert.match(submitHandler, /error\?\.workflowCode === "pet-missing"/);
    assert.match(submitHandler, /error\?\.workflowCode === "application-exists"/);
});

test("application entry pages use the same explicit current-pet availability definition", async () => {
    const [apply, saved, details] = await Promise.all([
        source("user/apply.html"),
        source("user/saved-pets.html"),
        source("user/pet-details.html")
    ]);
    assert.match(apply, /if \(!isPetAvailableForApplication\(currentPet\)\)/);
    assert.match(apply, /applicationForm\.classList\.add\("hidden"\)/);
    assert.match(saved, /pet\.availabilityVerified === true && isPetAvailableForApplication\(pet\)/);
    assert.match(saved, /availabilityVerified: false, currentPetMissing: true/);
    assert.match(saved, /aria-disabled="true"/);
    assert.match(details, /const canApply = isPetAvailableForApplication\(pet\)/);
    assert.doesNotMatch(details, /const canApply = normalized === ""/);
});

test("adopter withdrawal uses the shared transaction before notifying admins", async () => {
    const applications = await source("user/application.html");
    assert.match(applications, /await withdrawApplicationAtomically\(db, applicationId, currentUser\.uid, reason\)/);
    assert.match(applications, /await createWorkflowNotification\(db, `application-withdrawn:\$\{applicationId\}`/);
    assert.ok(
        applications.indexOf("await withdrawApplicationAtomically")
          < applications.indexOf("await createWorkflowNotification")
    );
    assert.doesNotMatch(applications, /updateDoc\([^)]*applications[\s\S]{0,300}status:\s*"withdrawn"/);
});

test("Home Visit proposal is atomic and does not prematurely schedule the application", async () => {
    const scheduler = await source("admin/schedule-visit.html");
    const workflows = await source("admin/firestore-workflows.mjs");
    assert.match(scheduler, /await proposeHomeVisitAtomically\(db, appRecord\.id/);
    assert.doesNotMatch(scheduler, /addDoc\(collection\(db, "appointments"\)/);
    assert.match(workflows, /status:\s*"proposed"/);
    assert.match(workflows, /status:\s*"reviewing"/);
});

test("both approval entry points use the shared atomic workflow", async () => {
    const [details, dashboard] = await Promise.all([
        source("admin/application-details.html"),
        source("admin/dashboard.html")
    ]);
    assert.match(details, /await approveApplicationAtomically\(db, applicationId, currentAdmin\.uid\)/);
    assert.match(dashboard, /await approveApplicationAtomically\(db, applicationId, currentAdmin\.uid\)/);
    assert.doesNotMatch(details, /const batch = writeBatch\(db\);[\s\S]{0,1200}status: "approved"/);
    assert.doesNotMatch(dashboard, /const batch = writeBatch\(db\);[\s\S]{0,1200}status: "approved"/);
});

test("approval transaction discovers canonical competing visits, audits cancellation, and validates slot ownership", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    assert.match(workflows, /const canonicalId = `\$\{reference\.id\}_visit`/);
    assert.match(workflows, /transaction\.get\(reference\)/);
    assert.match(workflows, /ACTIVE_APPOINTMENT_STATUSES\.has\(normalizedStatus\(appointment\.data\.status\)\)/);
    assert.match(workflows, /\["proposed", "scheduled"\]\.includes\(canonicalAppointmentStatus/);
    assert.match(workflows, /slot\.data\(\)\.appointmentId !== appointment\.id/);
    assert.match(workflows, /slot\.data\(\)\.applicationId !== appointment\.data\.applicationId/);
    assert.match(workflows, /cancelledAt:\s*serverTimestamp\(\)/);
    assert.match(workflows, /cancelledBy:\s*adminId/);
    assert.match(workflows, /cancellationReason:\s*"Pet reserved for another applicant\."/);
    assert.match(workflows, /transaction\.delete\(snapshot\.ref\)/);
    assert.match(workflows, /appointmentCancelled:/);
});

test("competing applicant notifications are post-commit and mention cancelled upcoming visits", async () => {
    for (const path of ["admin/application-details.html", "admin/dashboard.html"]) {
        const page = await source(path);
        const approval = page.indexOf("await approveApplicationAtomically");
        const notification = page.indexOf("notifyCompetingApplicants(result.competingApplications)", approval);
        assert.ok(approval >= 0 && notification > approval);
        assert.match(page, /item\.appointmentCancelled/);
        assert.match(page, /Any upcoming Home Visit associated with this application has also been cancelled/);
    }
});

test("cancelled visits are excluded from adopter upcoming visits and shown as non-actionable admin history", async () => {
    const [userDashboard, adminDashboard] = await Promise.all([
        source("user/dashboard.html"),
        source("admin/dashboard.html")
    ]);
    assert.match(userDashboard, /const activeAppointments = appointments\.filter\(\(visit\) => \[/);
    assert.match(userDashboard, /"proposed",\s*"scheduled",\s*"reschedule_requested",\s*"cancel_requested"/);
    assert.match(adminDashboard, /\["cancelled", "unable_to_complete"\]\.includes\(status\)/);
    assert.match(adminDashboard, /Visit Cancelled/);
});

test("both rejection entry points require a reason and use the shared atomic workflow", async () => {
    const [details, dashboard, workflows] = await Promise.all([
        source("admin/application-details.html"),
        source("admin/dashboard.html"),
        source("admin/firestore-workflows.mjs")
    ]);
    for (const page of [details, dashboard]) {
        assert.match(page, /await showRejectionPrompt\(/);
        assert.match(page, /id="rejectionReasonSelect"/);
        assert.match(page, /<option value="custom">Enter another reason<\/option>/);
        assert.match(page, /id="rejectionReasonInput" maxlength="300"/);
        assert.match(page, /rejectionConfirmBtn\.disabled = !selectedRejectionReason\(\)/);
        assert.match(page, /await rejectApplicationAtomically\(db, applicationId, currentAdmin\.uid, rejectionReason\)/);
        assert.doesNotMatch(page, /updateDoc\([^)]*applications[\s\S]{0,300}status:\s*"rejected"/);
    }
    assert.match(workflows, /normalizedDecisionReason\(rejectionReason, "rejection-reason", 300\)/);
    assert.match(workflows, /status:\s*"rejected",[\s\S]{0,180}rejectionReason:\s*reason,[\s\S]{0,180}rejectedAt:\s*serverTimestamp\(\),[\s\S]{0,180}rejectedBy:\s*adminId/);
    assert.match(workflows, /transaction\.update\(activeAppointment\.ref, appointmentUpdates\)/);
    assert.match(workflows, /if \(slotRef\) transaction\.delete\(slotRef\)/);
});

test("adoption and visit terminal actions use state-validating transaction helpers", async () => {
    const [details, dashboard] = await Promise.all([
        source("admin/application-details.html"),
        source("admin/dashboard.html")
    ]);
    assert.match(details, /await completeAdoptionAtomically\(/);
    assert.match(details, /await cancelAdoptionAtomically\(/);
    assert.match(dashboard, /await transitionVisitAtomically\(/);
    assert.match(dashboard, /await resolveVisitRequestAtomically\(/);
});

test("approved-adoption cancellation requires and presents a user-safe reason", async () => {
    const [details, applications, history, workflows, rules] = await Promise.all([
        source("admin/application-details.html"),
        source("user/application.html"),
        source("user/adoption-history.html"),
        source("admin/firestore-workflows.mjs"),
        source("firestore.rules")
    ]);
    assert.match(details, /id="confirmReasonInput"[\s\S]*maxlength="500"/);
    assert.match(details, /confirmReasonInput\.value\.trim\(\)/);
    assert.match(details, /await cancelAdoptionAtomically\(db, applicationId, currentAdmin\.uid, cancellationReason\)/);
    assert.match(details, /Cancellation Reason/);
    assert.match(applications, /app\.adoption\?\.cancellationReason \|\| app\.cancellationReason \|\| app\.closedReason/);
    assert.match(applications, /Cancelled by HALAS staff before handover/);
    assert.match(applications, /finalStatus \? "Final Status"/);
    assert.match(applications, /terminalWorkflow \? "terminal" : "current"/);
    assert.match(history, /adoption\.cancellationReason/);
    assert.match(history, /Cancelled by HALAS staff before handover/);
    assert.match(workflows, /normalizedDecisionReason\(cancellationReason, "cancellation-reason"\)/);
    assert.match(workflows, /status:\s*"cancelled",[\s\S]{0,180}cancelledAt:\s*serverTimestamp\(\),[\s\S]{0,180}cancelledBy:\s*adminId,[\s\S]{0,180}cancellationReason:\s*reason/);
    assert.match(rules, /changedOnly\(\["status", "cancelledAt", "cancelledBy", "cancellationReason", "updatedAt"\]\)/);
    assert.match(rules, /request\.resource\.data\.cancellationReason\.matches\("\.\*\\\\S\.\*"\)/);
});

test("profile publication pairs use write batches", async () => {
    const dashboard = await source("admin/dashboard.html");
    assert.match(dashboard, /batch\.set\(doc\(db, "pets", profileId\), payload\)/);
    assert.match(dashboard, /batch\.delete\(doc\(db, "pets", profileId\)\)/);
});
