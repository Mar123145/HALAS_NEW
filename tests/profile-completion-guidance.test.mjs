import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
    PROFILE_COMPLETION_FIELDS,
    calculateProfileCompletion,
    missingProfileFields
} from "../user/profile-completion.mjs";

const expectedKeys = [
    "lastName",
    "firstName",
    "email",
    "contactNumber",
    "address",
    "city",
    "province",
    "zipCode",
    "homeType",
    "ownership",
    "currentPets",
    "children",
    "householdNotes",
    "preferredPet",
    "preferredAge",
    "preferredSize",
    "adoptionReason"
];

test("the existing 17 profile-completion fields remain the single eligibility source", () => {
    assert.deepEqual(PROFILE_COMPLETION_FIELDS.map((field) => field.key), expectedKeys);

    const completeProfile = Object.fromEntries(expectedKeys.map((key) => [key, "complete"]));
    assert.equal(calculateProfileCompletion(completeProfile), 100);
    assert.deepEqual(missingProfileFields(completeProfile), []);

    completeProfile.zipCode = "";
    assert.equal(calculateProfileCompletion(completeProfile), 94);
    assert.deepEqual(missingProfileFields(completeProfile).map((field) => field.key), ["zipCode"]);
});

test("incomplete application guidance lists missing fields as Profile-page links", async () => {
    const apply = await readFile(new URL("../user/apply.html", import.meta.url), "utf8");

    assert.match(apply, /const missingFields = missingProfileFields\(currentProfile\)/);
    assert.match(apply, /missingFields\.forEach\(\(field\) =>/);
    assert.match(apply, /link\.href = `profile\.html#\$\{field\.section\}`/);
    assert.match(apply, /label\.textContent = field\.label/);
    assert.match(apply, /messageCloseBtn\.textContent = "Go to Profile"/);
    assert.equal((apply.match(/showIncompleteProfileMessage\(\)/g) || []).length, 3);
});

test("Profile visually marks eligibility fields without changing browser validation", async () => {
    const profile = await readFile(new URL("../user/profile.html", import.meta.url), "utf8");

    assert.match(profile, /PROFILE_COMPLETION_FIELDS\.forEach\(\(field\) =>/);
    assert.match(profile, /control\.dataset\.adoptionRequired = "true"/);
    assert.match(profile, /marker\.textContent = "Required for adoption"/);
    assert.match(profile, /control\.classList\.toggle\("border-amber-400", missingKeys\.has\(field\.key\)\)/);
    assert.match(profile, /Your profile meets the current adoption application requirements/);

    for (const inputId of [
        "zipCode",
        "homeType",
        "ownership",
        "currentPets",
        "children",
        "householdNotes",
        "petType",
        "petAge",
        "petSize",
        "adoptionReason"
    ]) {
        assert.doesNotMatch(profile, new RegExp(`id="${inputId}"[^>]*\\srequired(?:\\s|>)`));
    }
});

test("Apply, Profile, and Dashboard all consume the shared completion calculation", async () => {
    const pages = await Promise.all([
        readFile(new URL("../user/apply.html", import.meta.url), "utf8"),
        readFile(new URL("../user/profile.html", import.meta.url), "utf8"),
        readFile(new URL("../user/dashboard.html", import.meta.url), "utf8")
    ]);

    for (const page of pages) {
        assert.match(page, /from "\.\/profile-completion\.mjs"/);
        assert.doesNotMatch(page, /const completionFields = \[/);
        assert.doesNotMatch(page, /const requiredFields = \[/);
    }
});

test("Apply auto-fills Profile household values using matching select options", async () => {
    const apply = await readFile(new URL("../user/apply.html", import.meta.url), "utf8");
    assert.match(apply, /<option value="Condominium">Condominium<\/option>/);
    assert.match(apply, /<option value="Owned">Owned<\/option>/);
    assert.match(apply, /<option value="Rented">Rented<\/option>/);
    assert.match(apply, /data\.homeType === "Condo" \? "Condominium"/);
    assert.match(apply, /data\.ownership === "Own" \? "Owned"/);
    assert.doesNotMatch(apply, /renderUnavailableDates\(\)/);
    assert.doesNotMatch(apply, /updateVisitOptionStyles\(\)/);
});
