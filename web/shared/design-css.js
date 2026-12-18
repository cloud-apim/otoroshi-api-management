// The style sheet of the design of a portal names its assets by their path — url(assets/fonts/brand.woff2),
// @import "assets/print.css" — as a folder of files would. The portal puts the style sheet inline in its page,
// where a relative url would be read from the url of the page (/<ws>/apis/…/assets/…): each one that names an
// asset of the design is written as the url the portal serves it at. `resolve(path)` gives that url, or
// nothing for a path the design does not hold — left as it is.
export function designCss(css, resolve) {
  const at = (path) => resolve(path) || null;
  return String(css || '')
    .replace(/url\(\s*(['"]?)(assets\/[^'")\s]+)\1\s*\)/g, (m, q, path) => (at(path) ? `url("${at(path)}")` : m))
    .replace(/@import\s+(['"])(assets\/[^'"]+)\1/g, (m, q, path) => (at(path) ? `@import "${at(path)}"` : m));
}
