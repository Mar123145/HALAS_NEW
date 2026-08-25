import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("adopter application and adoption-history lists retain visible empty states", async () => {
    const [applications, history] = await Promise.all([
        source("user/application.html"),
        source("user/adoption-history.html")
    ]);

    assert.match(applications, /if \(!items\.length\)[\s\S]*?No applications found/);
    assert.match(history, /if \(!applications\.length\)[\s\S]*?No adoption history yet/);
});

test("admin application, pet, and adoption lists retain visible empty states", async () => {
    const dashboard = await source("admin/dashboard.html");

    assert.match(dashboard, /if \(!filteredApplications\.length\)[\s\S]*?No applications found/);
    assert.match(dashboard, /if \(!filteredPets\.length\)[\s\S]*?No animals found/);
    assert.match(dashboard, /if \(!pendingHandovers\.length\)[\s\S]*?No pending handovers/);
});
