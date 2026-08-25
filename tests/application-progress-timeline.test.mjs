import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const pageUrl = new URL("../admin/application-details.html", import.meta.url);

function assertModuleScriptParses(html) {
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match, "expected an inline module script");
    const withoutImports = match[1].replace(
        /\s*import\s+(?:\{[\s\S]*?\}|[^;]+?)\s+from\s+"[^"]+";\s*/g,
        "\n"
    );
    assert.doesNotThrow(() => new Function(withoutImports));
}

test("admin application details has one compact progress timeline in the existing page", async () => {
    const page = await readFile(pageUrl, "utf8");
    assert.match(page, /id="applicationProgressTimeline"/);
    assert.match(page, /grid grid-cols-2[^"]*xl:grid-cols-6/);
    for (const label of ["Submitted", "Review", "Home Visit", "Decision", "Handover", "Adoption Complete"]) {
        assert.match(page, new RegExp(`label: "${label}"`));
    }
    assert.equal((page.match(/id="applicationProgressTimeline"/g) || []).length, 1);
    assertModuleScriptParses(page);
});

test("timeline derives completed, current, and upcoming stages only from existing records", async () => {
    const page = await readFile(pageUrl, "utf8");
    assert.match(page, /normalizeStatus\(currentApplication\?\.status\)/);
    assert.match(page, /normalizeStatus\(currentAppointment\?\.status/);
    assert.match(page, /normalizeStatus\(currentAdoption\?\.status/);
    assert.match(page, /currentApplication\?\.createdAt \|\| currentApplication\?\.submittedAt/);
    assert.match(page, /currentApplication\?\.visitCompletedAt \|\| currentAppointment\?\.completedAt/);
    assert.match(page, /currentAdoption\?\.approvalDate/);
    assert.match(page, /currentAdoption\?\.handoverScheduledAt \|\| currentAdoption\?\.handoverDate/);
    assert.match(page, /currentAdoption\?\.completedAt/);
    assert.match(page, /state = index < currentStage \? "completed" : index === currentStage \? "current" : "upcoming"/);
    assert.match(page, /aria-current/);
    assert.doesNotMatch(page, /(?:addDoc|setDoc|updateDoc|transaction\.)\([^\n]*applicationProgress/i);
});

test("terminal applications show unreached later stages without inventing workflow statuses", async () => {
    const page = await readFile(pageUrl, "utf8");
    assert.match(page, /\["rejected", "withdrawn", "cancelled"\]\.includes\(applicationStatus\)/);
    assert.match(page, /state = "not_reached"/);
    assert.match(page, /status\.textContent = state === "not_reached"[\s\S]*"Not reached"/);
    assert.doesNotMatch(page, /status:\s*"(?:archived|finalized|handover_pending|adoption_completed)"/);
});
