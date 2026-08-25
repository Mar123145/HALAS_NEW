import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("admin application search covers human-readable application details", async () => {
    const page = await source("admin/dashboard.html");
    const render = page.match(/function renderApplicationsTable\(\)[\s\S]*?(?=\n\s*function renderPetsGrid)/)?.[0] || "";

    assert.match(page, /id="applicationSearchInput"[^>]*type="search"/);
    assert.match(page, /placeholder="Search adopter, pet, email, or phone\.\.\."/);
    assert.match(render, /const searchTerm = applicationSearchInput\.value\.trim\(\)\.toLowerCase\(\)/);
    assert.match(render, /const haystack = \[[\s\S]*getPersonName\(app\),[\s\S]*getPetName\(app\)/);
    assert.doesNotMatch(render, /const haystack = \[[\s\S]*app\.id,/);
    assert.match(render, /haystack\.includes\(searchTerm\)/);
});

test("application search reuses loaded records and does not issue queries", async () => {
    const page = await source("admin/dashboard.html");
    const render = page.match(/function renderApplicationsTable\(\)[\s\S]*?(?=\n\s*function renderPetsGrid)/)?.[0] || "";

    assert.match(render, /applications\.filter\(\(app\) =>/);
    assert.doesNotMatch(render, /(?:getDoc|getDocs|query|collection)\(/);
    assert.match(page, /applicationSearchInput\.addEventListener\("input", renderApplicationsTable\)/);
});
