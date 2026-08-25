import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const pageUrl = new URL("../user/application.html", import.meta.url);

function assertModuleScriptParses(html) {
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match, "expected an inline module script");
    const withoutImports = match[1].replace(
        /\s*import\s+(?:\{[\s\S]*?\}|[^;]+?)\s+from\s+"[^"]+";\s*/g,
        "\n"
    );
    assert.doesNotThrow(() => new Function(withoutImports));
}

test("adopter application cards show a compact existing-workflow progress timeline", async () => {
    const page = await readFile(pageUrl, "utf8");
    assert.match(page, /function applicationProgressHtml\(app\)/);
    assert.match(page, /aria-label="Application progress"/);
    assert.match(page, /grid grid-cols-3 gap-2 sm:grid-cols-6/);
    assert.match(page, /\["Submitted", "Review", "Home Visit", "Decision", "Handover", "Complete"\]/);
    assert.match(page, /state === "completed"/);
    assert.match(page, /state === "current"/);
    assert.match(page, /state === "not_reached"/);
    assert.match(page, /function adopterApplicationActionContext\(app\)/);
    assert.match(page, /function applicationContextGuidanceHtml\(actionContext\)/);
    assert.match(page, /actionContext\.requiresAction \? "Action Required" : "Next Step"/);
    assertModuleScriptParses(page);
});

test("timeline combines owned application, appointment, and adoption handover state without writes", async () => {
    const page = await readFile(pageUrl, "utf8");
    const progressRenderer = page.match(/function applicationProgressHtml\(app\)[\s\S]*?(?=\n\s*function applicationGuidanceHtml)/)?.[0] || "";
    assert.match(page, /collection\(db, "applications"\)[\s\S]*where\("userId", "==", user\.uid\)/);
    assert.match(page, /collection\(db, "adoptions"\)[\s\S]*where\("adopterId", "==", user\.uid\)/);
    assert.match(page, /adoptionsByApplication\.get\(docSnap\.id\) \|\| null/);
    assert.match(page, /application\.activeHomeVisitStatus = application\.activeHomeVisit\?\.status/);
    assert.match(page, /const handoverStatus = normalizeStatus\(adoption\?\.handoverStatus/);
    assert.ok(progressRenderer);
    assert.doesNotMatch(progressRenderer, /(?:addDoc|setDoc|updateDoc|runTransaction)\(/);
});

test("an unreadable legacy appointment does not hide the adopter's applications", async () => {
    const page = await readFile(pageUrl, "utf8");
    const loader = page.match(/async function loadApplications\(user\)[\s\S]*?(?=\n\s*logoutBtn\.addEventListener)/)?.[0] || "";

    assert.ok(loader);
    assert.match(loader, /try\s*\{[\s\S]*?getDoc\(doc\(db, "appointments", appointmentId\)\)[\s\S]*?\}\s*catch \(error\)\s*\{/);
    assert.match(loader, /application\.activeHomeVisit = null/);
    assert.match(loader, /application\.activeHomeVisitStatus = ""/);
    assert.match(loader, /renderApplications\(\)/);
});

test("next-action copy covers adopter actions and wait states already supported by the UI", async () => {
    const page = await readFile(pageUrl, "utf8");
    for (const copy of [
        "Submit your current Home Visit availability below.",
        "Confirm the proposed Home Visit schedule or request another time.",
        "Attend the Home Evaluation at the confirmed date and time.",
        "Wait for HALAS to make the final application decision.",
        "Confirm the proposed handover or request another schedule on your dashboard.",
        "Attend the confirmed adoption handover.",
        "No further action is required. Your adoption is complete."
    ]) {
        assert.match(page, new RegExp(copy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
});
