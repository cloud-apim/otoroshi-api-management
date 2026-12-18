# Scenes, tiles and bands

A **scene** is one image of a place, at one moment, by one sensor of one satellite. It has a
footprint (a GeoJSON polygon), a resolution and a cloud cover.

| Sensor | Bands | Resolution | Sees through clouds |
|---|---|---|---|
| optical | red, green, blue | 30 cm – 3 m | no |
| multispectral | + near infrared, red edge | 1.2 m – 3 m | no |
| sar | radar, two polarisations | 1 m | **yes**, day and night |

## Tiles

Every scene is served as XYZ tiles of 256 pixels, from zoom 0 to 21, for any map library:

```text
http://kosmora-imagery.oto.tools:8080/v2/tiles/{scene}/{z}/{x}/{y}.png?bands=ndvi
```

`bands=ndvi` draws the vigour of the vegetation instead of the colours: what agronomists read.

## The archive

Since 2012, every place is seen every three days on average, every day over Europe. The cloud
cover of a scene is measured on its footprint, not on the whole strip.
