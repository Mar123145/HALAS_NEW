export function displayText(value, fallback = "") {
    return value === undefined || value === null || value === ""
        ? String(fallback)
        : String(value);
}

export function createTextElement(documentRef, tagName, className, value, fallback = "") {
    const element = documentRef.createElement(tagName);
    if (className) element.className = className;
    element.textContent = displayText(value, fallback);
    return element;
}

export function createDetailItem(documentRef, label, value, fallback = "Not set") {
    const wrapper = documentRef.createElement("div");
    wrapper.className = "rounded-lg bg-gray-50 border border-gray-100 p-4";
    wrapper.append(
        createTextElement(
            documentRef,
            "p",
            "text-xs uppercase text-gray-400 font-semibold mb-1",
            label
        ),
        createTextElement(
            documentRef,
            "p",
            "font-medium text-gray-900 whitespace-pre-wrap",
            value,
            fallback
        )
    );
    return wrapper;
}

export function createLabeledValue(documentRef, label, value, options = {}) {
    const wrapper = documentRef.createElement("div");
    if (options.wrapperClass) wrapper.className = options.wrapperClass;
    wrapper.append(
        createTextElement(
            documentRef,
            "p",
            options.labelClass || "text-xs uppercase text-gray-400 font-semibold",
            label
        ),
        createTextElement(
            documentRef,
            "p",
            options.valueClass || "font-semibold text-gray-900",
            value,
            options.fallback || "Not set"
        )
    );
    return wrapper;
}

export function escapeHtml(value) {
    return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}
