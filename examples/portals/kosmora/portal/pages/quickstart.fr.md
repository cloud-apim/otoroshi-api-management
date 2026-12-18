Démarrage · 10 minutes {% .k-eyebrow %}

# Votre première scène, de l'orbite à une carte. {% .k-title %}

Une clé, une recherche, une tuile : c'est tout. Chaque étape ci-dessous fonctionne avec le plan gratuit **Explorer**. {% .k-lead %}

{% if not($user.signedIn) %}
{% callout type="info" title="D'abord, un compte" %}
[Créez-en un](/signup) — ou [connectez-vous](/signin) — puis revenez ici : les boutons ci-dessous souscrivent pour vous.
{% /callout %}
{% /if %}

## 1 · Obtenir une clé gratuite {% .k-section %}

Explorer vous donne l'archive à 3 m et mille tuiles par jour. Votre application et sa clé arrivent dans **Mes apps**.

{% subscribe api="imagery" plan="plan_ko_imagery_explorer" label="Obtenir une clé Explorer gratuite" /%}

## 2 · Chercher dans l'archive {% .k-section %}

Donnez une emprise — *ouest, sud, est, nord* — et une période. Les scènes arrivent de la plus récente à la plus ancienne.

```bash
curl "http://kosmora-imagery.oto.tools:8080/v2/scenes\
?bbox=-1.62,47.18,-1.50,47.25&from=2026-06-01&max_cloud=10" \
  -H "Authorization: Bearer $KOSMORA_KEY"
```

## 3 · La mettre sur une carte {% .k-section %}

Chaque scène est une couche de tuiles XYZ, pour MapLibre, Leaflet ou OpenLayers.

{% callout type="success" title="Et voilà" %}
Vous avez une scène sur une carte. Ensuite : [missionnez une prise de vue](/apis/tasking), ou [surveillez un lieu](/apis/change-detection).
{% /callout %}
