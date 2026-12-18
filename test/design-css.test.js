// the style sheet of a design names its assets by their path: the portal writes them as the urls it serves
import { describe, expect, test } from 'bun:test';
import { designCss } from '../web/shared/design-css.js';

const assets = { 'assets/fonts/brand.woff2': '/acme/_design/assets/aa', 'assets/hero.svg': '/acme/_design/assets/bb', 'assets/print.css': '/acme/_design/assets/cc' };
const resolve = (path) => assets[path];

describe('the style sheet of a design', () => {
  test('its url(assets/…) and @import of an asset are the urls of the portal, quoted or not', () => {
    const css = `@import "assets/print.css";
@font-face { font-family: Brand; src: url(assets/fonts/brand.woff2) format('woff2'); }
.hero { background: url('assets/hero.svg') no-repeat, url( "assets/hero.svg" ); }`;
    expect(designCss(css, resolve)).toBe(`@import "/acme/_design/assets/cc";
@font-face { font-family: Brand; src: url("/acme/_design/assets/aa") format('woff2'); }
.hero { background: url("/acme/_design/assets/bb") no-repeat, url("/acme/_design/assets/bb"); }`);
  });

  test('what is not an asset of the design is left as it is', () => {
    const css = `.a { background: url(assets/missing.png); } .b { background: url(https://cdn.example.com/x.png); } .c { background: url(data:image/png;base64,AA==); } .d { background: url(/img/x.png); }`;
    expect(designCss(css, resolve)).toBe(css);
    expect(designCss('', resolve)).toBe('');
    expect(designCss(undefined, resolve)).toBe('');
  });
});
