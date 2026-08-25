(function () {
  function initializePublicMobileNavigation() {
    const nav = document.querySelector("nav");
    if (!nav || nav.dataset.mobileNavReady === "true") return;

    const desktopMenu = nav.querySelector(".hidden.md\\:flex");
    const shell = desktopMenu?.parentElement;
    if (!desktopMenu || !shell) return;

    nav.dataset.mobileNavReady = "true";

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "md:hidden inline-flex items-center justify-center p-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 transition-colors";
    toggle.setAttribute("aria-label", "Open navigation menu");
    toggle.setAttribute("aria-expanded", "false");
    toggle.innerHTML = '<i data-lucide="menu" class="w-6 h-6"></i>';

    const mobileMenu = document.createElement("div");
    mobileMenu.className = "hidden md:hidden border-b border-gray-200 bg-white shadow-lg px-4 py-4 space-y-2";

    Array.from(desktopMenu.children).forEach(function (item) {
      const clone = item.cloneNode(true);
      clone.removeAttribute("id");
      clone.className = "flex items-center justify-center w-full px-4 py-3 rounded-xl border border-gray-200 text-gray-800 font-medium hover:bg-gray-50";
      if (clone.tagName === "BUTTON") {
        clone.addEventListener("click", function () { item.click(); });
      }
      mobileMenu.appendChild(clone);
    });

    shell.appendChild(toggle);
    nav.insertAdjacentElement("afterend", mobileMenu);

    toggle.addEventListener("click", function () {
      const isHidden = mobileMenu.classList.toggle("hidden");
      toggle.setAttribute("aria-expanded", String(!isHidden));
      toggle.setAttribute("aria-label", isHidden ? "Open navigation menu" : "Close navigation menu");
      toggle.innerHTML = isHidden
        ? '<i data-lucide="menu" class="w-6 h-6"></i>'
        : '<i data-lucide="x" class="w-6 h-6"></i>';
      if (window.lucide) window.lucide.createIcons();
    });

    if (window.lucide) window.lucide.createIcons();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializePublicMobileNavigation);
  } else {
    initializePublicMobileNavigation();
  }
})();
