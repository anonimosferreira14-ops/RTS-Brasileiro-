interface IconProps {
  id: string;
  className?: string;
}

export function TacticalCardSilhouette({ id, className = 'w-14 h-9' }: IconProps) {
  switch (id) {
    // Buildings
    case 'quartel':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M10 28 L16 14 L48 14 L54 28 Z" fill="currentColor" fillOpacity="0.22" />
          <path d="M10 28 H54 V33 H10 Z" fill="currentColor" fillOpacity="0.35" />
          <path d="M20 14 L24 9 H40 L44 14" />
          <line x1="22" y1="21" x2="22" y2="28" />
          <line x1="32" y1="21" x2="32" y2="28" />
          <line x1="42" y1="21" x2="42" y2="28" />
        </svg>
      );
    case 'oficina':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M8 31 V15 L22 10 L36 15 V31 Z" fill="currentColor" fillOpacity="0.24" />
          <rect x="36" y="18" width="20" height="13" fill="currentColor" fillOpacity="0.18" />
          <rect x="16" y="21" width="14" height="10" strokeDasharray="2 2" />
          <circle cx="46" cy="24" r="3.5" />
        </svg>
      );
    case 'fabrica_municao':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M8 32 V18 L18 13 L26 18 L36 13 L46 18 V32 Z" fill="currentColor" fillOpacity="0.26" />
          <rect x="48" y="8" width="5" height="24" fill="currentColor" fillOpacity="0.32" />
          <rect x="14" y="23" width="8" height="9" />
          <rect x="28" y="23" width="8" height="9" />
        </svg>
      );
    case 'heliponto':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <ellipse cx="32" cy="22" rx="22" ry="12" fill="currentColor" fillOpacity="0.18" />
          <path d="M25 16 V28 M39 16 V28 M25 22 H39" strokeWidth="2.2" />
        </svg>
      );
    case 'pista':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <polygon points="8,30 22,10 56,10 42,30" fill="currentColor" fillOpacity="0.22" />
          <line x1="18" y1="26" x2="46" y2="14" strokeDasharray="4 3" />
        </svg>
      );
    case 'estacao_medica':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M12 31 V17 C12 12 52 12 52 17 V31 Z" fill="currentColor" fillOpacity="0.22" />
          <path d="M32 16 V26 M27 21 H37" strokeWidth="2.4" />
        </svg>
      );
    case 'fazenda':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M10 30 L24 14 H52 L38 30 Z" fill="currentColor" fillOpacity="0.18" />
          <line x1="16" y1="26" x2="44" y2="26" />
          <line x1="20" y1="22" x2="46" y2="22" />
          <line x1="24" y1="18" x2="49" y2="18" />
        </svg>
      );
    case 'galpao':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="12" y="15" width="40" height="17" fill="currentColor" fillOpacity="0.22" />
          <path d="M10 15 L32 8 L54 15" />
          <rect x="25" y="21" width="14" height="11" />
        </svg>
      );
    case 'trincheira':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M8 26 L20 16 H44 L56 26 L44 31 H20 Z" fill="currentColor" fillOpacity="0.28" />
          <path d="M16 23 H48" strokeDasharray="3 3" />
        </svg>
      );
    case 'posto_mg':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M14 29 L20 17 H44 L50 29 Z" fill="currentColor" fillOpacity="0.28" />
          <rect x="26" y="13" width="12" height="6" />
          <line x1="38" y1="16" x2="54" y2="16" strokeWidth="2.2" />
        </svg>
      );
    case 'bunker_aa':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="16" y="20" width="32" height="11" rx="2" fill="currentColor" fillOpacity="0.28" />
          <circle cx="32" cy="20" r="6" />
          <line x1="32" y1="18" x2="48" y2="8" strokeWidth="2.2" />
          <line x1="28" y1="16" x2="44" y2="6" strokeWidth="2" />
        </svg>
      );
    case 'base_avancada':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="10" y="16" width="44" height="16" fill="currentColor" fillOpacity="0.2" />
          <path d="M16 28 L22 18 H38 L44 28 Z" fill="currentColor" fillOpacity="0.34" />
          <line x1="18" y1="18" x2="18" y2="7" strokeWidth="1.6" />
          <path d="M18 7 L25 9 L18 11" fill="currentColor" />
          <rect x="40" y="21" width="8" height="6" />
        </svg>
      );
    case 'draw_trench':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M10 27 L24 17 L40 23 L54 13" strokeWidth="4.2" strokeOpacity="0.35" strokeLinecap="round" />
          <path d="M10 27 L24 17 L40 23 L54 13" strokeDasharray="3 2" strokeLinecap="round" />
          <circle cx="10" cy="27" r="2.2" fill="currentColor" />
          <circle cx="54" cy="13" r="2.2" fill="currentColor" />
        </svg>
      );
    case 'nation_drop':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M20 14 C20 6 44 6 44 14" />
          <line x1="20" y1="14" x2="28" y2="24" />
          <line x1="44" y1="14" x2="36" y2="24" />
          <rect x="25" y="24" width="14" height="10" fill="currentColor" fillOpacity="0.3" />
        </svg>
      );

    // Squads
    case 'fuzileiros':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="currentColor">
          <circle cx="20" cy="14" r="3" />
          <path d="M16 18 H24 L25 30 H15 Z" opacity="0.85" />
          <circle cx="32" cy="12" r="3.2" />
          <path d="M28 16 H36 L37 31 H27 Z" />
          <circle cx="44" cy="14" r="3" />
          <path d="M40 18 H48 L49 30 H39 Z" opacity="0.85" />
        </svg>
      );
    case 'recon':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.6">
          <circle cx="22" cy="17" r="3" fill="currentColor" />
          <path d="M16 28 L22 21 L28 28" />
          <circle cx="42" cy="16" r="6" />
          <circle cx="42" cy="16" r="2" fill="currentColor" />
          <line x1="42" y1="8" x2="42" y2="11" />
          <line x1="34" y1="16" x2="37" y2="16" />
        </svg>
      );
    case 'morteiros':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.7">
          <line x1="20" y1="31" x2="36" y2="12" strokeWidth="3" />
          <line x1="26" y1="24" x2="34" y2="31" />
          <circle cx="44" cy="16" r="2.8" fill="currentColor" />
          <path d="M40 20 H48 L49 31 H39 Z" fill="currentColor" />
        </svg>
      );
    case 'engenharia':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.6">
          <circle cx="24" cy="15" r="3.2" fill="currentColor" />
          <path d="M19 20 H29 L30 31 H18 Z" fill="currentColor" />
          <path d="M36 28 L47 13 M44 12 L50 17" strokeWidth="2.2" />
        </svg>
      );
    case 'comandante':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.6">
          <polygon points="32,8 35,15 43,15 37,20 39,28 32,23 25,28 27,20 21,15 29,15" fill="currentColor" fillOpacity="0.35" />
          <line x1="46" y1="30" x2="54" y2="10" strokeWidth="2" />
        </svg>
      );
    case 'suprimento':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.6">
          <rect x="16" y="14" width="32" height="18" rx="2" fill="currentColor" fillOpacity="0.3" />
          <path d="M16 23 H48 M32 14 V32" />
          <path d="M24 14 L27 6 L30 14 M34 14 L37 6 L40 14" strokeWidth="1.8" />
        </svg>
      );
    case 'fpv_squad':
    case 'fpv_rebel':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <line x1="21" y1="11" x2="43" y2="25" strokeWidth="1.8" />
          <line x1="21" y1="25" x2="43" y2="11" strokeWidth="1.8" />
          <rect x="27" y="15" width="10" height="6" rx="1.5" fill="currentColor" fillOpacity="0.38" />
          <circle cx="21" cy="11" r="4.5" strokeDasharray="3 2" />
          <circle cx="43" cy="11" r="4.5" strokeDasharray="3 2" />
          <circle cx="21" cy="25" r="4.5" strokeDasharray="3 2" />
          <circle cx="43" cy="25" r="4.5" strokeDasharray="3 2" />
          <path d="M26 32 H38" strokeWidth="2" />
        </svg>
      );

    // Vehicles & Aircraft
    case 'guarani':
    case 'stryker':
    case 'btr82':
    case 'zbl08':
    case 'bradley':
    case 'gepard':
    case 'pantsir':
    case 'hq17':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <polygon points="10,25 14,16 46,16 54,23 50,27 12,27" fill="currentColor" fillOpacity="0.28" />
          <rect x="24" y="11" width="12" height="5" />
          <line x1="36" y1="13" x2="50" y2="13" strokeWidth="2" />
          <circle cx="17" cy="28" r="3.5" fill="currentColor" />
          <circle cx="28" cy="28" r="3.5" fill="currentColor" />
          <circle cx="39" cy="28" r="3.5" fill="currentColor" />
          <circle cx="48" cy="28" r="3.5" fill="currentColor" />
        </svg>
      );
    case 'guaicurus':
    case 'humvee':
    case 'tigr':
    case 'dongfeng':
    case 'avenger':
    case 'rebel_aa_vehicle':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <polygon points="12,26 15,17 42,17 50,22 50,26" fill="currentColor" fillOpacity="0.28" />
          <line x1="30" y1="14" x2="42" y2="14" strokeWidth="2" />
          <circle cx="20" cy="28" r="4" fill="currentColor" />
          <circle cx="44" cy="28" r="4" fill="currentColor" />
        </svg>
      );
    case 'centauro2':
    case 'leopard1a5':
    case 'abrams':
    case 't90':
    case 'type99':
    case 'msta':
    case 'plz05':
    case 'astros':
    case 'himars':
    case 'grad':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <polygon points="10,25 15,18 47,18 52,25" fill="currentColor" fillOpacity="0.3" />
          <rect x="20" y="12" width="18" height="6" rx="1" fill="currentColor" fillOpacity="0.4" />
          <line x1="38" y1="14.5" x2="58" y2="14.5" strokeWidth="2.4" />
          <rect x="11" y="25" width="40" height="5" rx="2.5" />
        </svg>
      );
    case 'apache':
    case 'ka52':
    case 'z10':
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <line x1="14" y1="11" x2="50" y2="11" strokeWidth="2" />
          <line x1="32" y1="11" x2="32" y2="17" />
          <ellipse cx="30" cy="22" rx="13" ry="5" fill="currentColor" fillOpacity="0.28" />
          <line x1="43" y1="22" x2="56" y2="20" strokeWidth="2" />
          <line x1="22" y1="27" x2="38" y2="27" />
        </svg>
      );
    default:
      // Fixed-wing aircraft / Super Tucano / Gripen / KC-390 / Radar
      return (
        <svg viewBox="0 0 64 40" className={className} fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M10 22 L28 19 L34 8 L40 19 L54 20 L40 23 L34 32 L28 23 Z" fill="currentColor" fillOpacity="0.28" />
        </svg>
      );
  }
}
