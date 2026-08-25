import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

function inlineModule(html) {
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match, "expected an inline module script");
    return match[1];
}

function assertModuleScriptParses(html) {
    const withoutImports = inlineModule(html).replace(
        /\s*import\s+(?:\{[\s\S]*?\}|[^;]+?)\s+from\s+"[^"]+";\s*/g,
        "\n"
    );
    assert.doesNotThrow(() => new Function(withoutImports));
}

test("adopted pet details show the linked completed adoption record", async () => {
    const page = await source("admin/pet-details.html");
    const loader = page.match(/async function loadCompletedAdoptionRecord\(pet\)[\s\S]*?(?=\n\s*async function uploadReplacementPhoto)/)?.[0] || "";

    for (const label of ["Completed Adoption Record", "Adopter", "Adopter Email", "Source Application", "Completion Date"]) {
        assert.match(page, new RegExp(label));
    }
    assert.doesNotMatch(page, />Adopter ID</);
    assert.doesNotMatch(page, /completedAdopterId/);
    assert.doesNotMatch(page, /completedApplicationId/);
    assert.match(loader, /normalizeStatus\(pet\.status\) !== "adopted"/);
    assert.match(loader, /doc\(db, "adoptions", pet\.activeAdoptionId\)/);
    assert.match(loader, /normalizeStatus\(adoption\.status\) !== "completed" \|\| adoption\.petId !== pet\.id/);
    assert.match(loader, /doc\(db, "applications", applicationId\)/);
    assert.match(page, /completedAdoptionDate\.textContent = formatDateTime\(adoption\.completedAt\)/);
    assertModuleScriptParses(page);
});

test("staff identity comes from the linked application without duplicating adoption data", async () => {
    const page = await source("admin/pet-details.html");
    const recordFunctions = page.match(/function adopterName\(application\)[\s\S]*?(?=\n\s*async function uploadReplacementPhoto)/)?.[0] || "";

    assert.match(recordFunctions, /application\?\.applicantName/);
    assert.match(recordFunctions, /application\?\.applicantEmail \|\| application\?\.email/);
    assert.match(recordFunctions, /adoption\.applicationId/);
    assert.match(recordFunctions, /applicationAdopterId === adoption\.adopterId/);
    assert.doesNotMatch(recordFunctions, /(?:addDoc|setDoc|updateDoc|writeBatch|runTransaction)\(/);
});
