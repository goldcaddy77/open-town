// The handlebars, front wheel and brass bell drawn over the picture, and the Brake button. The shapes are
// Open Cambridge's (rig-svg.ts); the pose is their `rigPose` and the tread their `treadPath`. The wrapper and
// the style are ours: their page lays the rig out with its own style sheet, which is not in this town's.
import { rigPose, ringBell, treadPath } from "../../../viewer/bike.mjs";
import type { BikeState } from "./ride";
import { RIG_SVG } from "./rig-svg";

// Their rig's layout (walk.html), less what this page owns. The bell steps in on a phone, as theirs does on a narrow screen.
const STYLE = `
.bike-rig{position:fixed;left:50%;bottom:0;width:min(840px,94vw);transform:translate3d(-50%,0,0);transform-origin:50% 100%;pointer-events:none;z-index:1;will-change:transform}
.bike-rig svg{display:block;width:100%;height:auto;overflow:visible;filter:drop-shadow(0 3px 6px #0a232830)}
.bike-rig #bikeBell{pointer-events:auto;cursor:pointer;outline:none}
.bike-rig #bikeBell:hover .bellDome{fill:#fae0a5}
.bike-rig #bikeBell:focus-visible .bellDome{stroke:#176e7b;stroke-width:3}
.bike-rig #bikeBellStriker{transform-box:fill-box;transform-origin:90% 40%}
.bike-rig #bikeBell.ringing #bikeBellStriker{animation:bikeStriker .36s ease-out}
.bike-rig #bikeBellWaves{opacity:0;transform-box:fill-box;transform-origin:50% 100%}
.bike-rig #bikeBell.ringing #bikeBellWaves{animation:bikeChime .46s ease-out}
@keyframes bikeStriker{0%,100%{transform:rotate(0)}25%{transform:rotate(-22deg)}52%{transform:rotate(4deg)}76%{transform:rotate(-16deg)}}
@keyframes bikeChime{0%{opacity:0;transform:scale(.84) translateY(3px)}24%{opacity:.95;transform:scale(1) translateY(0)}100%{opacity:0;transform:scale(1.16) translateY(-5px)}}
@media(max-width:500px){.bike-rig{width:135vw;bottom:32px}.bike-rig #bikeBell{transform:translateX(-118px)}}
@media(max-height:530px){.bike-rig{width:min(520px,70vw);bottom:22px}}
/* Held sideways the Get off button sits where the front wheel is: paint it above the rig so its label reads. */
@media(max-height:480px) and (min-width:480px){#action{z-index:2}}
.bike-brake{position:fixed;right:22px;bottom:calc(env(safe-area-inset-bottom,0px) + 160px);width:64px;height:64px;padding:0;border:0;border-radius:50%;font:inherit;font-weight:600;color:inherit;background:color-mix(in srgb,var(--card,#fff) 55%,transparent);outline:2px solid color-mix(in srgb,var(--card,#fff) 70%,transparent);touch-action:none;user-select:none;-webkit-user-select:none;cursor:pointer;z-index:2}
.bike-brake.held{background:color-mix(in srgb,var(--card,#fff) 92%,transparent)}
@media(max-height:480px) and (min-width:480px){.bike-brake{bottom:calc(env(safe-area-inset-bottom,0px) + 26px);right:150px}}
`;

export interface Rig {
  /** Draws the pose of the bike now. */
  pose(bike: BikeState): void;
  ring(): void;
  remove(): void;
}

/** Puts the rig on the page. `on.brake` gets true while a thumb holds the button, false when it lets go. */
export function mountRig(doc: Document, on: { bell(): void; brake(down: boolean): void }): Rig {
  const style = doc.createElement("style");
  style.textContent = STYLE;
  const root = doc.createElement("div");
  root.className = "bike-rig";
  root.innerHTML = RIG_SVG;
  const brake = doc.createElement("button");
  brake.type = "button";
  brake.className = "bike-brake";
  brake.textContent = "Brake";
  brake.setAttribute("aria-label", "Hold to brake");
  const release = () => {
    brake.classList.remove("held");
    on.brake(false);
  };
  brake.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    brake.setPointerCapture(e.pointerId);
    brake.classList.add("held");
    on.brake(true);
  });
  brake.addEventListener("pointerup", release);
  brake.addEventListener("pointercancel", release);
  brake.addEventListener("lostpointercapture", release);
  brake.addEventListener("contextmenu", (e) => e.preventDefault());
  doc.head.append(style);
  doc.body.append(root, brake);

  const wheel = root.querySelector("#bikeWheel");
  const tread = root.querySelector("#bikeTread");
  const bell = root.querySelector<SVGGElement>("#bikeBell");
  let bellTimer: ReturnType<typeof setTimeout> | undefined;
  bell?.addEventListener("click", (e) => {
    e.stopPropagation();
    on.bell();
  });
  bell?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    e.stopPropagation();
    on.bell();
  });
  return {
    pose(bike) {
      const p = rigPose(bike);
      root.style.transform =
        `translate3d(calc(-50% + ${p.x.toFixed(1)}px), ${p.y.toFixed(1)}px, 0) ` +
        `rotate(${p.roll.toFixed(2)}deg) scale(${p.scale.toFixed(4)})`;
      wheel?.setAttribute("transform", `rotate(${p.wheel.toFixed(2)} 420 196)`);
      tread?.setAttribute("d", treadPath(bike.wheelPhase));
    },
    ring() {
      ringBell();
      if (!bell) return;
      clearTimeout(bellTimer);
      bell.classList.remove("ringing");
      void bell.getBoundingClientRect();
      bell.classList.add("ringing");
      bellTimer = setTimeout(() => bell.classList.remove("ringing"), 480);
    },
    remove() {
      clearTimeout(bellTimer);
      style.remove();
      root.remove();
      brake.remove();
    },
  };
}
