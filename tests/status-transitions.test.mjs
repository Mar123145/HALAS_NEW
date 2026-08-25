import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
    ADOPTION_STATUSES,
    APPLICATION_STATUSES,
    APPOINTMENT_STATUSES,
    HANDOVER_STATUSES,
    PET_STATUSES,
    canTransitionAdoptionStatus,
    canTransitionApplicationStatus,
    canTransitionAppointmentStatus,
    canTransitionHandoverStatus,
    canTransitionPetStatus
} from "../admin/status-transitions.mjs";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("application transitions match the implemented review, Home Visit, decision, and withdrawal workflow", () => {
    assert.equal(canTransitionApplicationStatus("pending", "reviewing"), true);
    assert.equal(canTransitionApplicationStatus("under review", "home_visit_scheduled"), true);
    assert.equal(canTransitionApplicationStatus("under review", "reviewing"), true);
    assert.equal(canTransitionApplicationStatus("visit scheduled", "visit completed"), true);
    assert.equal(canTransitionApplicationStatus("home_visit_completed", "approved"), true);
    assert.equal(canTransitionApplicationStatus("approved", "cancelled"), true);
    assert.equal(canTransitionApplicationStatus("reviewing", "withdrawn"), true);

    assert.equal(canTransitionApplicationStatus("pending", "approved"), false);
    assert.equal(canTransitionApplicationStatus("pending", "cancelled"), false);
    assert.equal(canTransitionApplicationStatus("reviewing", "approved"), false);
    assert.equal(canTransitionApplicationStatus("rejected", "reviewing"), false);
});

test("appointment and handover guards allow only actions exposed by the current workflow", () => {
    assert.equal(canTransitionAppointmentStatus("proposed", "scheduled"), true);
    assert.equal(canTransitionAppointmentStatus("scheduled", "reschedule_requested"), true);
    assert.equal(canTransitionAppointmentStatus("scheduled", "completed"), true);
    assert.equal(canTransitionAppointmentStatus("unable_to_complete", "proposed"), true);
    assert.equal(canTransitionAppointmentStatus("proposed", "completed"), false);
    assert.equal(canTransitionAppointmentStatus("completed", "scheduled"), false);

    assert.equal(canTransitionHandoverStatus("not_scheduled", "proposed"), true);
    assert.equal(canTransitionHandoverStatus("proposed", "scheduled"), true);
    assert.equal(canTransitionHandoverStatus("proposed", "reschedule_requested"), true);
    assert.equal(canTransitionHandoverStatus("scheduled", "completed"), true);
    assert.equal(canTransitionHandoverStatus("not_scheduled", "completed"), false);
    assert.equal(canTransitionHandoverStatus("completed", "proposed"), false);
});

test("adoption and pet guards preserve the reservation lifecycle", () => {
    assert.equal(canTransitionAdoptionStatus("pending_handover", "completed"), true);
    assert.equal(canTransitionAdoptionStatus("pending_handover", "cancelled"), true);
    assert.equal(canTransitionAdoptionStatus("completed", "cancelled"), false);

    assert.equal(canTransitionPetStatus("available", "reserved"), true);
    assert.equal(canTransitionPetStatus("reserved", "adopted"), true);
    assert.equal(canTransitionPetStatus("reserved", "available"), true);
    assert.equal(canTransitionPetStatus("adopted", "available"), false);
    assert.equal(canTransitionPetStatus("available", "adopted"), false);
    assert.equal(canTransitionPetStatus("available", "invented_status"), false);
    assert.equal(canTransitionPetStatus("invented_status", "invented_status"), false);
});

test("the transition vocabulary contains only existing application statuses", () => {
    assert.deepEqual(APPLICATION_STATUSES, [
        "pending", "reviewing", "home_visit_scheduled", "home_visit_completed",
        "approved", "rejected", "cancelled", "withdrawn"
    ]);
    assert.deepEqual(APPOINTMENT_STATUSES, [
        "proposed", "scheduled", "reschedule_requested", "cancel_requested",
        "completed", "cancelled", "unable_to_complete"
    ]);
    assert.deepEqual(HANDOVER_STATUSES, ["not_scheduled", "proposed", "reschedule_requested", "scheduled", "completed"]);
    assert.deepEqual(ADOPTION_STATUSES, ["pending_handover", "completed", "cancelled"]);
    assert.deepEqual(PET_STATUSES, ["available", "unavailable", "pending", "reserved", "adopted"]);
});

test("workflow writes and UI entry points reuse transactional transition guards", async () => {
    const [workflows, details, dashboard, petDetails] = await Promise.all([
        source("admin/firestore-workflows.mjs"),
        source("admin/application-details.html"),
        source("admin/dashboard.html"),
        source("admin/pet-details.html")
    ]);

    for (const guard of [
        "canTransitionApplicationStatus", "canTransitionAppointmentStatus",
        "canTransitionHandoverStatus", "canTransitionAdoptionStatus", "canTransitionPetStatus"
    ]) {
        assert.match(workflows, new RegExp(`requireStatusTransition\\([^\\n]+${guard}`));
    }
    assert.match(details, /markApplicationReviewingAtomically/);
    assert.match(dashboard, /markApplicationReviewingAtomically/);
    assert.match(dashboard, /updatePetListingStatusAtomically/);
    assert.match(petDetails, /updatePetProfileAtomically/);
    assert.doesNotMatch(details, /updateDoc\(doc\(db, "applications", applicationId\)/);
});

test("Firestore rules use compact guards for critical status families", async () => {
    const rules = await source("firestore.rules");
    assert.match(rules, /function validApplicationTransition\(\)/);
    assert.doesNotMatch(rules, /from == "pending" && to in \["reviewing", "rejected", "cancelled"\]/);
    assert.match(rules, /function validAppointmentStatusTransition\(\)/);
    assert.match(rules, /allow update: if validAppointmentStatusTransition\(\)/);
    assert.match(rules, /function validAdoptionStatusTransition\(\)/);
    assert.match(rules, /function validHandoverStatusTransition\(\)/);
    assert.match(rules, /status in \["available", "unavailable", "pending"\]/);
});
