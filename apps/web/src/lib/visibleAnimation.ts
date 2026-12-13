import { observeSurfaceVisibility } from "./vibebossSurfaceVisibility";

export function observeVisibleAnimation(element: HTMLElement | SVGElement | null) {
  if (element === null) return;
  const setRunning = (running: boolean) => {
    element.style.setProperty("--visible-animation-state", running ? "running" : "paused");
    element.style.setProperty("--visible-animation-will-change", running ? "transform" : "auto");
  };
  setRunning(false);
  const unsubscribe = observeSurfaceVisibility(element, setRunning, true);
  return () => {
    unsubscribe();
    setRunning(false);
  };
}
