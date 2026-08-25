const HISTORICAL_APPLICATION_STATUSES = new Set(["rejected", "withdrawn", "cancelled"]);

export function applicationCtaState(application, canApply) {
    if (!application) return canApply ? "start" : "unavailable";
    const status = String(application.status || "").trim().toLowerCase().replaceAll(" ", "_");
    return HISTORICAL_APPLICATION_STATUSES.has(status) ? "historical" : "active";
}

export function petApplicationUnavailableMessage(petOrStatus) {
    const pet = typeof petOrStatus === "string" ? { status: petOrStatus } : (petOrStatus || {});
    const listingStatus = String(pet.status || "").trim().toLowerCase().replaceAll(" ", "_");
    const adoptionStatus = String(pet.adoptionStatus || "").trim().toLowerCase().replaceAll(" ", "_");
    const status = [listingStatus, adoptionStatus].includes("adopted")
        ? "adopted"
        : [listingStatus, adoptionStatus].includes("reserved") || pet.activeAdoptionId
            ? "reserved"
            : listingStatus;

    if (status === "available") return "";
    if (status === "reserved") {
        return "New applications are closed because this pet is reserved for an approved adoption pending handover.";
    }
    if (status === "adopted") {
        return "New applications are closed because this pet's adoption has been completed.";
    }
    if (status === "unavailable") {
        return "New applications are closed because shelter staff have marked this pet unavailable.";
    }
    return "New applications are closed because this pet is not currently available for adoption.";
}
