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

test("available pet cards do not offer a redundant Mark Available action", async () => {
    const dashboard = await readFile(new URL("../admin/dashboard.html", import.meta.url), "utf8");

    assert.match(dashboard, /!\["available", "reserved", "adopted"\]\.includes\(normalizeStatus\(pet\.status\)\)/);
    assert.match(dashboard, />Mark Available<\/button>/);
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

test("public pet listings include adopter-safe care details and exclude previous-owner information", async () => {
    const [addPet, petDetails, dashboard, adopterDetails] = await Promise.all([
        readFile(new URL("../admin/add-pet.html", import.meta.url), "utf8"),
        readFile(new URL("../admin/pet-details.html", import.meta.url), "utf8"),
        readFile(new URL("../admin/dashboard.html", import.meta.url), "utf8"),
        readFile(new URL("../user/pet-details.html", import.meta.url), "utf8")
    ]);

    const listingBlock = (source, marker) => {
        const start = source.indexOf(marker);
        assert.ok(start >= 0, `Missing ${marker}`);
        const end = source.indexOf("};", start);
        assert.ok(end > start, `Could not isolate ${marker}`);
        return source.slice(start, end);
    };

    const addListing = listingBlock(addPet, "const publicListing = {");
    const editListing = listingBlock(petDetails, "const publicListing = {");
    const dashboardListing = listingBlock(dashboard, "const payload = {");
    for (const listing of [addListing, editListing, dashboardListing]) {
        for (const field of [
            "weight", "healthStatus", "vaccinationStatus", "medicalConditions",
            "allergies", "medications", "lastVetVisit", "nextVetAppointment",
            "rescueDate", "behaviorNotes", "traumaCareNotes"
        ]) {
            assert.match(listing, new RegExp(`\\b${field}:`));
        }
        assert.doesNotMatch(listing, /previousOwner(?:Info|Information)\s*:/);
    }

    assert.match(adopterDetails, /\["traumaCareNotes", "specialCareNotes", "traumaSpecialCareNotes", "traumaOrSpecialCareNotes"\]/);
    assert.doesNotMatch(adopterDetails, /previousOwnerInfo|previousOwnerInformation|Previous Owner \/ Background/);
    assert.match(addPet, /previousOwnerInformation: nullableValue\("previousOwnerInfo"\)/);
    assert.match(petDetails, /previousOwnerInformation: nullableValue\("previousOwnerInfo"\)/);
    assert.match(petDetails, /updatePetProfileAtomically\(db, petId, privateProfile, publicListing, currentAdmin\.uid\)/);
    assert.match(dashboard, /batch\.set\(doc\(db, "pets", profileId\), payload\)/);
    assert.match(adopterDetails, /"5": "Ideal"/);
    assert.match(adopterDetails, /`\$\{score\}\/9 — \$\{labels\[score\]\}`/);
});

test("private-profile publishing uses an integrated optional-description modal", async () => {
    const dashboard = await readFile(new URL("../admin/dashboard.html", import.meta.url), "utf8");

    assert.match(dashboard, /id="listingModal"/);
    assert.match(dashboard, />Edit Private Profile<\/a>/);
    assert.match(dashboard, />Sync Public Listing<\/button>/);
    assert.match(dashboard, /Public adoption description[\s\S]{0,100}\(optional\)/);
    assert.match(dashboard, /Previous-owner information remains private in the admin animal profile/);
    assert.match(dashboard, /await showListingPrompt\(profile, existingListing\)/);
    assert.doesNotMatch(dashboard, /window\.prompt\s*\(/);
});

test("app-created private profiles can be edited without a public pet listing", async () => {
    const petDetails = await readFile(new URL("../admin/pet-details.html", import.meta.url), "utf8");

    assert.match(petDetails, /if \(!petSnap\.exists\(\) && !profileSnap\.exists\(\)\)/);
    assert.doesNotMatch(petDetails, /if \(!petSnap\.exists\(\)\) \{/);
    assert.match(petDetails, /currentPet = petSnap\.exists\(\)/);
    assert.match(petDetails, /configureEditorMode\(Boolean\(currentPet\)\)/);
    assert.match(petDetails, /visibilityStatus: published \? "published" : "private"/);
    assert.match(petDetails, /if \(published\) \{[\s\S]*updatePetProfileAtomically[\s\S]*\} else \{[\s\S]*updateDoc\(doc\(db, "petProfiles", petId\), privateProfile\)/);
    assert.match(petDetails, /remains unpublished/);
});

test("application workflows do not use browser-native localhost dialogs", async () => {
    for (const path of [
        "../admin/add-pet.html",
        "../admin/pet-details.html",
        "../admin/dashboard.html",
        "../admin/application-details.html",
        "../admin/messages.html",
        "../admin/schedule-visit.html",
        "../user/application.html",
        "../user/appointment.html",
        "../user/browse.html",
        "../user/dashboard.html",
        "../user/saved-pets.html"
    ]) {
        const page = await readFile(new URL(path, import.meta.url), "utf8");
        assert.doesNotMatch(page, /(?:window\.)?(?:alert|prompt|confirm)\s*\(/, path);
    }
});
