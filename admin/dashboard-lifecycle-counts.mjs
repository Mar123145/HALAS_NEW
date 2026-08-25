const ACTIVE_APPLICATION_STATUSES = new Set([
    "pending",
    "reviewing",
    "home_visit_scheduled",
    "home_visit_completed",
    "approved"
]);

const TERMINAL_ADOPTION_STATUSES = new Set(["completed", "cancelled"]);

function normalizeStatus(value, fallback = "") {
    const normalized = String(value || fallback).trim().toLowerCase().replaceAll(" ", "_");
    if (normalized === "under_review") return "reviewing";
    if (normalized === "visit_scheduled") return "home_visit_scheduled";
    if (normalized === "visit_completed") return "home_visit_completed";
    return normalized;
}

function adoptionApplicationKeys(adoption) {
    return [adoption?.applicationId, adoption?.id]
        .filter((value) => typeof value === "string" && value.length > 0);
}

export function isPendingHandoverRecord(adoption) {
    return normalizeStatus(adoption?.status) === "pending_handover";
}

export function summarizeDashboardLifecycle({
    pets = [],
    applications = [],
    appointments = [],
    adoptions = []
} = {}) {
    const terminalAdoptionApplicationIds = new Set();
    adoptions.forEach((adoption) => {
        if (!TERMINAL_ADOPTION_STATUSES.has(normalizeStatus(adoption?.status))) return;
        adoptionApplicationKeys(adoption).forEach((id) => terminalAdoptionApplicationIds.add(id));
    });

    const activeApplicationIds = new Set();
    let activeApplications = 0;
    let pendingReviews = 0;
    applications.forEach((application) => {
        const status = normalizeStatus(application?.status, "pending");
        const isActive = ACTIVE_APPLICATION_STATUSES.has(status)
            && !terminalAdoptionApplicationIds.has(application?.id);
        if (!isActive) return;
        activeApplications += 1;
        if (application?.id) activeApplicationIds.add(application.id);
        if (status === "pending") pendingReviews += 1;
    });

    const applicationsById = new Map(
        applications
            .filter((application) => application?.id)
            .map((application) => [application.id, application])
    );
    const scheduledVisits = appointments.filter((appointment) => {
        if (normalizeStatus(appointment?.status) !== "scheduled") return false;
        const application = applicationsById.get(appointment?.applicationId);
        return Boolean(
            application
            && activeApplicationIds.has(application.id)
            && normalizeStatus(application.status) === "home_visit_scheduled"
            && application.activeAppointmentId === appointment.id
        );
    }).length;

    const pendingHandovers = adoptions.filter(isPendingHandoverRecord).length;
    const scheduledHandovers = adoptions.filter((adoption) => (
        isPendingHandoverRecord(adoption)
        && normalizeStatus(adoption?.handoverStatus, "not_scheduled") === "scheduled"
    )).length;

    return {
        totalPets: pets.length,
        availablePets: pets.filter((pet) => (
            normalizeStatus(pet?.status) === "available"
            && ["", "available"].includes(normalizeStatus(pet?.adoptionStatus))
            && (pet?.activeAdoptionId ?? null) === null
        )).length,
        reservedPets: pets.filter((pet) => normalizeStatus(pet?.status) === "reserved").length,
        adoptedPets: pets.filter((pet) => normalizeStatus(pet?.status) === "adopted").length,
        pendingPets: pets.filter((pet) => normalizeStatus(pet?.status) === "pending").length,
        unavailablePets: pets.filter((pet) => normalizeStatus(pet?.status) === "unavailable").length,
        activeApplications,
        pendingReviews,
        scheduledVisits,
        pendingHandovers,
        scheduledHandovers,
        completedAdoptions: adoptions.filter((adoption) => normalizeStatus(adoption?.status) === "completed").length
    };
}
