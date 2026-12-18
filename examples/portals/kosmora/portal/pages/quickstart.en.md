Quickstart · 10 minutes {% .k-eyebrow %}

# Your first scene, from orbit to a map. {% .k-title %}

A key, a search, a tile: that is all it takes. Every step below works on the free **Explorer** plan. {% .k-lead %}

{% if not($user.signedIn) %}
{% callout type="info" title="First, an account" %}
[Create one](/signup) — or [sign in](/signin) — and come back here: the buttons below subscribe for you.
{% /callout %}
{% /if %}

## 1 · Get a free key {% .k-section %}

Explorer gives you the archive at 3 m and a thousand tiles a day. Your application and its key land in **My apps**.

{% subscribe api="imagery" plan="plan_ko_imagery_explorer" label="Get a free Explorer key" /%}

## 2 · Search the archive {% .k-section %}

{% columns .k-code %}
{% column %}
Give a bounding box — *west, south, east, north* — and a period. The scenes come back the most recent first.

- `max_cloud` keeps the clear ones
- `sensor=sar` sees through the clouds
- `resolution` asks for the finest pixel your plan allows
{% /column %}
{% column %}
```bash
curl "http://kosmora-imagery.oto.tools:8080/v2/scenes\
?bbox=-1.62,47.18,-1.50,47.25&from=2026-06-01&max_cloud=10" \
  -H "Authorization: Bearer $KOSMORA_KEY"
```
{% /column %}
{% /columns %}

## 3 · Put it on a map {% .k-section %}

Every scene is a layer of XYZ tiles. In MapLibre, Leaflet or OpenLayers:

```js
map.addSource('scene', {
  type: 'raster',
  tiles: ['http://kosmora-imagery.oto.tools:8080/v2/tiles/sc_20260714_0931_KS4/{z}/{x}/{y}.png'],
  tileSize: 256,
});
```

{% callout type="success" title="That is it" %}
You have a scene on a map. Next: [task a capture](/apis/tasking) of a place nobody photographed this week, or [watch it](/apis/change-detection) for changes.
{% /callout %}

## Going further {% .k-section %}

{% columns .k-steps %}
{% column %}
### The reference {% .k-step %}

Every call of every API, tried from the page — [Imagery](/apis/imagery/reference).
{% /column %}
{% column %}
### The pricing {% .k-step %}

Pro streams the archive at 30 cm — [see the plans](page:pricing).
{% /column %}
{% column %}
### A question? {% .k-step %}

Our engineers answer in **Messages**, once you are signed in.
{% /column %}
{% /columns %}
