// Visit Date is the venue's local start date, including for overnight visits.
export const activityYear = record => record.date.slice(0, 4);

export function createActivityYears(render) {
  const panel = document.getElementById("visit-history-section");
  const bar = document.getElementById("activity-years");
  const [newer, strip, older] = bar.children;
  const fine = matchMedia("(pointer: fine), (hover: hover)");
  let selected;
  let entered = false;
  let years = [];

  function edges() {
    newer.style.visibility = strip.scrollLeft > 1 ? "visible" : "hidden";
    older.style.visibility = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1 ? "visible" : "hidden";
  }

  function layout() {
    const last = strip.lastElementChild;
    if (!bar.clientWidth || !last) return;
    bar.classList.toggle("with-arrows", fine.matches && last.offsetLeft + last.offsetWidth > bar.clientWidth);
    const active = strip.querySelector('[aria-pressed="true"]');
    if (active) {
      const right = active.offsetLeft + active.offsetWidth;
      if (active.offsetLeft < strip.scrollLeft) strip.scrollLeft = active.offsetLeft;
      else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
    }
    edges();
  }

  function choose(year) {
    selected = year;
    for (const button of strip.children) {
      button.setAttribute("aria-pressed", String(button.value === year));
    }
    layout();
  }

  function update(records) {
    const next = [...new Set(records.map(activityYear))].sort((a,b) => b - a);
    if (next.join() !== years.join()) {
      years = next;
      bar.hidden = !years.length;
      strip.replaceChildren(...years.map(year => {
        const button = document.createElement("button");
        button.type = "button";
        button.value = button.textContent = year;
        return button;
      }));
    }
    const fallback = !years.includes(selected);
    const visible = panel.classList.contains("active-page");
    if (fallback && selected && visible) window.scrollTo(0, 0);
    choose(!entered || fallback ? years[0] : selected);
    if (visible && years.length) entered = true;
  }

  panel.addEventListener("activities-show", () => {
    if (years.length) entered = true;
    layout();
  });
  strip.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button || button.value === selected) return;
    choose(button.value);
    render();
    window.scrollTo(0, 0);
  });
  for (const [button, direction] of [[newer, -1], [older, 1]]) {
    button.addEventListener("click", () => strip.scrollBy({
      left: direction * Math.max(60, strip.clientWidth - 76),
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"
    }));
  }
  strip.addEventListener("scroll", edges, { passive: true });
  fine.addEventListener("change", layout);
  new ResizeObserver(layout).observe(bar);
  return { update, get selected() { return selected; } };
}
