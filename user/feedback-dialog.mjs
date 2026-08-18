let dialogElements = null;

function ensureDialog() {
    if (dialogElements) return dialogElements;

    const overlay = document.createElement("div");
    overlay.className = "hidden fixed inset-0 bg-black/40 z-[160] flex items-center justify-center px-4";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");

    const panel = document.createElement("div");
    panel.className = "bg-white rounded-xl shadow-xl max-w-md w-full p-6";

    const icon = document.createElement("div");
    icon.className = "w-14 h-14 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto mb-4";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "!";

    const title = document.createElement("h2");
    title.className = "text-2xl font-bold text-gray-900 text-center mb-2";

    const text = document.createElement("p");
    text.className = "text-gray-600 text-center whitespace-pre-wrap mb-6";

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "w-full px-5 py-3 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-xl";
    closeButton.textContent = "Close";

    const close = () => overlay.classList.add("hidden");
    closeButton.addEventListener("click", close);
    overlay.addEventListener("click", (event) => {
        if (event.target === overlay) close();
    });

    panel.append(icon, title, text, closeButton);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    dialogElements = { overlay, icon, title, text, closeButton };
    return dialogElements;
}

export function showFeedbackMessage(message, { title = "Unable to Complete", tone = "red" } = {}) {
    const dialog = ensureDialog();
    const warning = tone === "amber";
    const success = tone === "green";
    dialog.title.textContent = title;
    dialog.text.textContent = String(message || "Please try again.");
    dialog.icon.textContent = success ? "✓" : "!";
    dialog.icon.className = `w-14 h-14 rounded-full ${success ? "bg-green-50 text-green-700" : warning ? "bg-amber-50 text-amber-700" : "bg-red-50 text-red-600"} flex items-center justify-center mx-auto mb-4`;
    dialog.overlay.classList.remove("hidden");
    dialog.closeButton.focus();
}
