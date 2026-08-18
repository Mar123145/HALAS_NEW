import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const pageUrl = new URL("../admin/messages.html", import.meta.url);

async function loadMessagesPage() {
    return readFile(pageUrl, "utf8");
}

function assertModuleScriptParses(html) {
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match, "expected the inline messaging module");
    const withoutImports = match[1].replace(
        /\s*import\s+(?:\{[\s\S]*?\}|[^;]+?)\s+from\s+"[^"]+";\s*/g,
        "\n"
    );
    assert.doesNotThrow(() => new Function(withoutImports));
}

test("admin messages uses the established admin navigation and dashboard content shell", async () => {
    const html = await loadMessagesPage();

    assert.match(html, /<nav class="sticky top-0 z-50 border-b border-gray-200 bg-white\/95 backdrop-blur">/);
    assert.match(html, /max-w-7xl mx-auto px-4 sm:px-6 lg:px-8/);
    assert.match(html, /href="dashboard.html"[^>]*>Dashboard<\/a>/);
    assert.match(html, /href="add-pet.html"[^>]*>Add Animal<\/a>/);
    assert.match(html, /href="schedule-visit.html"[^>]*>Propose Home Visit<\/a>/);
    assert.match(html, /href="messages.html" aria-current="page"/);
    assert.match(html, /bg-white border border-gray-200 rounded-xl shadow-sm/);
    assert.doesNotMatch(html, /lg:grid-cols-\[260px_minmax\(0,1fr\)\]/);
});

test("conversation management is presented as one compact responsive workflow panel", async () => {
    const html = await loadMessagesPage();

    assert.match(html, /grid lg:grid-cols-\[320px_minmax\(0,1fr\)\]/);
    assert.match(html, /id="inboxList"/);
    assert.match(html, /id="conversationPanel"/);
    assert.match(html, /id="conversationMessages"/);
    assert.match(html, /id="replyForm"/);
    assert.match(html, /id="replyInput"[^>]*maxlength="2000"/);
    assert.match(html, /id="needsReplyCount"/);
    assert.match(html, /group\.needsReply = latest\.role !== "admin"/);
    assert.match(html, /Awaiting reply/);
    assert.match(html, /sm:max-w-\[72%\]/);
    assert.match(html, /<script src="\.\.\/mobile-nav\.js"><\/script>/);
    assertModuleScriptParses(html);
});

test("secure message writes, notifications, legacy replies, and safe rendering remain intact", async () => {
    const html = await loadMessagesPage();
    const messageWrite = html.indexOf('await addDoc(collection(db, "messages"), messageRecord)');
    const notificationWrite = html.indexOf('await addDoc(collection(db, "notifications"), {');

    assert.ok(messageWrite >= 0);
    assert.ok(notificationWrite > messageWrite);
    assert.match(html, /senderRole: "admin"/);
    assert.match(html, /senderId: currentAdmin\.uid/);
    assert.match(html, /createdAt: serverTimestamp\(\)/);
    assert.match(html, /if \(item\.reply\)/);
    assert.match(html, /item\.senderRole \|\| item\.role/);
    assert.match(html, /escapeHtml\(entry\.text\)/);
    assert.doesNotMatch(html, /\$\{entry\.text\}/);
});
