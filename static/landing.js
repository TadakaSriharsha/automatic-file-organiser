(() => {
  const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");

  if (motionPreference.matches || !finePointer.matches) return;

  const applyTilt = (element, event, maximumAngle) => {
    const bounds = element.getBoundingClientRect();
    const horizontal = (event.clientX - bounds.left) / bounds.width;
    const vertical = (event.clientY - bounds.top) / bounds.height;

    element.style.setProperty("--tilt-x", `${(0.5 - vertical) * maximumAngle}deg`);
    element.style.setProperty("--tilt-y", `${(horizontal - 0.5) * maximumAngle}deg`);
    element.style.setProperty("--pointer-x", `${horizontal * 100}%`);
    element.style.setProperty("--pointer-y", `${vertical * 100}%`);
  };

  const resetTilt = (element) => {
    element.style.removeProperty("--tilt-x");
    element.style.removeProperty("--tilt-y");
    element.style.removeProperty("--pointer-x");
    element.style.removeProperty("--pointer-y");
  };

  const hero = document.querySelector(".hero-visual");
  const preview = document.querySelector(".workspace-preview");
  const scene = document.querySelector(".orbital-stage");

  if (hero && preview) {
    hero.addEventListener("pointermove", (event) => {
      const bounds = hero.getBoundingClientRect();
      const horizontal = (event.clientX - bounds.left) / bounds.width;
      const vertical = (event.clientY - bounds.top) / bounds.height;

      preview.style.setProperty("--workspace-tilt-x", `${(0.5 - vertical) * 4}deg`);
      preview.style.setProperty("--workspace-tilt-y", `${(horizontal - 0.5) * 5}deg`);
      preview.style.setProperty("--pointer-x", `${horizontal * 100}%`);
      preview.style.setProperty("--pointer-y", `${vertical * 100}%`);
      scene?.style.setProperty("--scene-x", `${(horizontal - 0.5) * 34}px`);
      scene?.style.setProperty("--scene-y", `${(vertical - 0.5) * 28}px`);
      scene?.style.setProperty("--scene-tilt-x", `${(0.5 - vertical) * 2.8}deg`);
      scene?.style.setProperty("--scene-tilt-y", `${(horizontal - 0.5) * 3.2}deg`);
    });

    hero.addEventListener("pointerleave", () => {
      preview.style.removeProperty("--workspace-tilt-x");
      preview.style.removeProperty("--workspace-tilt-y");
      preview.style.removeProperty("--pointer-x");
      preview.style.removeProperty("--pointer-y");
      scene?.style.removeProperty("--scene-x");
      scene?.style.removeProperty("--scene-y");
      scene?.style.removeProperty("--scene-tilt-x");
      scene?.style.removeProperty("--scene-tilt-y");
    });
  }

  document.querySelectorAll(".feature-card").forEach((card) => {
    card.addEventListener("pointermove", (event) => applyTilt(card, event, 7));
    card.addEventListener("pointerleave", () => resetTilt(card));
  });
})();
