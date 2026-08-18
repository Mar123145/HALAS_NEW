import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("Admin Overview summarizes pending handovers from the existing adoptions data", async () => {
    const dashboard = await readFile(new URL("../admin/dashboard.html", import.meta.url), "utf8");

    assert.match(dashboard, /id="pendingHandoversCount"/);
    assert.match(dashboard, /id="pendingHandoversList"/);
    assert.match(dashboard, /normalizeStatus\(adoption\.status\) === "pending_handover"/);
    assert.match(dashboard, /pendingHandoversCount\.textContent = pendingHandovers\.length/);
    assert.match(dashboard, /renderPendingHandovers\(\)/);
});

test("pending handover rows resolve existing pet and adopter details and link to the application", async () => {
    const dashboard = await readFile(new URL("../admin/dashboard.html", import.meta.url), "utf8");

    assert.match(dashboard, /applications\.find\(\(item\) => item\.id === adoption\.applicationId\)/);
    assert.match(dashboard, /pets\.find\(\(item\) => item\.id === adoption\.petId\)/);
    assert.match(dashboard, /adoption\.handoverScheduledAt \|\| adoption\.handoverDate/);
    assert.match(dashboard, /adoption\.handoverStatus \|\| "not_scheduled"/);
    assert.match(dashboard, /application-details\.html\?id=\$\{encodeURIComponent\(adoption\.applicationId\)\}/);
    assert.match(dashboard, /escapeHtml\(petName\)/);
    assert.match(dashboard, /escapeHtml\(adopterName\)/);
    assert.match(dashboard, /escapeHtml\(schedule\)/);
});

test("handover summary reuses the dashboard's existing collections without adding writes", async () => {
    const dashboard = await readFile(new URL("../admin/dashboard.html", import.meta.url), "utf8");

    assert.equal((dashboard.match(/getCollectionItems\("adoptions"\)/g) || []).length, 1);
    assert.doesNotMatch(dashboard, /(?:addDoc|setDoc|updateDoc|deleteDoc)\([^\n]*"adoptions"/);
});
