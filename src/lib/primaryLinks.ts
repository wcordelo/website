export type NavKey = 'home' | 'work' | 'about' | 'contact';

/** Primary routes shared by the header nav and the footer (slashless paths). */
export const PRIMARY_LINKS: readonly { to: string; label: string; key: NavKey }[] = [
  { to: '/', label: 'Home', key: 'home' },
  { to: '/work', label: 'Work', key: 'work' },
  { to: '/about', label: 'About', key: 'about' },
  { to: '/contact', label: 'Contact', key: 'contact' },
];
