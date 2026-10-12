/**
 * Make a click-only card reachable from the keyboard: role=button plus
 * Enter/Space activation, so a keyboard user can start or open a project from
 * the welcome screen. The cards stay <div>s because a <button> cannot hold the
 * block-level icon/details markup.
 */
export function makeFocusable(card: HTMLElement): void {
  card.setAttribute("role", "button");
  card.tabIndex = 0;
  card.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      card.click();
    }
  });
}
