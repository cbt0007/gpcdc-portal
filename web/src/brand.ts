/** Puts the organization's colors on the page. The pale tint used behind pills is mixed from the main color. */
export function applyBrand(org: { color_primary: string; color_text: string }) {
  const root = document.documentElement.style;
  root.setProperty('--plum', org.color_primary); root.setProperty('--navy', org.color_text);
  root.setProperty('--plum-soft', `color-mix(in srgb, ${org.color_primary} 9%, white)`);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', org.color_primary);
}

