import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { summarizeDashboardLifecycle } from "../admin/dashboard-lifecycle-counts.mjs";

test("dashboard lifecycle counts use each collection's current canonical records", () => {
    const counts = summarizeDashboardLifecycle({
        pets: [
            { id: "available", status: "available" },
            { id: "reserved-link", status: "available", adoptionStatus: "reserved" },
            { id: "active-link", status: "available", activeAdoptionId: "adoption-1" },
            { id: "reserved", status: "reserved" },
            { id: "adopted", status: "adopted" },
            { id: "pending", status: "pending" },
            { id: "unavailable", status: "unavailable" }
        ],
        applications: [
            { id: "pending", status: "pending" },
            { id: "review", status: "reviewing" },
            { id: "visit", status: "home_visit_scheduled", activeAppointmentId: "visit-current" },
            { id: "stale-visit", status: "home_visit_scheduled", activeAppointmentId: "visit-new" },
            { id: "evaluated", status: "home_visit_completed" },
            { id: "handover", status: "approved" },
            { id: "done", status: "approved" },
            { id: "cancelled-adoption", status: "approved" },
            { id: "rejected", status: "rejected" },
            { id: "withdrawn", status: "withdrawn" }
        ],
        appointments: [
            { id: "visit-current", applicationId: "visit", status: "scheduled" },
            { id: "visit-proposed", applicationId: "visit", status: "proposed" },
            { id: "visit-old", applicationId: "visit", status: "scheduled" },
            { id: "visit-stale", applicationId: "stale-visit", status: "scheduled" },
            { id: "visit-done", applicationId: "done", status: "scheduled" }
        ],
        adoptions: [
            { id: "done", applicationId: "done", status: "completed", handoverStatus: "completed" },
            { id: "cancelled-adoption", applicationId: "cancelled-adoption", status: "cancelled" },
            { id: "handover", applicationId: "handover", status: "pending_handover", handoverStatus: "scheduled" },
            { id: "handover-proposed", status: "pending_handover", handoverStatus: "proposed" },
            { id: "historical-completion", status: "completed" }
        ]
    });

    assert.deepEqual(counts, {
        totalPets: 7,
        availablePets: 1,
        reservedPets: 1,
        adoptedPets: 1,
        pendingPets: 1,
        unavailablePets: 1,
        activeApplications: 6,
        pendingReviews: 1,
        scheduledVisits: 1,
        pendingHandovers: 2,
        scheduledHandovers: 1,
        completedAdoptions: 2
    });
});

test("dashboard lifecycle counts normalize legacy workflow spelling without broadening stages", () => {
    const counts = summarizeDashboardLifecycle({
        applications: [
            { id: "review", status: "under review" },
            { id: "visit", status: "visit scheduled", activeAppointmentId: "appointment" }
        ],
        appointments: [
            { id: "appointment", applicationId: "visit", status: "scheduled" }
        ],
        adoptions: [
            { id: "handover", status: "pending handover", handoverStatus: "scheduled" }
        ]
    });

    assert.equal(counts.activeApplications, 2);
    assert.equal(counts.scheduledVisits, 1);
    assert.equal(counts.pendingHandovers, 1);
    assert.equal(counts.scheduledHandovers, 1);
});

test("admin overview displays distinct lifecycle counts without additional data queries", async () => {
    const dashboard = await readFile(new URL("../admin/dashboard.html", import.meta.url), "utf8");

    assert.match(dashboard, /summarizeDashboardLifecycle\(\{ pets, applications, appointments, adoptions \}\)/);
    assert.match(dashboard, /counts\.availablePets/);
    assert.match(dashboard, /counts\.reservedPets/);
    assert.match(dashboard, /counts\.adoptedPets/);
    assert.match(dashboard, /counts\.activeApplications/);
    assert.match(dashboard, /counts\.pendingReviews/);
    assert.match(dashboard, /counts\.scheduledVisits/);
    assert.match(dashboard, /counts\.scheduledHandovers/);
    assert.match(dashboard, /counts\.completedAdoptions/);
    assert.match(dashboard, /available: lifecycleCounts\.availablePets/);
    assert.match(dashboard, /reserved: lifecycleCounts\.reservedPets/);
    assert.match(dashboard, /adopted: lifecycleCounts\.adoptedPets/);
    assert.match(dashboard, /pending: lifecycleCounts\.pendingPets/);
    assert.match(dashboard, /unavailable: lifecycleCounts\.unavailablePets/);
    assert.match(dashboard, /labels: \["Available", "Reserved", "Adopted", "Pending Listing Review", "Unavailable"\]/);
    assert.match(dashboard, /statusCounts\.unavailable/);
    assert.match(dashboard, />Unavailable: \$\{statusCounts\.unavailable\}<\/span>/);
    assert.match(dashboard, /<option value="unavailable">Unavailable<\/option>/);
    assert.match(dashboard, /<option value="pending">Pending Listing Review<\/option>/);
    assert.doesNotMatch(dashboard, />Pending Review:/);
    assert.equal((dashboard.match(/getCollectionItems\("adoptions"\)/g) || []).length, 1);
    assert.equal((dashboard.match(/getCollectionItems\("appointments"\)/g) || []).length, 1);
});
