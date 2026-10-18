/**
 * Crisp vector SVG flags and language icons for the top bar and language menus.
 *
 * Designed as 20x14 rectangular pills with subtle 2px rounded corners and border
 * for high contrast against dark or light toolbars.
 */

export const FLAG_ICONS = {
  /** 🌐 Globe icon for System / Auto language */
  globe: `<svg class="flag-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="8" cy="8" r="6.5" />
    <path d="M1.5 8h13" />
    <path d="M8 1.5c2 2 2.5 4.5 2.5 6.5s-.5 4.5-2.5 6.5c-2-2-2.5-4.5-2.5-6.5S6 3.5 8 1.5z" />
  </svg>`,

  /** 🇺🇸 United States flag for English */
  en: `<svg class="flag-icon flag-pill" width="18" height="12" viewBox="0 0 18 12" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <clipPath id="rcam-flag-clip-us">
      <rect width="18" height="12" rx="2" fill="white" />
    </clipPath>
    <g clip-path="url(#rcam-flag-clip-us)">
      <rect width="18" height="12" fill="#B22234" />
      <path d="M0 1.846h18M0 3.692h18M0 5.538h18M0 7.385h18M0 9.231h18M0 11.077h18" stroke="#FFFFFF" stroke-width="0.923" />
      <rect width="8" height="6.46" fill="#3C3B6E" />
      <!-- Star dots grid -->
      <circle cx="2" cy="1.6" r="0.5" fill="#FFFFFF" />
      <circle cx="4" cy="1.6" r="0.5" fill="#FFFFFF" />
      <circle cx="6" cy="1.6" r="0.5" fill="#FFFFFF" />
      <circle cx="3" cy="3.2" r="0.5" fill="#FFFFFF" />
      <circle cx="5" cy="3.2" r="0.5" fill="#FFFFFF" />
      <circle cx="2" cy="4.8" r="0.5" fill="#FFFFFF" />
      <circle cx="4" cy="4.8" r="0.5" fill="#FFFFFF" />
      <circle cx="6" cy="4.8" r="0.5" fill="#FFFFFF" />
    </g>
    <rect width="18" height="12" rx="2" stroke="rgba(255,255,255,0.15)" stroke-width="0.8" fill="none" />
  </svg>`,

  /** 🇫🇷 French Tricolore (Blue, White, Red) */
  fr: `<svg class="flag-icon flag-pill" width="18" height="12" viewBox="0 0 18 12" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <clipPath id="rcam-flag-clip-fr">
      <rect width="18" height="12" rx="2" fill="white" />
    </clipPath>
    <g clip-path="url(#rcam-flag-clip-fr)">
      <rect x="0" y="0" width="6" height="12" fill="#002395" />
      <rect x="6" y="0" width="6" height="12" fill="#FFFFFF" />
      <rect x="12" y="0" width="6" height="12" fill="#ED2939" />
    </g>
    <rect width="18" height="12" rx="2" stroke="rgba(255,255,255,0.15)" stroke-width="0.8" fill="none" />
  </svg>`,

  /** 🇩🇪 German Flag (Black, Red, Gold) */
  de: `<svg class="flag-icon flag-pill" width="18" height="12" viewBox="0 0 18 12" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <clipPath id="rcam-flag-clip-de">
      <rect width="18" height="12" rx="2" fill="white" />
    </clipPath>
    <g clip-path="url(#rcam-flag-clip-de)">
      <rect x="0" y="0" width="18" height="4" fill="#000000" />
      <rect x="0" y="4" width="18" height="4" fill="#DD0000" />
      <rect x="0" y="8" width="18" height="4" fill="#FFCE00" />
    </g>
    <rect width="18" height="12" rx="2" stroke="rgba(255,255,255,0.15)" stroke-width="0.8" fill="none" />
  </svg>`,

  /** 🇪🇸 Spanish Flag (Red, Gold, Red) */
  es: `<svg class="flag-icon flag-pill" width="18" height="12" viewBox="0 0 18 12" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <clipPath id="rcam-flag-clip-es">
      <rect width="18" height="12" rx="2" fill="white" />
    </clipPath>
    <g clip-path="url(#rcam-flag-clip-es)">
      <rect x="0" y="0" width="18" height="3" fill="#AA151B" />
      <rect x="0" y="3" width="18" height="6" fill="#F1BF00" />
      <rect x="0" y="9" width="18" height="3" fill="#AA151B" />
      <!-- Stylized Spanish coat of arms shield -->
      <rect x="3.5" y="4.5" width="2.5" height="3" rx="0.5" fill="#AA151B" stroke="#800C11" stroke-width="0.3" />
      <rect x="4.2" y="5.2" width="1.1" height="1.6" fill="#F1BF00" />
      <circle cx="4.75" cy="4.2" r="0.4" fill="#C69200" />
    </g>
    <rect width="18" height="12" rx="2" stroke="rgba(255,255,255,0.15)" stroke-width="0.8" fill="none" />
  </svg>`,

  /** 🇯🇵 Japanese flag: red disc on white */
  ja: `<svg class="flag-icon flag-pill" width="18" height="12" viewBox="0 0 18 12" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <clipPath id="rcam-flag-clip-jp">
      <rect width="18" height="12" rx="2" fill="white" />
    </clipPath>
    <g clip-path="url(#rcam-flag-clip-jp)">
      <rect width="18" height="12" fill="#FFFFFF" />
      <circle cx="9" cy="6" r="3.6" fill="#BC002D" />
    </g>
    <rect width="18" height="12" rx="2" stroke="rgba(255,255,255,0.15)" stroke-width="0.8" fill="none" />
  </svg>`,

  /** 🇨🇳 Chinese Five-Star Red Flag */
  "zh-CN": `<svg class="flag-icon flag-pill" width="18" height="12" viewBox="0 0 18 12" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <clipPath id="rcam-flag-clip-cn">
      <rect width="18" height="12" rx="2" fill="white" />
    </clipPath>
    <g clip-path="url(#rcam-flag-clip-cn)">
      <rect width="18" height="12" fill="#DE2910" />
      <!-- Main star -->
      <polygon points="3.6,1.4 4.0,2.6 5.3,2.6 4.2,3.4 4.6,4.6 3.6,3.8 2.6,4.6 3.0,3.4 1.9,2.6 3.2,2.6" fill="#FFDE00" />
      <!-- Small stars -->
      <circle cx="6.5" cy="1.6" r="0.45" fill="#FFDE00" />
      <circle cx="7.5" cy="2.7" r="0.45" fill="#FFDE00" />
      <circle cx="7.5" cy="4.2" r="0.45" fill="#FFDE00" />
      <circle cx="6.5" cy="5.3" r="0.45" fill="#FFDE00" />
    </g>
    <rect width="18" height="12" rx="2" stroke="rgba(255,255,255,0.15)" stroke-width="0.8" fill="none" />
  </svg>`,
} as const;
