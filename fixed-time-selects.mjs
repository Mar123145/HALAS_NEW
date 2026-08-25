const TIME_VALUE_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function timeValueToMinutes(value) {
    if (!TIME_VALUE_PATTERN.test(String(value || ""))) return null;
    const [hours, minutes] = value.split(":").map(Number);
    return (hours * 60) + minutes;
}

function minutesToTimeValue(totalMinutes) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function fixedTimeValues({ start = "06:00", end = "21:00", stepMinutes = 30 } = {}) {
    const startMinutes = timeValueToMinutes(start);
    const endMinutes = timeValueToMinutes(end);
    if (startMinutes === null || endMinutes === null || startMinutes > endMinutes
        || !Number.isInteger(stepMinutes) || stepMinutes <= 0) return [];

    const values = [];
    for (let value = startMinutes; value <= endMinutes; value += stepMinutes) {
        values.push(minutesToTimeValue(value));
    }
    return values;
}

export function formatFixedTime(value) {
    const minutes = timeValueToMinutes(value);
    if (minutes === null) return String(value || "");
    const hours = Math.floor(minutes / 60);
    const suffix = hours >= 12 ? "PM" : "AM";
    const displayHour = hours % 12 || 12;
    return `${displayHour}:${String(minutes % 60).padStart(2, "0")} ${suffix}`;
}

export function populateFixedTimeSelect(select, settings = {}) {
    if (!select) return [];
    const values = fixedTimeValues({
        start: settings.start || select.dataset.timeStart || "06:00",
        end: settings.end || select.dataset.timeEnd || "21:00",
        stepMinutes: Number(settings.stepMinutes || select.dataset.timeStep || 30)
    });
    const previousValue = select.value;
    const placeholder = settings.placeholder || select.dataset.timePlaceholder || "Select a time";
    const placeholderOption = document.createElement("option");
    placeholderOption.value = "";
    placeholderOption.textContent = placeholder;

    const options = values.map((value) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = formatFixedTime(value);
        return option;
    });
    select.replaceChildren(placeholderOption, ...options);
    if (values.includes(previousValue)) select.value = previousValue;
    return values;
}

export function initializeFixedTimeSelects(root = document) {
    return [...root.querySelectorAll("select[data-fixed-time]")]
        .map((select) => populateFixedTimeSelect(select));
}
