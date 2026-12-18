# Scènes, tuiles et bandes

Une **scène** est une image d'un lieu, à un instant, par un capteur d'un satellite. Elle a une
emprise (un polygone GeoJSON), une résolution et une couverture nuageuse.

| Capteur | Bandes | Résolution | Voit à travers les nuages |
|---|---|---|---|
| optique | rouge, vert, bleu | 30 cm – 3 m | non |
| multispectral | + proche infrarouge, red edge | 1,2 m – 3 m | non |
| radar (sar) | radar, deux polarisations | 1 m | **oui**, de jour comme de nuit |

## Les tuiles

Chaque scène est servie en tuiles XYZ de 256 pixels, du zoom 0 au 21, pour toute bibliothèque de
cartes. `bands=ndvi` dessine la vigueur de la végétation au lieu des couleurs.
