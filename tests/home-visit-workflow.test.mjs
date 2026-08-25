import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

async function source(path) {
    return readFile(new URL(path, root), "utf8");
}

function assertInlineModuleParses(html) {
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match, "expected an inline module script");
    const withoutImports = match[1].replace(
        /\s*import\s+(?:\{[\s\S]*?\}|[^;]+?)\s+from\s+"[^"]+";\s*/g,
        "\n"
    );
    assert.doesNotThrow(() => new Function(withoutImports));
}

test("shared workflow module exposes every canonical Home Visit transition", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    for (const name of [
        "requestHomeVisitAvailabilityAtomically",
        "submitHomeVisitAvailabilityAtomically",
        "proposeHomeVisitAtomically",
        "confirmHomeVisitScheduleAtomically",
        "requestHomeVisitChangeAtomically",
        "completeHomeEvaluationAtomically",
        "closeHomeVisitAtomically"
    ]) {
        assert.match(workflows, new RegExp(`export async function ${name}\\b`));
    }
});

test("proposal preserves sensitive snapshots, remains proposed, and locks one slot", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    assert.match(workflows, /homeVisitAddressSnapshot: application\.confirmedHomeVisitAddress/);
    assert.match(workflows, /contactNumberSnapshot: application\.confirmedContactNumber/);
    assert.match(workflows, /availabilityOptions: proposalAvailabilityOptions/);
    assert.match(workflows, /status: "proposed"/);
    assert.match(workflows, /transaction\.set\(slotRef, slotPayload/);
    assert.match(workflows, /status: "reviewing",\s*visitScheduledAt: null/);
    assert.match(workflows, /scheduleFitsAvailability\(appointmentData\.scheduledAt/);
});

test("adopter confirmation and schedule-change requests are coupled to the application", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    const confirmation = workflows.match(/export async function confirmHomeVisitScheduleAtomically[\s\S]*?(?=export async function requestHomeVisitChangeAtomically)/)?.[0] || "";
    const changeRequest = workflows.match(/export async function requestHomeVisitChangeAtomically[\s\S]*?(?=export async function completeHomeEvaluationAtomically)/)?.[0] || "";
    assert.match(workflows, /status: "scheduled",\s*confirmedAt: serverTimestamp\(\)/);
    assert.match(workflows, /status: "home_visit_scheduled"/);
    assert.doesNotMatch(confirmation, /transaction\.get\(slotRef\)/);
    assert.match(workflows, /status: `\$\{type\}_requested`/);
    assert.doesNotMatch(changeRequest, /transaction\.get\(slotRef\)/);
    assert.match(workflows, /status: "reviewing",\s*visitScheduledAt: null/);
    assert.match(workflows, /if \(slotRef\) transaction\.delete\(slotRef\)/);
});

test("structured evaluation enforces the time gate and suitable approval prerequisite", async () => {
    const workflows = await source("admin/firestore-workflows.mjs");
    assert.match(workflows, /Date\.now\(\) < scheduledMillis/);
    assert.match(workflows, /"addressVerified", "residenceTypeConfirmed", "householdAgreement", "petAllowed"/);
    assert.match(workflows, /\["suitable", "follow_up", "unsuitable"\]\.includes/);
    assert.match(workflows, /const nextApplicationStatus = result === "suitable" \? "home_visit_completed" : "reviewing"/);
    assert.match(workflows, /status: nextApplicationStatus/);
    assert.match(workflows, /normalizedStatus\(approvalEvaluation\.evaluationResult\) !== "suitable"/);
    assert.match(workflows, /Complete the Home Evaluation and mark the applicant Suitable before approving/);
});

