import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("Browse Reserved filter uses the current reserved pet status", async () => {
    const browse = await readFile(new URL("../user/browse.html", import.meta.url), "utf8");

    assert.match(browse, /<option value="reserved">Reserved<\/option>/);
    assert.doesNotMatch(browse, /<option value="pending">Pending \/ Reserved<\/option>/);
    assert.match(browse, /const status = normalizeStatus\(pet\.status\)/);
    assert.match(browse, /status === selectedStatus/);
});

test("admin forms do not offer manual reserved or adopted lifecycle changes", async () => {
    const [addPet, petDetails] = await Promise.all([
        readFile(new URL("../admin/add-pet.html", import.meta.url), "utf8"),
        readFile(new URL("../admin/pet-details.html", import.meta.url), "utf8")
    ]);

    assert.doesNotMatch(addPet, /<option value="(?:reserved|adopted)"/);
    assert.match(addPet, /lifecycleLocked: false/);
    assert.match(petDetails, /<option value="reserved" disabled>/);
    assert.match(petDetails, /<option value="adopted" disabled>/);
    assert.match(petDetails, /statusSelect\.disabled = workflowManagedStatus/);
    assert.match(petDetails, /lifecycleLocked: currentPet\?\.lifecycleLocked === false \? false : true/);
});

test("dashboard unpublish is blocked for lifecycle and application or adoption history", async () => {
    const dashboard = await readFile(new URL("../admin/dashboard.html", import.meta.url), "utf8");

    assert.match(dashboard, /hasApplicationHistory/);
    assert.match(dashboard, /hasAdoptionHistory/);
    assert.match(dashboard, /listing\?\.lifecycleLocked !== false/);
    assert.match(dashboard, /Boolean\(listing\?\.activeAdoptionId\)/);
    assert.match(dashboard, /\["reserved", "adopted"\]\.includes\(listingStatus\)/);
    assert.match(dashboard, /Listings with application or adoption history cannot be unpublished/);
    assert.match(dashboard, /if \(lifecycleProtected\)/);
    assert.match(dashboard, /batch\.delete\(doc\(db, "pets", profileId\)\)/);
});

test("new and republished listings preserve the permanent lifecycle lock", async () => {
    const [dashboard, workflows] = await Promise.all([
        readFile(new URL("../admin/dashboard.html", import.meta.url), "utf8"),
        readFile(new URL("../admin/firestore-workflows.mjs", import.meta.url), "utf8")
    ]);

    assert.match(dashboard, /lifecycleLocked: existingListing/);
    assert.match(dashboard, /activeAdoptionId: existingListing\?\.activeAdoptionId \|\| null/);
    assert.match(workflows, /if \(pet\.lifecycleLocked === false\)/);
    assert.match(workflows, /lifecycleLocked: true/);
    assert.match(workflows, /transaction\.set\(applicationRef, payload\)/);
});
