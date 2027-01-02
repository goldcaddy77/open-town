// The handlebars, front wheel and bell, as Open Cambridge draws them: the `<svg>` inside `#bikeRig` in its
// walk.html, at the commit recorded in NOTICE.md, copied as it is (MIT, see NOTICE.md). Only the wrapper
// element around it is ours (rig.ts). One change: a place name is out of one comment, because the code
// folders name no place (tests/guards/no-place-names.test.ts). The wheel is `#bikeWheel`, the tread `#bikeTread`, the bell `#bikeBell`.
export const RIG_SVG = `
<svg viewBox="0 0 840 200" fill="none" role="group" aria-label="Bicycle handlebar, front wheel and brass bell">
  <defs>
    <linearGradient id="treadFade" gradientUnits="userSpaceOnUse" x1="420" y1="62" x2="420" y2="96">
      <stop offset="0" stop-color="#d4ded6" stop-opacity="0" />
      <stop offset="1" stop-color="#d4ded6" stop-opacity="0.9" />
    </linearGradient>
  </defs>
  <!-- Front fork, tire and painted fender. Turns under the handlebar. -->
  <g id="bikeWheel" aria-hidden="true">
    <path d="M 396 52 C 393 108, 390 160, 386 236 M 444 52 C 447 108, 450 160, 454 236" stroke="#263752" stroke-width="10" stroke-linecap="round" />
    <path d="M 394 72 C 392 112, 389 160, 385 232 M 442 72 C 445 112, 448 160, 452 232" stroke="#4f6a8c" stroke-width="2.4" stroke-linecap="round" />
    <!-- Gum-wall tire curving away from the rider -->
    <path d="M 401 236 L 403 90 C 404 68, 411 58, 420 58 C 429 58, 436 68, 437 90 L 439 236 Z" fill="#c7956a" stroke="#263752" stroke-width="2.4" stroke-linejoin="round" />
    <path d="M 406 236 L 407 89 C 408 70, 413 62, 420 62 C 427 62, 432 70, 433 89 L 434 236 Z" fill="#1f2a3f" />
    <path id="bikeTread" d="" stroke="url(#treadFade)" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
    <!-- Fender stays -->
    <path d="M 388 170 L 403 115 M 452 170 L 437 115" stroke="#d4ded6" stroke-width="2.2" stroke-linecap="round" />
    <!-- Pine-teal mudguard with a hand-drawn cream pinstripe -->
    <path d="M 398 236 L 401 113 Q 420 100 439 113 L 442 236 Z" fill="#176e7b" stroke="#263752" stroke-width="2.4" stroke-linejoin="round" />
    <path d="M 405 232 L 407 115 Q 420 108 433 115 L 435 232" stroke="#fcf4e5" stroke-width="1.4" stroke-linecap="round" opacity="0.75" />
    <path d="M 415 232 L 416 117" stroke="#b4d3c8" stroke-width="3" stroke-linecap="round" opacity="0.5" />
  </g>
  <!-- Soft curved brake cables dropping to the fork crown -->
  <path d="M 212 64 Q 300 118 386 184" stroke="#263752" stroke-width="2.6" stroke-linecap="round" opacity="0.72" />
  <path d="M 628 64 Q 540 118 454 184" stroke="#263752" stroke-width="2.6" stroke-linecap="round" opacity="0.72" />
  <!-- Inner brake levers -->
  <path d="M 196 67 Q 158 84 122 96" stroke="#263752" stroke-width="6.5" stroke-linecap="round" />
  <path d="M 196 67 Q 158 84 122 96" stroke="#d4ded6" stroke-width="2.5" stroke-linecap="round" />
  <path d="M 644 67 Q 682 84 718 96" stroke="#263752" stroke-width="6.5" stroke-linecap="round" />
  <path d="M 644 67 Q 682 84 718 96" stroke="#d4ded6" stroke-width="2.5" stroke-linecap="round" />
  <!-- Swept commuter handlebar tube -->
  <path d="M 28 118 C 74 96, 122 77, 175 64 C 242 48, 340 54, 420 55 C 500 54, 598 48, 665 64 C 718 77, 766 96, 812 118" stroke="#263752" stroke-width="16.5" stroke-linecap="round" />
  <path d="M 28 118 C 74 96, 122 77, 175 64 C 242 48, 340 54, 420 55 C 500 54, 598 48, 665 64 C 718 77, 766 96, 812 118" stroke="#3b5372" stroke-width="11.5" stroke-linecap="round" />
  <path d="M 168 62 C 238 46, 338 51, 420 52 C 502 51, 602 46, 672 62" stroke="#fcf4e5" stroke-width="2.3" stroke-linecap="round" opacity="0.72" />
  <!-- Stem faceplate clamp -->
  <rect x="401" y="43" width="38" height="24" rx="7" fill="#263752" stroke="#1c2a3f" stroke-width="2" />
  <rect x="405" y="46" width="30" height="5" rx="2.5" fill="#4f6a8c" opacity="0.6" />
  <circle cx="410" cy="55" r="2.6" fill="#fcf4e5" stroke="#1c2a3f" stroke-width="1.2" />
  <circle cx="430" cy="55" r="2.6" fill="#fcf4e5" stroke="#1c2a3f" stroke-width="1.2" />
  <!-- Left warm cork commuter grip -->
  <path d="M 164 67 C 118 79, 72 97, 26 119" stroke="#263752" stroke-width="23" stroke-linecap="round" />
  <path d="M 164 67 C 118 79, 72 97, 26 119" stroke="#8c5e3f" stroke-width="17.5" stroke-linecap="round" />
  <path d="M 161 63 C 116 75, 70 93, 25 114" stroke="#c7956a" stroke-width="4" stroke-linecap="round" opacity="0.7" />
  <path d="M 167 57 L 172 76" stroke="#f6d691" stroke-width="5.5" stroke-linecap="round" />
  <path d="M 167 57 L 172 76" stroke="#263752" stroke-width="1.5" stroke-linecap="round" />
  <!-- Right warm cork commuter grip -->
  <path d="M 676 67 C 722 79, 768 97, 814 119" stroke="#263752" stroke-width="23" stroke-linecap="round" />
  <path d="M 676 67 C 722 79, 768 97, 814 119" stroke="#8c5e3f" stroke-width="17.5" stroke-linecap="round" />
  <path d="M 679 63 C 724 75, 770 93, 815 114" stroke="#c7956a" stroke-width="4" stroke-linecap="round" opacity="0.7" />
  <path d="M 673 57 L 668 76" stroke="#f6d691" stroke-width="5.5" stroke-linecap="round" />
  <path d="M 673 57 L 668 76" stroke="#263752" stroke-width="1.5" stroke-linecap="round" />
  <!-- Interactive spun-brass bicycle bell -->
  <g id="bikeBell" role="button" tabindex="0" aria-label="Ring bike bell (B)">
    <title>Ring bell (B)</title>
    <circle cx="588" cy="36" r="30" fill="transparent" />
    <g id="bikeBellWaves" aria-hidden="true">
      <path d="M 569 19 Q 590 7 611 19" stroke="#176e7b" stroke-width="2.2" stroke-linecap="round" />
      <path d="M 562 12 Q 590 -3 618 12" stroke="#f6d691" stroke-width="2" stroke-linecap="round" />
    </g>
    <!-- Bell mounting band -->
    <rect x="583" y="45" width="14" height="14" rx="4" fill="#263752" />
    <!-- Thumb striker lever -->
    <g id="bikeBellStriker">
      <path d="M 573 41 L 557 46" stroke="#263752" stroke-width="4.5" stroke-linecap="round" />
      <path d="M 573 41 L 557 46" stroke="#e4b761" stroke-width="2" stroke-linecap="round" />
      <circle cx="555" cy="46.5" r="3.8" fill="#f6d691" stroke="#263752" stroke-width="1.8" />
    </g>
    <!-- Spun-brass bell base and dome -->
    <ellipse cx="590" cy="44" rx="18" ry="5.5" fill="#bf8d3c" stroke="#263752" stroke-width="2" />
    <path class="bellDome" d="M 572 44 C 572 22, 608 22, 608 44 Z" fill="#f6d691" stroke="#263752" stroke-width="2.1" stroke-linejoin="round" />
    <path d="M 578 39 C 580 30, 586 27, 592 27" stroke="#fcf4e5" stroke-width="2.4" stroke-linecap="round" opacity="0.88" />
    <circle cx="590" cy="24" r="2.6" fill="#dfb05c" stroke="#263752" stroke-width="1.6" />
  </g>
</svg>
`;
