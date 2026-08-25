import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
    createDetailItem,
    createLabeledValue,
    escapeHtml
} from "../admin/safe-dom.mjs";

class FakeElement {
    constructor(tagName) {
        this.tagName = tagName.toUpperCase();
        this.className = "";
        this.children = [];
        this._textContent = "";
    }

    set textContent(value) {
        this._textContent = String(value);
        this.children = [];
    }

    get textContent() {
        return this._textContent;
    }

    append(...children) {
        this.children.push(...children);
    }
}

const fakeDocument = {
    createElement(tagName) {
        return new FakeElement(tagName);
    }
};

const payloads = [
    '<img src=x onerror="alert(1)">',
    '<svg onload="alert(1)"></svg>',
    '<script>alert("XSS")</script>',
    '\"><img src=x onerror=alert(1)>'
];

function descendantTags(element) {
    return [element.tagName, ...element.children.flatMap(descendantTags)];
}

function assertModuleScriptParses(html) {
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match, "expected an inline module script");
    const withoutImports = match[1].replace(
        /\s*import\s+(?:\{[\s\S]*?\}|[^;]+?)\s+from\s+"[^"]+";\s*/g,
        "\n"
    );
    assert.doesNotThrow(() => new Function(withoutImports));
}

test("application detail values remain literal text", () => {
    for (const payload of payloads) {
        const item = createDetailItem(fakeDocument, "Adoption Reason", payload);

        assert.equal(item.children[1].textContent, payload);
        assert.deepEqual(descendantTags(item), ["DIV", "P", "P"]);
    }
});

test("schedule preview values remain literal text", () => {
    for (const payload of payloads) {
        const item = createLabeledValue(fakeDocument, "Availability Notes", payload, {
            valueClass: "whitespace-pre-wrap"
        });

        assert.equal(item.children[1].textContent, payload);
        assert.deepEqual(descendantTags(item), ["DIV", "P", "P"]);
    }
});

test("HTML email fragments encode untrusted text", () => {
    for (const payload of payloads) {
        const encoded = escapeHtml(payload);
        assert.doesNotMatch(encoded, /<|>/);
        assert.notEqual(encoded, payload);
    }
});

test("known admin stored-XSS sinks do not regress", async () => {
    const applicationDetails = await readFile(
        new URL("../admin/application-details.html", import.meta.url),
        "utf8"
    );
    const scheduleVisit = await readFile(
        new URL("../admin/schedule-visit.html", import.meta.url),
        "utf8"
    );
    const dashboard = await readFile(
        new URL("../admin/dashboard.html", import.meta.url),
        "utf8"
    );
    const addPet = await readFile(
        new URL("../admin/add-pet.html", import.meta.url),
        "utf8"
    );
    const petDetails = await readFile(
        new URL("../admin/pet-details.html", import.meta.url),
        "utf8"
    );

    assertModuleScriptParses(applicationDetails);
    assertModuleScriptParses(scheduleVisit);
    assertModuleScriptParses(dashboard);
    assertModuleScriptParses(addPet);
    assertModuleScriptParses(petDetails);

    assert.match(applicationDetails, /from "\.\/safe-dom\.mjs"/);
    assert.doesNotMatch(applicationDetails, /(?:applicant|home|care|pet)Details\.innerHTML/);
    assert.doesNotMatch(applicationDetails, /statusBadge\.innerHTML/);

    assert.match(scheduleVisit, /from "\.\/safe-dom\.mjs"/);
    assert.doesNotMatch(scheduleVisit, /applicationSelect\.innerHTML/);
    assert.doesNotMatch(scheduleVisit, /applicationPreview\.innerHTML/);
    assert.match(scheduleVisit, /applicationPreview\.replaceChildren/);

    assert.match(dashboard, /safeHttpUrl\(pet\.imageUrl\)/);
    assert.doesNotMatch(dashboard, /\$\{getPetName\(app\)\} •/);
    assert.doesNotMatch(dashboard, /\$\{pet\.breed \|\| pet\.type \|\| "Pet"\} •/);
});

test("withdrawal reasons are encoded in adopter application history", async () => {
    const applications = await readFile(
        new URL("../user/application.html", import.meta.url),
        "utf8"
    );
    assertModuleScriptParses(applications);
    assert.match(applications, /escapeHtml\(app\.withdrawalReason\)/);
    assert.doesNotMatch(applications, /\$\{app\.withdrawalReason\}/);
});

test("withdrawal status views retain valid module scripts", async () => {
    for (const path of [
        "../user/dashboard.html",
        "../user/messages.html",
        "../user/adoption-history.html"
    ]) {
        assertModuleScriptParses(await readFile(new URL(path, import.meta.url), "utf8"));
    }
});

