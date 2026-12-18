# Two portals, as far as the design goes

Two fictional companies, their APIs and their developer portals, designed as far as the design of a portal goes.
The documentation shows them, screen by screen, and says how each effect is made:
[Two portals, as far as the design goes](https://cloud-apim.github.io/otoroshi-api-management/docs/portal-gallery).

| | Mode | |
|---|---|---|
| [`bramble-and-bay`](bramble-and-bay) | themed | a marketplace of farms and makers: the pages of the product, its colors, two fonts, a home of blocks styled one by one, an icon for each API drawn by its style sheet, a text of its footer |
| [`kosmora`](kosmora) | templates | a company of Earth observation: its home, the overview of its APIs, its footer and its pages written in Markdoc, classes on their elements, a script, an image for each API; it opens dark |

Both name and describe their APIs in English and in French, and sell a plan on quote.

## What each folder holds

```text
bramble-and-bay/
  apis.yaml               # the APIs: kind Api documents, their plans, their OpenAPI, their pages
  docs/                   # the pages of the APIs, per language, named by apis.yaml
  portal/                 # the design: otoroshi-apim portal push reads it, portal pull writes it
    portal.yaml           #   kind Portal — the mode, the texts, the theme, the navigation, the home, the pages, the emails
    styles.css            #   the style sheet, applied after the product's
    home/ pages/          #   the markdown of the blocks of the home, the free pages
    assets/               #   the logo, the favicon, the illustrations, the fonts
  licenses/               # the licenses of the fonts (SIL Open Font License 1.1)
kosmora/
  apis.yaml  docs/  licenses/
  images/                 # the image of each API, named by apis.yaml (image: { file: images/… })
  portal/
    portal.yaml  styles.css
    script.js             #   the script — it runs once the administrators allow scripts on the portal
    templates/            #   the home, the overview of an API and the footer, in Markdoc
    pages/                #   the free pages, in Markdoc
    assets/
```

## Loading them

On the development stack, `mise run demo:portals` (or `mise run demo`, which loads them too). By hand, for a
workspace `bramble` that exists, whose teams are those its APIs name:

```bash
otoroshi-apim apply bramble -f bramble-and-bay/apis.yaml --publish --deploy
otoroshi-apim apis placement bramble products --categories catalogue --featured true
otoroshi-apim portal push bramble bramble-and-bay/portal --publish
```

`scripts/demo-portals.js` does the rest, that no document carries: the workspace, its teams, the categories of its
portal, where each API stands in the catalogue, the announcements, and the scripts allowed on Kosmora.

The APIs call the echo server of the development stack (`echo:8080`): elsewhere, point their targets at a backend
of yours. Their paid plans need a Stripe account linked to the workspace — or make them free.

## Fonts

Fraunces, Plus Jakarta Sans, Space Grotesk and JetBrains Mono, from [Fontsource](https://fontsource.org), under the
SIL Open Font License 1.1 — their licenses are in `licenses/`. The images are drawn for these examples.
