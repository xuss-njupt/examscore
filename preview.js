const roleButtons = document.querySelectorAll("[data-mode]");
const rolePanels = document.querySelectorAll("[data-role-panel]");
const teacherTabs = document.querySelectorAll("[data-tab]");
const teacherPanels = document.querySelectorAll("[data-teacher-panel]");
const classFilter = document.querySelector("#class-filter");
const results = document.querySelectorAll("[data-course]");

for (const button of roleButtons) {
  button.addEventListener("click", () => {
    for (const tab of roleButtons) tab.setAttribute("aria-pressed", String(tab === button));
    for (const panel of rolePanels) panel.hidden = panel.id !== button.dataset.mode;
  });
}

for (const button of teacherTabs) {
  button.addEventListener("click", () => {
    for (const tab of teacherTabs) tab.toggleAttribute("aria-current", tab === button);
    button.setAttribute("aria-current", "true");
    for (const panel of teacherPanels) panel.hidden = panel.id !== button.dataset.tab;
  });
}

classFilter.addEventListener("change", () => {
  for (const result of results) {
    result.hidden = classFilter.value !== "" && result.dataset.course !== classFilter.value;
  }
});