test("staff-only assessment notes are separated from the adopter-visible evaluation message", async () => {
    const [workflows, evaluationPage, adopterAppointments, adminDetails, adminDashboard, rules] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("admin/home-evaluation.html"),
        source("user/appointment.html"),
        source("admin/application-details.html"),
        source("admin/dashboard.html"),
        source("firestore.rules")
    ]);
    assert.match(workflows, /doc\(db, "homeEvaluations", appointmentId\)/);
    assert.match(workflows, /transaction\.set\(evaluationRef,[\s\S]*staffObservations:[\s\S]*evaluationNotes:/);
    assert.match(workflows, /transaction\.update\(appointmentRef, \{[\s\S]{0,180}evaluationMessage: adopterMessage/);
    assert.doesNotMatch(workflows, /transaction\.update\(appointmentRef, \{\s*\.\.\.evaluation/);
    assert.match(evaluationPage, /Internal evaluation \/ follow-up notes[\s\S]*\(staff only\)/);
    assert.match(evaluationPage, /Message to adopter[\s\S]*visible in their Home Visit record and notification/);
    assert.match(adopterAppointments, /escapeHtml\(visit\.evaluationMessage\)/);
    assert.doesNotMatch(adopterAppointments, /visit\.(staffObservations|evaluationNotes|potentialSafetyHazards)/);
    assert.match(adminDetails, /getDoc\(doc\(db, "homeEvaluations", currentAppointment\.id\)\)/);
    assert.match(adminDashboard, /getCollectionItems\("homeEvaluations"\)/);
    assert.match(adminDashboard, /homeEvaluationFor\(appointment\)/);
    assert.match(rules, /match \/homeEvaluations\/\{evaluationId\}[\s\S]*allow read: if isAdmin\(\)/);
});

test("availability is locked across active Home Visit scheduling layers", async () => {
    const [workflows, applications, rules] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("user/application.html"),
        source("firestore.rules")
    ]);
    const activeStatuses = /\["proposed", "scheduled", "reschedule_requested", "cancel_requested"\]/;
    assert.match(workflows, activeStatuses);
    assert.match(applications, activeStatuses);
    assert.match(rules, activeStatuses);
    assert.match(workflows, /availability-locked/);
    assert.match(workflows, /const appointmentId = application\.activeAppointmentId \|\| null;[\s\S]*appointmentId\s*\? await transaction\.get/);
    assert.match(applications, /Use Request Another Schedule if the proposed time no longer works/);
});

test("unable-to-complete requires a due scheduled visit in UI, workflow, and rules", async () => {
    const [workflows, page, rules] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("admin/home-evaluation.html"),
        source("firestore.rules")
    ]);
    assert.match(workflows, /normalizedOutcome === "unable_to_complete"[\s\S]*appointmentStatus !== "scheduled"[\s\S]*Date\.now\(\) < scheduledMillis/);
    assert.match(page, /outcome === "unable_to_complete"[\s\S]*normalizeStatus\(appointment\.status\) !== "scheduled"[\s\S]*Date\.now\(\) < scheduledAt\.getTime\(\)/);
    assert.match(rules, /unable[\s\S]*resource\.data\.status == "scheduled"[\s\S]*resource\.data\.scheduledAt <= request\.time/);
});

test("Home Evaluation page is admin-guarded, structured, time-aware, and syntactically valid", async () => {
    const page = await source("admin/home-evaluation.html");
    for (const field of [
        "addressVerified", "residenceTypeConfirmed", "householdAgreement", "petAllowed",
        "environmentSafe", "spaceAppropriate", "existingPetsConsidered",
        "potentialSafetyHazards", "staffObservations", "evaluationNotes", "adopterMessage", "evaluationResult"
    ]) {
        assert.match(page, new RegExp(`(?:id|name)="${field}"`));
    }
    assert.match(page, /Date\.now\(\) >= scheduledAt\.getTime\(\)/);
    assert.match(page, /completeHomeEvaluationAtomically\(db, appointmentId, currentAdmin\.uid, result\)/);
    assert.match(page, /Assessment fields are staff-only and are never shown to the adopter/);
    assert.match(page, /Message to adopter/);
    assert.match(page, /title: "Home Evaluation Completed",\s*tone: "green"/);
    assert.match(page, /src="\.\.\/protected-page\.mjs"/);
    assert.doesNotMatch(page, /HALAS Shelter Office/);
    assertInlineModuleParses(page);
});

