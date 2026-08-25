import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const dashboardUrl = new URL("../admin/dashboard.html", import.meta.url);

function overviewMetricHandler(page) {
    const match = page.match(/window\.openOverviewMetric = function\(tabId, status = "all"\) \{([\s\S]*?)\n\s*\};/);
    assert.ok(match, "expected the overview metric handler");
    return match[1];
}

function createMetricHarness(page) {
    const petSearchInput = { value: "existing pet search" };
    const petStatusFilter = { value: "reserved" };
    const applicationSearchInput = { value: "existing application search" };
    const applicationStatusFilter = { value: "under_review" };
    const tabCalls = [];
    const openOverviewMetric = new Function(
        "petSearchInput",
        "petStatusFilter",
        "applicationSearchInput",
        "applicationStatusFilter",
        "switchTab",
        `return function(tabId, status = "all") {${overviewMetricHandler(page)}};`
    )(
        petSearchInput,
        petStatusFilter,
        applicationSearchInput,
        applicationStatusFilter,
        (tabId) => tabCalls.push(tabId)
    );

    return {
        openOverviewMetric,
        petSearchInput,
        petStatusFilter,
        applicationSearchInput,
        applicationStatusFilter,
        tabCalls
    };
}

test("overview metric cards map to existing dashboard tabs and filters", async () => {
    const page = await readFile(dashboardUrl, "utf8");

    for (const [metric, action] of [
        ["total-animals", "openOverviewMetric('pets', 'all')"],
        ["adopted", "openOverviewMetric('pets', 'adopted')"],
        ["pending-reviews", "openOverviewMetric('applications', 'pending')"],
        ["scheduled-visits", "openOverviewMetric('visits')"]
    ]) {
        assert.match(page, new RegExp(`data-overview-metric="${metric}"[^>]+onclick="${action.replace(/[()']/g, "\\$&")}"`));
    }
});

test("overview metric navigation reuses filters, clears stale searches, and does not query", async () => {
    const page = await readFile(dashboardUrl, "utf8");
    const handler = overviewMetricHandler(page);
    assert.doesNotMatch(handler, /(?:getDoc|getDocs|query|collection)\(/);

    const total = createMetricHarness(page);
    total.openOverviewMetric("pets", "all");
    assert.equal(total.petSearchInput.value, "");
    assert.equal(total.petStatusFilter.value, "all");
    assert.deepEqual(total.tabCalls, ["pets"]);

    const adopted = createMetricHarness(page);
    adopted.openOverviewMetric("pets", "adopted");
    assert.equal(adopted.petSearchInput.value, "");
    assert.equal(adopted.petStatusFilter.value, "adopted");
    assert.deepEqual(adopted.tabCalls, ["pets"]);

    const pending = createMetricHarness(page);
    pending.openOverviewMetric("applications", "pending");
    assert.equal(pending.applicationSearchInput.value, "");
    assert.equal(pending.applicationStatusFilter.value, "pending");
    assert.deepEqual(pending.tabCalls, ["applications"]);

    const visits = createMetricHarness(page);
    visits.openOverviewMetric("visits");
    assert.deepEqual(visits.tabCalls, ["visits"]);
});

test("available-animal overview is limited to three with a See all action", async () => {
    const page = await readFile(dashboardUrl, "utf8");

    assert.match(page, /<button type="button" onclick="switchTab\('pets'\)"[^>]*>See all<\/button>/);
    assert.match(page, /normalizeStatus\(pet\.status, "available"\) === "available"\)\.slice\(0, 3\)/);
    assert.doesNotMatch(page, /filteredPets\.slice\(/);
});
