function star() {
  const mark = document.createElement("span");
  mark.className = "required-indicator";
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = "*";
  return mark;
}

export function markRequired(caption) {
  // Keep the star with the final word or unit when a caption wraps.
  caption.append("\u00a0", star());
}

export function requiredNotice() {
  const notice = document.createElement("p");
  notice.className = "required-notice";
  notice.append(star(), " Required fields");
  return notice;
}
