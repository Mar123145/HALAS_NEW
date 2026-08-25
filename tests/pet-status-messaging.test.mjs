import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { petApplicationUnavailableMessage } from "../user/application-cta.mjs";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("pet status messages clearly explain why new applications are closed", () => {
    assert.equal(
        petApplicationUnavailableMessage("reserved"),
        "New applications are closed because this pet is reserved for an approved adoption pending handover."
    );
    assert.equal(
        petApplicationUnavailableMessage("adopted"),
        "New applications are closed because this pet's adoption has been completed."
    );
    assert.equal(
        petApplicationUnavailableMessage("unavailable"),
        "New applications are closed because shelter staff have marked this pet unavailable."
    );
    assert.equal(petApplicationUnavailableMessage("available"), "");
});

test("public status messages never expose the linked adopter", () => {
    const message = petApplicationUnavailableMessage({
        status: "reserved",
        activeAdoptionId: "private-application-id",
        adopterId: "private-user-id",
        adopterName: "Private Person"
    });

    assert.doesNotMatch(message, /private|adopter|user-id|application-id/i);
});

test("existing adopter surfaces reuse the same status-only messaging", async () => {
    const [details, saved, browse, apply] = await Promise.all([
        source("user/pet-details.html"),
        source("user/saved-pets.html"),
        source("user/browse.html"),
        source("user/apply.html")
    ]);

    assert.match(details, /message\.textContent = petApplicationUnavailableMessage\(pet\)/);
    assert.match(saved, /const unavailableMessage = petApplicationUnavailableMessage\(/);
    assert.match(browse, /const unavailableMessage = petApplicationUnavailableMessage\(pet\)/);
    assert.match(apply, /petApplicationUnavailableMessage\(currentPet\)/);
    for (const page of [details, saved, browse, apply]) {
        assert.doesNotMatch(page, /petApplicationUnavailableMessage\([^)]*adopter/i);
    }
});
