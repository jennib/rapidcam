import { t } from "../i18n";
import { desktopAppLink, shouldOfferDesktopApp } from "../io/desktopDownload";
import { registerModal } from "./modal";

export function showAboutDialog(): void {
  const backdrop = document.createElement("div");
  backdrop.className = "welcome-backdrop";
  backdrop.style.zIndex = "9999";
  let unregister: () => void = () => {};
  const close = () => {
    unregister();
    backdrop.remove();
  };

  const container = document.createElement("div");
  container.className = "about-dialog";

  const closeBtn = document.createElement("button");
  closeBtn.className = "about-close";
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", () => close());

  const logo = document.createElement("img");
  logo.src = "/rapidcam-logo.svg";
  logo.alt = "RapidCAM";
  logo.className = "welcome-logo";

  const desc = document.createElement("p");
  desc.className = "about-desc";
  desc.textContent = t("about.desc");

  const version = document.createElement("p");
  version.className = "about-version";
  // The copyright line is not translated: the holder is pinned here by
  // test/positioningClaims.test.ts, like LICENSE, README and the installer.
  version.textContent = `${t("about.version", { version: __APP_VERSION__ })}  ·  © 2026 Tutti Studios`;

  const bmc = document.createElement("a");
  bmc.href = "https://www.buymeacoffee.com/jennibm";
  bmc.target = "_blank";
  bmc.rel = "noopener noreferrer";
  bmc.className = "bmc-button";
  bmc.innerHTML = `<img src="https://cdn.buymeacoffee.com/buttons/bmc-new-btn-logo.svg" alt="☕"> `;
  bmc.append(t("about.coffee"));

  container.appendChild(closeBtn);
  container.appendChild(logo);
  container.appendChild(desc);
  container.appendChild(version);
  if (shouldOfferDesktopApp()) {
    const desktop = document.createElement("p");
    desktop.className = "about-desktop";
    desktop.append(
      t("about.desktopBefore"),
      desktopAppLink(t("about.desktopLink")),
      t("about.desktopAfter"),
    );
    container.appendChild(desktop);
  }
  container.appendChild(bmc);
  backdrop.appendChild(container);

  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  unregister = registerModal(backdrop, close);
  document.body.appendChild(backdrop);
}
