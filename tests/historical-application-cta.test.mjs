import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { applicationCtaState } from "../user/application-cta.mjs";

const root = new URL("../", import.meta.url);

function source(path) {
    return readFile(new URL(path, root), "utf8");
}

test("no existing application allows Start Application", () => {
    assert.equal(applicationCtaState(null, true), "start");
});

test("pending application does not allow Start Application", () => {
    assert.equal(applicationCtaState({ status: "pending" }, true), "active");
});

test("reviewing application does not allow Start Application", () => {
    assert.equal(applicationCtaState({ status: "reviewing" }, true), "active");
});

test("rejected application does not allow Start Application", () => {
    assert.equal(applicationCtaState({ status: "rejected" }, true), "historical");
});

test("withdrawn application does not allow Start Application", () => {
    assert.equal(applicationCtaState({ status: "withdrawn" }, true), "historical");
});

test("cancelled application does not allow Start Application", () => {
    assert.equal(applicationCtaState({ status: "cancelled" }, true), "historical");
});

test("pet details and saved pets expose Previous and View Application behavior", async () => {
    const [details, saved] = await Promise.all([
        source("user/pet-details.html"),
        source("user/saved-pets.html")
    ]);
    for (const page of [details, saved]) {
        assert.match(page, /applicationCtaState\(existingApplication, canApply\)/);
        assert.match(page, /Previous Application/);
        assert.match(page, /View Application/);
        assert.doesNotMatch(page, /!isClosedApplication/);
    }
});

test("Apply flow still prevents duplicate application creation", async () => {
    const apply = await source("user/apply.html");
    assert.match(apply, /legacySnapshot\.docs\.some\(\(docSnap\) => docSnap\.data\(\)\.petId === petId\)/);
    assert.match(apply, /if \(duplicateApplication\)/);
    assert.match(apply, /createApplicationAtomically\(/);
    assert.match(apply, /error\?\.workflowCode === "application-exists"/);
});

test("active and supported legacy application statuses retain existing-application behavior", () => {
    for (const status of [
        "home_visit_scheduled", "home_visit_completed", "approved",
        "under review", "visit scheduled", "visit completed"
    ]) {
        assert.equal(applicationCtaState({ status }, true), "active", status);
    }
});
