const HISTORICAL_APPLICATION_STATUSES = new Set(["rejected", "withdrawn", "cancelled"]);

export function applicationCtaState(application, canApply) {
    if (!application) return canApply ? "start" : "unavailable";
    const status = String(application.status || "").trim().toLowerCase().replaceAll(" ", "_");
    return HISTORICAL_APPLICATION_STATUSES.has(status) ? "historical" : "active";
}
