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
  workspace.yaml          # the workspace: kind Workspace — its settings, the categories of its portal, its teams
  apis.yaml               # the APIs: kind Api documents, their plans, their OpenAPI, their pages, their place in the catalogue
  announcements.yaml      # the announcements of the APIs: kind Announcement documents
  docs/                   # the pages of the APIs, per language, named by apis.yaml
  portal/                 # the design: otoroshi-apim portal push reads it, portal pull writes it
    portal.yaml           #   kind Portal — the mode, the texts, the theme, the navigation, the home, the pages, the emails
    styles.css            #   the style sheet, applied after the product's
    home/ pages/          #   the markdown of the blocks of the home, the free pages
    assets/               #   the logo, the favicon, the illustrations, the fonts
  licenses/               # the licenses of the fonts (SIL Open Font License 1.1)
kosmora/
  workspace.yaml  apis.yaml  announcements.yaml  docs/  licenses/
  images/                 # the image of each API, named by apis.yaml (image: { file: images/… })
  portal/
    portal.yaml  styles.css
    script.js             #   the script — it runs once the administrators allow scripts on the portal
    templates/            #   the home, the overview of an API and the footer, in Markdoc
    pages/                #   the free pages, in Markdoc
    assets/
```

## Loading them

On the development stack, `mise run demo:portals` (or `mise run demo`, which loads them too). By hand — everything
they are is a document:

```bash
otoroshi-apim apply bramble -f bramble-and-bay/workspace.yaml            # the workspace, made (an installation administrator)
otoroshi-apim apply bramble -f bramble-and-bay/apis.yaml -f bramble-and-bay/announcements.yaml --publish --deploy
otoroshi-apim portal push bramble bramble-and-bay/portal --publish
```

`scripts/demo-portals.js` adds the one thing no document carries: the link of the workspace to a payment account, the
fake Stripe of the development stack.

The APIs call the echo server of the development stack (`echo:8080`): elsewhere, point their targets at a backend
of yours. Their paid plans need a Stripe account linked to the workspace — or make them free.

## Fonts

Fraunces, Plus Jakarta Sans, Space Grotesk and JetBrains Mono, from [Fontsource](https://fontsource.org), under the
SIL Open Font License 1.1 — their licenses are in `licenses/`. The images are drawn for these examples.