test("message UIs use validated sender roles and encode stored message content", async () => {
    const [userMessages, adminMessages] = await Promise.all([
        readFile(new URL("../user/messages.html", import.meta.url), "utf8"),
        readFile(new URL("../admin/messages.html", import.meta.url), "utf8")
    ]);

    assertModuleScriptParses(userMessages);
    assertModuleScriptParses(adminMessages);

    assert.match(userMessages, /const role = item\.senderRole \|\| item\.role/);
    assert.match(adminMessages, /const role = item\.senderRole \|\| item\.role/);
    assert.match(userMessages, /escapeHtml\(item\.text\)/);
    assert.match(adminMessages, /escapeHtml\(entry\.text\)/);
    assert.doesNotMatch(userMessages, /\$\{item\.text\}/);
    assert.doesNotMatch(adminMessages, /\$\{entry\.text\}/);
    assert.match(userMessages, /id="message"[^>]*maxlength="2000"/);
    assert.match(adminMessages, /id="replyInput"[^>]*maxlength="2000"/);
});

test("legacy message fields retain safe display-only fallbacks", async () => {
    const [userMessages, adminMessages] = await Promise.all([
        readFile(new URL("../user/messages.html", import.meta.url), "utf8"),
        readFile(new URL("../admin/messages.html", import.meta.url), "utf8")
    ]);

    assert.match(userMessages, /item\.senderRole \|\| item\.role/);
    assert.match(userMessages, /if \(item\.reply\)/);
    assert.match(adminMessages, /item\.senderRole \|\| item\.role/);
    assert.match(adminMessages, /if \(item\.reply\)/);
});

test("rejection reasons are encoded in adopter views and admin email HTML", async () => {
    const [applications, dashboard, history, adminDetails, adminDashboard] = await Promise.all([
        readFile(new URL("../user/application.html", import.meta.url), "utf8"),
        readFile(new URL("../user/dashboard.html", import.meta.url), "utf8"),
        readFile(new URL("../user/adoption-history.html", import.meta.url), "utf8"),
        readFile(new URL("../admin/application-details.html", import.meta.url), "utf8"),
        readFile(new URL("../admin/dashboard.html", import.meta.url), "utf8")
    ]);

    for (const html of [applications, dashboard, history, adminDetails, adminDashboard]) {
        assertModuleScriptParses(html);
    }
    assert.match(applications, /escapeHtml\(app\.rejectionReason \|\| "Not recorded"\)/);
    assert.match(dashboard, /escapeHtml\(step\.text\)/);
    assert.match(history, /escapeHtml\(item\.rejectionReason \|\| "Not recorded"\)/);
    assert.match(adminDetails, /createDetailItem\(document, "Rejection Reason", appRecord\.rejectionReason, "Not recorded"\)/);
    assert.match(adminDetails, /<strong>Reason:<\/strong>\s*\$\{escapeHtml\(rejectionReason\)\}/);
    assert.match(adminDashboard, /<strong>Reason:<\/strong>\s*\$\{escapeHtml\(rejectionReason\)\}/);
});

test("legacy rejected applications have safe missing-audit fallbacks", async () => {
    const [applications, dashboard, history, adminDetails] = await Promise.all([
        readFile(new URL("../user/application.html", import.meta.url), "utf8"),
        readFile(new URL("../user/dashboard.html", import.meta.url), "utf8"),
        readFile(new URL("../user/adoption-history.html", import.meta.url), "utf8"),
        readFile(new URL("../admin/application-details.html", import.meta.url), "utf8")
    ]);
    assert.match(applications, /app\.rejectionReason \|\| "Not recorded"/);
    assert.match(dashboard, /Not recorded for this historical rejection/);
    assert.match(history, /item\.rejectionReason \|\| "Not recorded"/);
    assert.match(adminDetails, /appRecord\.rejectedAt \? formatLifecycleDate\(appRecord\.rejectedAt\) : "Not recorded"/);
    assert.match(adminDetails, /appRecord\.rejectedBy \? "Shelter staff" : "Not recorded"/);
    assert.doesNotMatch(adminDetails, /createDetailItem\(document, "Rejected By", appRecord\.rejectedBy, "Not recorded"\)/);
});

test("application availability pages retain valid module scripts", async () => {
    for (const path of [
        "../user/apply.html",
        "../user/saved-pets.html",
        "../user/pet-details.html"
    ]) {
        assertModuleScriptParses(await readFile(new URL(path, import.meta.url), "utf8"));
    }
});