test("adopter pages provide address confirmation, proposal confirmation, and distinct change actions", async () => {
    const [applications, appointments, feedbackDialog] = await Promise.all([
        source("user/application.html"),
        source("user/appointment.html"),
        source("user/feedback-dialog.mjs")
    ]);
    assert.match(applications, /I confirm this is my current residential address/);
    assert.match(applications, /data-availability-option="1"/);
    assert.match(applications, /data-availability-option="2"/);
    assert.match(applications, /data-availability-option="3"/);
    assert.match(appointments, />Confirm Schedule<\/button>/);
    assert.match(appointments, />Request Another Schedule<\/button>/);
    assert.match(appointments, />Request Home Visit Cancellation<\/button>/);
    assert.match(appointments, />Withdraw Application<\/a>/);
    assert.match(appointments, /The adoption application remains active/);
    assert.match(appointments, /title: "Schedule Confirmed",\s*tone: "green"/);
    assert.match(applications, /title: notificationSent \? "Availability Submitted" : "Availability Saved"/);
    assert.match(applications, /tone: "green"/);
    assert.match(applications, /title: "Application Withdrawn",\s*tone: "green"/);
    assert.match(feedbackDialog, /const success = tone === "green"/);
});

test("scheduler proposes at the confirmed residence and never defaults to a shelter office", async () => {
    const scheduler = await source("admin/schedule-visit.html");
    assert.match(scheduler, /Propose Home Visit/);
    assert.match(scheduler, /confirmedHomeVisitAddress/);
    assert.match(scheduler, /selectedTimeFitsCurrentAvailability/);
    assert.match(scheduler, /staffOperationWindows/);
    assert.doesNotMatch(scheduler, /HALAS Shelter Office/);
    assert.doesNotMatch(scheduler, /addDoc\(collection\(db, "appointments"\)/);
    assertInlineModuleParses(scheduler);
});

test("rules protect privacy, trusted evaluation fields, timestamps, and historical records", async () => {
    const rules = await source("firestore.rules");
    assert.match(rules, /resource\.data\.scheduledAt <= request\.time/);
    assert.match(rules, /evaluation\.data\.evaluatedBy == request\.auth\.uid/);
    assert.match(rules, /validHomeEvaluationValues\(evaluation\.data\)/);
    assert.match(rules, /match \/homeEvaluations\/\{evaluationId\}[\s\S]*allow read: if isAdmin\(\)/);
    assert.match(rules, /ownsExistingRecord\(\)[\s\S]{0,120}&& !hasInternalHomeEvaluationFields\(resource\.data\)/);
    assert.match(rules, /match \/appointments\/\{appointmentId\}[\s\S]*allow delete: if false/);
    assert.match(rules, /homeVisitAddressSnapshot/);
});

test("availability picker starts with two required cards and supports one removable third option", async () => {
    const page = await source("user/application.html");
    assert.match(page, /Please provide 2–3 dates and time ranges/);
    assert.match(page, /data-availability-option="1"/);
    assert.match(page, /data-availability-option="2"/);
    assert.match(page, /id="availabilityOption3" class="hidden/);
    assert.match(page, /id="addAvailabilityOptionBtn"/);
    assert.match(page, /id="removeAvailabilityOptionBtn"/);
    assert.match(page, /showThirdAvailabilityOption\(true\)/);
    assert.match(page, /showThirdAvailabilityOption\(false\)/);
});

test("availability picker rejects past dates, invalid ranges, duplicates, and excess or missing options", async () => {
    const page = await source("user/application.html");
    assert.match(page, /cannot use a past date/);
    assert.match(page, /must end later than it starts/);
    assert.match(page, /Each availability option must be different/);
    assert.match(page, /options\.length < 2 \|\| options\.length > 3/);
});

test("availability submission explains the next step and that no action is required", async () => {
    const page = await source("user/application.html");
    assert.match(page, /HALAS will review your available dates and propose a Home Visit schedule/);
    assert.match(page, /No action is required from you right now/);
    assert.match(page, /title: notificationSent \? "Availability Submitted"/);
});

test("admin scheduler presents selectable adopter options and range-filtered exact times", async () => {
    const page = await source("admin/schedule-visit.html");
    assert.match(page, /Home Visit Scheduling/);
    assert.match(page, /Adopter Availability/);
    assert.match(page, /Option \$\{index \+ 1\}/);
    assert.match(page, /selectButton\.textContent = selected \? "Selected" : "Select"/);
    assert.match(page, /visitDateInput\.value = option\.date/);
    assert.match(page, /selectedDateAvailability\(\)\.filter\(\(time\) => selectedTimeFitsCurrentAvailability\(time\)\)/);
    assert.match(page, /Choose the exact Home Visit time inside this range below/);
    assert.match(page, /selectedTimeFitsCurrentAvailability/);
});

test("reviewing guidance distinguishes no-action, availability-required, submitted, proposed, scheduled, and completed states", async () => {
    const [applications, dashboard] = await Promise.all([
        source("user/application.html"),
        source("user/dashboard.html")
    ]);
    for (const expected of [
        "Application Under Review",
        "Provide Home Visit Availability",
        "Home Visit Availability Submitted",
        "Home Visit Schedule Proposed",
        "Home Visit Scheduled",
        "Home Evaluation Completed"
    ]) {
        assert.match(applications, new RegExp(expected));
        assert.match(dashboard, new RegExp(expected));
    }
    assert.match(applications, /No action is required from you right now/);
    assert.match(dashboard, /No action is required right now/);
});

test("proposed Home Visit guidance surfaces both real adopter actions", async () => {
    const [applications, dashboard] = await Promise.all([
        source("user/application.html"),
        source("user/dashboard.html")
    ]);
    for (const page of [applications, dashboard]) {
        assert.match(page, /Confirm Schedule/);
        assert.match(page, /Request Another Schedule/);
    }
});

test("adopter Home Visits derives appointment reads from owned applications", async () => {
    const page = await source("user/appointment.html");
    assert.match(page, /collection\(db, "applications"\)[\s\S]*where\("userId", "==", user\.uid\)/);
    assert.match(page, /applicationDoc\.data\(\)\.activeAppointmentId/);
    assert.match(page, /getDoc\(doc\(db, "appointments", appointmentId\)\)/);
    assert.doesNotMatch(page, /collection\(db, "appointments"\)/);
});

test("successful Home Visit confirmation updates the page without a redundant Firestore reload", async () => {
    const page = await source("user/appointment.html");
    const confirmation = page.match(/window\.confirmHomeVisit = async function[\s\S]*?(?=window\.requestVisitChange)/)?.[0] || "";
    assert.match(confirmation, /await confirmHomeVisitScheduleAtomically\(db, visitId, currentUser\.uid\)/);
    assert.match(confirmation, /status: "scheduled"/);
    assert.match(confirmation, /renderAppointments\(userAppointments\)/);
    assert.doesNotMatch(confirmation, /loadAppointments\(/);
});

test("request-another-schedule requires future replacement availability and keeps notes optional", async () => {
    const page = await source("user/appointment.html");
    assert.match(page, /Request Another Schedule\?/);
    assert.match(page, /Your adoption application will remain active, and HALAS will propose another schedule/);
    assert.match(page, /Reason \/ Notes \(optional\)/);
    assert.match(page, /Keep Current Schedule/);
    assert.match(page, /Request New Schedule/);
    assert.match(page, /id="replacementDate1"/);
    assert.match(page, /id="replacementFrom1"/);
    assert.match(page, /id="replacementUntil1"/);
    assert.match(page, /id="replacementOption2" class="hidden/);
    assert.match(page, /Complete the date and time range for option/);
    assert.match(page, /must end later than it starts/);
    assert.match(page, /must start in the future/);
    assert.match(page, /replacementAvailabilityOptions: options/);
    assert.match(page, /title: type === "reschedule" \? "New Schedule Requested"/);
    assert.match(page, /Your application remains active/);
    assert.match(page, /setAppointmentActionsDisabled\(true\)/);
});

test("proposed and scheduled appointment cards expose only status-appropriate actions", async () => {
    const page = await source("user/appointment.html");
    assert.match(page, /normalizeStatus\(status\) === "proposed"\) return "Awaiting Your Confirmation"/);
    assert.match(page, /normalizeStatus\(status\) === "proposed" \? `<button[^`]+>Confirm Schedule<\/button>` : ""/);
    assert.match(page, /normalizeStatus\(status\) === "scheduled" \? `<button[^`]+>Request Home Visit Cancellation<\/button>` : ""/);
    assert.match(page, />Request Another Schedule<\/button>/);
    assert.match(page, />Withdraw Application<\/a>/);
});

test("reschedule workflow stores replacement availability without changing the application lifecycle contract", async () => {
    const [workflows, rules] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("firestore.rules")
    ]);
    const requestWorkflow = workflows.match(/export async function requestHomeVisitChangeAtomically[\s\S]*?(?=export async function completeHomeEvaluationAtomically)/)?.[0] || "";
    assert.match(requestWorkflow, /validatedReplacementAvailabilityOptions\(replacementAvailabilityOptions\)/);
    assert.match(requestWorkflow, /replacementAvailabilityOptions: replacementOptions/);
    assert.match(requestWorkflow, /status: "reviewing",\s*visitScheduledAt: null/);
    assert.match(requestWorkflow, /status: `\$\{type\}_requested`/);
    assert.match(rules, /data\.replacementAvailabilityOptions\.size\(\) >= 1/);
    assert.match(rules, /data\.replacementAvailabilityOptions\.size\(\) <= 2/);
});

test("admin replacement proposal uses and displays the adopter's replacement ranges", async () => {
    const [scheduler, workflows] = await Promise.all([
        source("admin/schedule-visit.html"),
        source("admin/firestore-workflows.mjs")
    ]);
    assert.match(scheduler, /Suggested Replacement Availability/);
    assert.match(scheduler, /appointment\.replacementAvailabilityOptions/);
    assert.match(scheduler, /The adopter suggested these ranges/);
    assert.match(workflows, /existingStatus === "reschedule_requested"\s*\? existingAppointment\.replacementAvailabilityOptions/);
    assert.match(workflows, /availabilityOptions: proposalAvailabilityOptions/);
});

test("new applications omit redundant initial Home Visit preferences and retain simplified daily care", async () => {
    const [form, rules, details] = await Promise.all([
        source("user/apply.html"),
        source("firestore.rules"),
        source("admin/application-details.html")
    ]);
    for (const field of ["preferredVisitDays", "preferredVisitTimes", "unavailableVisitDates", "visitAvailabilityNotes"]) {
        assert.doesNotMatch(form, new RegExp(field));
        const createRule = rules.match(/function validApplicationCreate[\s\S]*?(?=function validApplicationTransition)/)?.[0] || "";
        assert.doesNotMatch(createRule, new RegExp(field));
    }
    assert.match(form, />Daily Pet Care<\/label>/);
    assert.match(form, /feeding, exercise, supervision, and who will care for the pet when you are away/);
    assert.match(form, /carePlan: inputValue\("carePlan"\)/);
    assert.match(details, /Daily Pet Care/);
});

test("status remains informational while buttons and links use action labels", async () => {
    const [applications, dashboard, appointments] = await Promise.all([
        source("user/application.html"),
        source("user/dashboard.html"),
        source("user/appointment.html")
    ]);
    const pages = `${applications}\n${dashboard}\n${appointments}`;
    assert.doesNotMatch(pages, /<(?:button|a)[^>]*>\s*(?:Reviewing|Pending|Home Visit Scheduled|Approved)\s*<\/(?:button|a)>/i);
    assert.match(pages, /Provide Availability/);
    assert.match(pages, /View Home Visit Details/);
    assertInlineModuleParses(applications);
    assertInlineModuleParses(dashboard);
    assertInlineModuleParses(appointments);
});
