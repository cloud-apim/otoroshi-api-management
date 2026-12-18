{% columns .k-hero-grid %}
{% column %}
Earth observation · since 2012 · down to 30 cm {% .k-eyebrow %}

# The planet, as an API. {% .k-hero %}

Search fourteen years of scenes of the whole Earth, task a satellite over any place, and be told when it changes — with one key, in minutes. {% .k-lead %}

{% button href="page:quickstart" %}Start building — free{% /button %} {% button href="/apis" kind="secondary" %}Explore the APIs{% /button %} {% .k-actions %}
{% /column %}
{% column %}
![The Earth, its orbits, a satellite scanning it](assets/earth.svg) {% .k-art %}
{% /column %}
{% /columns %}

{% columns .k-figures %}
{% column %}
### 14 years {% .k-num %}

of archive, the whole planet
{% /column %}
{% column %}
### 30 cm {% .k-num %}

the finest pixel, over 60 countries
{% /column %}
{% column %}
### 90 min {% .k-num %}

to the next pass, anywhere
{% /column %}
{% column %}
### 23 {% .k-num %}

satellites in orbit, four of them radar
{% /column %}
{% /columns %}

{% if $user.signedIn %}
{% callout type="success" title="Welcome back" %}
Good to see you, {% $user.name %}. Your keys are in [My apps](/apps), what you used in [Usage](/usage).
{% /callout %}
{% /if %}

## Start from the archive {% .k-section %}

The APIs our customers call the most — each one free to try. {% .k-sub %}

{% featured limit=3 /%}

{% section full=true .k-band %}
## From orbit to your app {% .k-section %}

Three calls: the rest is ours. {% .k-sub %}

{% columns .k-steps %}
{% column %}
![](assets/icons/search.svg)

### Search {% .k-step %}

Every scene over an area and a period, filtered by cloud cover, resolution and sensor.
{% /column %}
{% column %}
![](assets/icons/satellite.svg)

### Task {% .k-step %}

Nothing recent enough? Order a capture: the next pass is less than ninety minutes away.
{% /column %}
{% column %}
![](assets/icons/bell.svg)

### Watch {% .k-step %}

Keep an eye on a place: a webhook, with the scenes before and after, when it changes.
{% /column %}
{% /columns %}
{% /section %}

{% columns .k-code %}
{% column %}
## One call away {% .k-section %}

A bounding box, a period, the cloud cover you accept: the scenes come back the most recent first, each with its footprint and a preview. {% .k-sub %}

- Tiles for any map library, from zoom 0 to 21
- Cloud Optimized GeoTIFF for the analysts
- Radar scenes that see through the clouds
{% /column %}
{% column %}
```bash
curl "http://kosmora-imagery.oto.tools:8080/v2/scenes\
?bbox=2.25,48.81,2.42,48.90&max_cloud=10" \
  -H "Authorization: Bearer $KOSMORA_KEY"

{
  "items": [{
    "id": "sc_20260714_0931_KS4",
    "satellite": "KS-4",
    "resolution_m": 0.3,
    "cloud_cover": 4
  }]
}
```
{% /column %}
{% /columns %}

## Seen from above {% .k-section %}

{% columns .k-gallery %}
{% column %}
![Fields, the vigour of a parcel measured](assets/scenes/fields.svg)

**Agriculture** — the vigour of every parcel, every week, for the insurers and the cooperatives.
{% /column %}
{% column %}
![A coast, the water rising](assets/scenes/coast.svg)

**Climate** — the coasts, the rivers and the glaciers, measured since 2012.
{% /column %}
{% column %}
![A city, new buildings found](assets/scenes/city.svg)

**Cities** — every new building, every new road, found before the cadastre knows.
{% /column %}
{% /columns %}

{% button href="page:use-cases" kind="secondary" %}Every use case{% /button %}

## Every API {% .k-section %}

{% categories /%}

{% catalogue limit=6 /%}

{% callout type="info" title="New — Atmosphere, in beta" %}
Clouds, aerosols and air quality from nine satellites, every hour. Free while in beta: [try it](/apis/atmosphere).
{% /callout %}

{% if not($user.signedIn) %}
{% columns .k-cta-band %}
{% column %}
## Build something that sees the world. {% .k-cta %}

Explorer is free — a thousand tiles a day, no card. {% .k-lead %}

{% button href="/signup" %}Create a free account{% /button %} {% button href="page:pricing" kind="secondary" %}See the pricing{% /button %} {% .k-actions %}
{% /column %}
{% /columns %}
{% /if %}
