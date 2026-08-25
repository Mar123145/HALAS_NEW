function normalizedStatus(value) {
    return String(value || "").trim().toLowerCase().replaceAll(" ", "_");
}

function canonicalApplicationStatus(value) {
    const status = normalizedStatus(value);
    if (status === "under_review") return "reviewing";
    if (status === "visit_scheduled") return "home_visit_scheduled";
    if (status === "visit_completed") return "home_visit_completed";
    return status;
}

function transitionAllowed(transitions, statuses, from, to, canonicalize = normalizedStatus) {
    const current = canonicalize(from);
    const next = canonicalize(to);
    return statuses.includes(current)
        && statuses.includes(next)
        && (current === next || transitions[current]?.includes(next) === true);
}

export const APPLICATION_STATUSES = Object.freeze([
    "pending", "reviewing", "home_visit_scheduled", "home_visit_completed",
    "approved", "rejected", "cancelled", "withdrawn"
]);
export const APPOINTMENT_STATUSES = Object.freeze([
    "proposed", "scheduled", "reschedule_requested", "cancel_requested",
    "completed", "cancelled", "unable_to_complete"
]);
export const HANDOVER_STATUSES = Object.freeze([
    "not_scheduled", "proposed", "reschedule_requested", "scheduled", "completed"
]);
export const ADOPTION_STATUSES = Object.freeze(["pending_handover", "completed", "cancelled"]);
export const PET_STATUSES = Object.freeze(["available", "unavailable", "pending", "reserved", "adopted"]);

const APPLICATION_TRANSITIONS = Object.freeze({
    pending: ["reviewing", "rejected", "withdrawn"],
    reviewing: ["home_visit_scheduled", "rejected", "withdrawn"],
    home_visit_scheduled: ["reviewing", "home_visit_completed", "rejected", "withdrawn"],
    home_visit_completed: ["approved", "rejected", "withdrawn"],
    approved: ["cancelled"]
});

const APPOINTMENT_TRANSITIONS = Object.freeze({
    proposed: ["scheduled", "reschedule_requested", "cancel_requested", "cancelled"],
    scheduled: ["reschedule_requested", "cancel_requested", "completed", "cancelled", "unable_to_complete"],
    reschedule_requested: ["proposed", "scheduled", "cancelled"],
    cancel_requested: ["proposed", "scheduled", "cancelled"],
    completed: ["proposed"],
    cancelled: ["proposed"],
    unable_to_complete: ["proposed"]
});

const HANDOVER_TRANSITIONS = Object.freeze({
    not_scheduled: ["proposed"],
    proposed: ["scheduled", "reschedule_requested"],
    reschedule_requested: ["proposed"],
    scheduled: ["completed"]
});

const ADOPTION_TRANSITIONS = Object.freeze({
    pending_handover: ["completed", "cancelled"]
});

const PET_TRANSITIONS = Object.freeze({
    available: ["unavailable", "pending", "reserved"],
    unavailable: ["available", "pending"],
    pending: ["available", "unavailable"],
    reserved: ["available", "adopted"]
});

export function canTransitionApplicationStatus(from, to) {
    return transitionAllowed(APPLICATION_TRANSITIONS, APPLICATION_STATUSES, from, to, canonicalApplicationStatus);
}

export function canTransitionAppointmentStatus(from, to) {
    return transitionAllowed(APPOINTMENT_TRANSITIONS, APPOINTMENT_STATUSES, from, to);
}

export function canTransitionHandoverStatus(from, to) {
    return transitionAllowed(HANDOVER_TRANSITIONS, HANDOVER_STATUSES, from, to);
}

export function canTransitionAdoptionStatus(from, to) {
    return transitionAllowed(ADOPTION_TRANSITIONS, ADOPTION_STATUSES, from, to);
}

export function canTransitionPetStatus(from, to) {
    return transitionAllowed(PET_TRANSITIONS, PET_STATUSES, from, to);
}
