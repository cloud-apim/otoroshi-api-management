{% columns .k-hero-grid %}
{% column %}
Observation de la Terre · depuis 2012 · jusqu'à 30 cm {% .k-eyebrow %}

# La planète, en API. {% .k-hero %}

Cherchez dans quatorze ans d'images de toute la Terre, missionnez un satellite au-dessus de n'importe quel lieu, et soyez prévenu quand il change — avec une seule clé, en quelques minutes. {% .k-lead %}

{% button href="page:quickstart" %}Commencer — gratuit{% /button %} {% button href="/apis" kind="secondary" %}Explorer les API{% /button %} {% .k-actions %}
{% /column %}
{% column %}
![La Terre, ses orbites, un satellite qui la scanne](assets/earth.svg) {% .k-art %}
{% /column %}
{% /columns %}

{% columns .k-figures %}
{% column %}
### 14 ans {% .k-num %}

d'archives, toute la planète
{% /column %}
{% column %}
### 30 cm {% .k-num %}

le pixel le plus fin, sur 60 pays
{% /column %}
{% column %}
### 90 min {% .k-num %}

jusqu'au prochain passage, partout
{% /column %}
{% column %}
### 23 {% .k-num %}

satellites en orbite, dont quatre radars
{% /column %}
{% /columns %}

{% if $user.signedIn %}
{% callout type="success" title="Bon retour" %}
Content de vous revoir, {% $user.name %}. Vos clés sont dans [Mes apps](/apps), votre consommation dans [Usage](/usage).
{% /callout %}
{% /if %}

## Commencer par l'archive {% .k-section %}

Les API que nos clients appellent le plus — chacune gratuite à l'essai. {% .k-sub %}

{% featured limit=3 /%}

{% section full=true .k-band %}
## De l'orbite à votre app {% .k-section %}

Trois appels : le reste, c'est nous. {% .k-sub %}

{% columns .k-steps %}
{% column %}
![](assets/icons/search.svg)

### Chercher {% .k-step %}

Toutes les scènes d'une zone et d'une période, filtrées par nuages, résolution et capteur.
{% /column %}
{% column %}
![](assets/icons/satellite.svg)

### Missionner {% .k-step %}

Rien d'assez récent ? Commandez une prise de vue : le prochain passage est à moins de quatre-vingt-dix minutes.
{% /column %}
{% column %}
![](assets/icons/bell.svg)

### Surveiller {% .k-step %}

Gardez un œil sur un lieu : un webhook, avec les scènes avant et après, quand il change.
{% /column %}
{% /columns %}
{% /section %}

## Vu d'en haut {% .k-section %}

{% columns .k-gallery %}
{% column %}
![Des champs, la vigueur d'une parcelle mesurée](assets/scenes/fields.svg)

**Agriculture** — la vigueur de chaque parcelle, chaque semaine, pour les assureurs et les coopératives.
{% /column %}
{% column %}
![Une côte, l'eau qui monte](assets/scenes/coast.svg)

**Climat** — les côtes, les fleuves et les glaciers, mesurés depuis 2012.
{% /column %}
{% column %}
![Une ville, de nouveaux bâtiments trouvés](assets/scenes/city.svg)

**Villes** — chaque nouveau bâtiment, chaque nouvelle route, trouvés avant le cadastre.
{% /column %}
{% /columns %}

## Toutes les API {% .k-section %}

{% categories /%}

{% catalogue limit=6 /%}

{% if not($user.signedIn) %}
{% columns .k-cta-band %}
{% column %}
## Construisez quelque chose qui voit le monde. {% .k-cta %}

Explorer est gratuit — mille tuiles par jour, sans carte bancaire. {% .k-lead %}

{% button href="/signup" %}Créer un compte gratuit{% /button %} {% button href="page:pricing" kind="secondary" %}Voir les tarifs{% /button %} {% .k-actions %}
{% /column %}
{% /columns %}
{% /if %}
