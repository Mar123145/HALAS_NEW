export const PROFILE_COMPLETION_FIELDS = Object.freeze([
    { key: "lastName", label: "Last Name", inputId: "lastName", section: "personal" },
    { key: "firstName", label: "First Name", inputId: "firstName", section: "personal" },
    { key: "email", label: "Email Address", inputId: "email", section: "personal" },
    { key: "contactNumber", label: "Contact Number", inputId: "contactNumber", section: "personal" },
    { key: "address", label: "Complete Address", inputId: "completeAddress", section: "address" },
    { key: "city", label: "City / Municipality", inputId: "city", section: "address" },
    { key: "province", label: "Province", inputId: "province", section: "address" },
    { key: "zipCode", label: "ZIP Code", inputId: "zipCode", section: "address" },
    { key: "homeType", label: "Home Type", inputId: "homeType", section: "household" },
    { key: "ownership", label: "Home Ownership", inputId: "ownership", section: "household" },
    { key: "currentPets", label: "Current Pets", inputId: "currentPets", section: "household" },
    { key: "children", label: "Children at Home", inputId: "children", section: "household" },
    { key: "householdNotes", label: "Additional Household Notes", inputId: "householdNotes", section: "household" },
    { key: "preferredPet", label: "Preferred Pet", inputId: "petType", section: "preferences" },
    { key: "preferredAge", label: "Preferred Age", inputId: "petAge", section: "preferences" },
    { key: "preferredSize", label: "Preferred Size", inputId: "petSize", section: "preferences" },
    { key: "adoptionReason", label: "Reason for Adoption", inputId: "adoptionReason", section: "preferences" }
]);

export function profileFieldHasValue(data, field) {
    const value = data?.[field.key];
    return value !== undefined && value !== null && String(value).trim() !== "";
}

export function missingProfileFields(data) {
    return PROFILE_COMPLETION_FIELDS.filter((field) => !profileFieldHasValue(data, field));
}

export function calculateProfileCompletion(data) {
    const completed = PROFILE_COMPLETION_FIELDS.length - missingProfileFields(data).length;
    return Math.round((completed / PROFILE_COMPLETION_FIELDS.length) * 100);
}
